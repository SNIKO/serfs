---
subject: Claude Agent SDK as a backend for the `claude` provider adapter
updated: 2026-12-07
summary: Feasibility, SDK surface, and event/config mapping for implementing `src/agents/claude/` alongside the codex and copilot adapters.
verified-against: repo bf6ffcd; @anthropic-ai/claude-agent-sdk 0.3.337 (npm latest, modified 2026-12-04), types read from the npm tarball 2026-12-07; no live run performed
---

# Claude Agent SDK adapter

## What this covers

Whether and how a `claude` provider (currently `throw new Error("Claude adapter not implemented yet")` in `src/agents/index.ts:31-32`) can be built as a thin adapter like `src/agents/codex/` and `src/agents/copilot/`. Covers SDK API, config/event mapping, gaps and risks. Not a design or implementation.

## Knowledge

**Feasible: yes, low-to-moderate effort.** Use `@anthropic-ai/claude-agent-sdk` (`query()`), the official TypeScript SDK. This matches the rule in `src/agents/AGENTS.md` (prefer SDK over `claude -p`). It is a better fit than Codex: native JSON-schema output, token-level streaming, abort, per-model cost and context window all exist.

### SDK facts
- Package `@anthropic-ai/claude-agent-sdk`, ESM, Node >=18.14. Peer deps: `zod ^4` (repo already on ^4.4.3), `@anthropic-ai/sdk >=0.93.0`, `@modelcontextprotocol/sdk ^1.29.0` (the last two would be new installs; the SDK d.ts imports types from them).
- It spawns the Claude Code native binary, shipped via per-platform optionalDependencies (`...-win32-x64`, linux/darwin x64/arm64, musl). Override with `options.pathToClaudeCodeExecutable`. Bun `--compile` needs `@anthropic-ai/claude-agent-sdk/extract` (README). The repo builds with `bun build --packages external`, so the SDK stays external.
- Entry: `query({ prompt: string | AsyncIterable<SDKUserMessage>, options? }): Query`. `Query` is an async generator of `SDKMessage` with `close()`, `interrupt()` etc. A one-shot string prompt is one turn; the process exits after the result.
- Auth: Anthropic docs say third parties may not offer claude.ai login or rate limits unless approved; use an API key (`ANTHROPIC_API_KEY`) or Bedrock/Vertex/Foundry via env. `Options.env` carries this. An existing local `~/.claude` login is picked up by default (settingSources default loads all), so decide whether serfs wants that.
- Branding: do not name anything "Claude Code" / "Claude Code Agent"; "Claude Agent" is allowed (docs overview). Provider id `claude` is fine.

### Config mapping (`BaseAgentConfig` to `Options`)
| Local | SDK `Options` | Notes |
|---|---|---|
| `model` | `model` | free string |
| `effort` (`low\|medium\|high\|xhigh`) | `effort` (`low\|medium\|high\|xhigh\|max`) | local type is a subset; direct pass |
| `cwd` | `cwd` | |
| `env` | `env` (`{[k]: string\|undefined}`) | merge `{...process.env, ...env}` as `codex-config.ts` does |
| `mcpServers[]` stdio | `McpStdioServerConfig {command,args,env}` | |
| `mcpServers[]` http/sse | `McpHttpServerConfig` / `McpSSEServerConfig {url,headers}` | `type` is required for these |
| `mcpServers[].enabled=false` | omit server | no `enabled` field in SDK |
| `mcpServers[].tools` (allow-list) | `allowedTools: ['mcp__<server>__<tool>']` | `McpServerToolPolicy` is a permission policy (`always_allow/ask/deny`), not an allow-list; restricting to a subset needs `disallowedTools` or per-tool policy. Decision needed. |
| MCP isolation | `strictMcpConfig: true` | otherwise project `.mcp.json`, user settings, plugins also load |
| `abortSignal` | `abortController` | create a controller and forward the signal's abort; or `query.close()` |
| `outputSchema` | `outputFormat: {type:'json_schema', schema: outputSchema.toJSONSchema()}` | result in `SDKResultSuccess.structured_output` (unknown); still validate with `outputSchema.parse`; error subtype `error_max_structured_output_retries` |
| `streaming` | `includePartialMessages` | yields `stream_event` |
| `ClaudeAgentConfig.claudeOptions` (now `never`) | `Partial<Options>` | analogous to `CodexProviderOptions` |
| not covered locally | `permissionMode`, `allowDangerouslySkipPermissions`, `settingSources`, `systemPrompt`, `maxTurns`, `maxBudgetUsd`, `thinking`, `sandbox`, `persistSession` | unattended use needs `permissionMode: 'bypassPermissions'` + `allowDangerouslySkipPermissions: true` (or `dontAsk` + `allowedTools`); `canUseTool` is unset so nothing answers prompts. Consider `settingSources: []` + `persistSession: false` for isolation. |

### Event mapping (`SDKMessage` to `AgentEvent`)
- `system` / `init` (`SDKSystemMessage`): no local event. Carries model, tools, `mcp_servers[].status` (useful to detect failed MCP servers).
- `stream_event` (`BetaRawMessageStreamEvent`, needs `includePartialMessages`): `content_block_delta` with `text_delta` gives `message.delta`; `thinking_delta` gives `reasoning.delta`. Message id from `message_start`.
- `assistant` (`SDKAssistantMessage.message: BetaMessage`; blocks `text`, `thinking`, `tool_use`; `parent_tool_use_id` non-null for subagent output): `text` gives `message.completed`, `thinking` gives `reasoning.completed`, `tool_use` gives `tool.started` (id = block `id`).
- `user` (`SDKUserMessage`, `message.content[]` `tool_result` blocks with `tool_use_id`, `is_error`; structured output in `tool_use_result`): gives `tool.completed` (`success = !is_error`).
- `tool_progress` (`tool_use_id`, `tool_name`, `elapsed_time_seconds`): gives `tool.progress`. No output text, so shell stdout is not streamed incrementally.
- `result`: `success` gives `stats.updated` plus final `result` text and `structured_output`; `error_*` subtypes or `is_error` give an `error` event and reject (`errors: string[]` has messages).
- About 40 message types exist in the union (`SDKAPIRetryMessage`, `SDKRateLimitEvent`, `SDKCompactBoundaryMessage`, `SDKPermissionDeniedMessage`, ...); the mapper must default-ignore like `mapCodexEvent`.

Tool classification by `tool_use.name` (input shapes in `@anthropic-ai/claude-agent-sdk/sdk-tools`, `sdk-tools.d.ts`): `Bash` (`command`) is shell; `Edit` / `Write` (`file_path`) and `NotebookEdit` are file `update`/`add`; `Read`, `Glob`, `Grep` are file `view` (Glob/Grep have `pattern`/`path`, not a file path); `WebSearch` (`query`) and `WebFetch` (`url`) are web; names starting `mcp__` are mcp (split `mcp__<server>__<tool>`; match against configured server names because server names may contain `__`); `TodoWrite`, `Agent`, `Task*` etc. are other. `BUILTIN_TOOL_NAMES` is exported by the SDK.

### Stats mapping
`result.modelUsage` is cumulative across all models/subagents and is what the docs say to prefer over `result.usage` (main loop only). Sum `inputTokens`, `cacheReadInputTokens`, `cacheCreationInputTokens`, `outputTokens`; `thinkingTokens` maps to `reasoningOutput` (already inside outputTokens). `costUsd` from `total_cost_usd` (estimate); `context.contextSize` from `modelUsage[m].contextWindow`; `durationMs` from `duration_ms`; `toolCalls` counted locally. Per-message `message.usage` gives incremental stats if live updates are wanted. Recent repo commits ("accumulate canonical agent token usage", "normalize legacy token state") suggest a token-accounting convention not examined here; check it before mapping cached tokens.

### Gaps / risks
1. Touch points: `Provider`/`ClaudeAgentConfig` in `types.ts`, `createAgent` switch in `index.ts`, public exports, a `ClaudeProviderOptions` type, `package.json` dependencies (plus `@anthropic-ai/sdk` and `@modelcontextprotocol/sdk` so `tsc --noEmit` resolves SDK types).
2. Auth/terms: do not offer subscription login; document `ANTHROPIC_API_KEY`.
3. Default context is heavy and non-deterministic for a library: default `settingSources` loads user/project CLAUDE.md, skills, plugins, hooks and `.mcp.json`. Likely default to `settingSources: []` (or `['project']`) and `strictMcpConfig: true`. Design decision.
4. `renderMessages` collapses all messages into one prompt string (as codex does); alternatively map system-role messages to `systemPrompt`. Design choice.
5. `close()` can stay a no-op for one-shot queries; call `query.close()` on abort.
6. SDK version churn is high (0.3.x, many releases); mapping relies on `type`/`subtype` strings.
7. Not verified live: real event sequence, whether `structured_output` is populated alongside `result` text, Windows binary behaviour under bun, behaviour with `settingSources: []`.

## Findings

### 2026-12-07 — Is a Claude Code client like the codex/copilot adapters feasible, and with what API?

**Answer:** Yes. The official `@anthropic-ai/claude-agent-sdk` `query()` provides streaming, abort, MCP, JSON-schema output, and cost/usage; mapping to the local event model is direct. See Knowledge for mapping tables and risks.

**Evidence:**
- Repo: `src/agents/index.ts:31` stub; `src/agents/types.ts:22` (`Provider` already includes `"claude"`) and `types.ts:70-73` (`ClaudeAgentConfig.claudeOptions?: never`); `src/agents/AGENTS.md` lists Claude references and prefers the SDK; codex pattern in `src/agents/codex/{codex-agent,codex-config,codex-events}.ts` (agent uses `runWithEvents` + `tryParseOutput`; a config builder; `mapCodexEvent(event, state)` with `RunState`).
- SDK type definitions (`sdk.d.ts`, `sdk-tools.d.ts`, version 0.3.337): `query()` line 3698, `Options` 1701, `SDKMessage` union 6147, `SDKResultSuccess`/`SDKResultError` ~6524-6740 (`structured_output`, `modelUsage`, `total_cost_usd`, `errors`), `ModelUsage` 1604, `McpStdioServerConfig`/`McpHttpServerConfig`/`McpSSEServerConfig` 1504/1325/1486, `JsonSchemaOutputFormat` 1194, `PermissionMode` 2732, `EffortLevel` 772, `SDKToolProgressMessage` 7180, `SDKUserMessage` 7288.
- npm registry 2026-12-07: version 0.3.337, license "SEE LICENSE IN README.md", optionalDependencies native binaries for 8 platforms including `win32-x64`.
- Docs overview (code.claude.com/docs/en/agent-sdk/overview.md): "Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK."

**Verified against:** repo bf6ffcd; SDK 0.3.337; no live probe (would need credentials and spend; ask first).

**Limitations:** Event ordering and per-tool `tool_result` shapes were read from types, not observed. Subagent (`Agent` tool, `parent_tool_use_id`) nesting not designed. Repo token convention not cross-checked. SDK license text not read in detail. Line numbers refer to the 0.3.337 tarball and will drift.

## Related subjects

- [`../agent-sdk-sessions-and-stats/report.md`](../agent-sdk-sessions-and-stats/report.md) — session continuation and per-turn stats for all three SDKs (2026-12-08); the Claude baseline rule there corrects the one-shot stats mapping above for resumed sessions.
