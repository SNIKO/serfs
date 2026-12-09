---
subject: Codex, Copilot and Claude SDK conversation sessions and usage stats, for agent session support
updated: 2026-12-08
summary: How each SDK continues a conversation across turns (handle, call, stop, end) and what usage/cost figures it reports per turn versus cumulatively; the facts needed to implement spec 002 (agent sessions) without reading SDK sources again.
verified-against: repo 897b697; @openai/codex-sdk 0.174.0; @github/copilot-sdk 1.0.34; @anthropic-ai/claude-agent-sdk 0.3.337; declarations read from node_modules on 2026-12-08; no live run
---

# Agent SDK sessions and stats

## What this covers

How the three provider SDKs keep a multi-turn conversation (the handle, the per-turn call, stop and end) and how their usage, cost and context figures are scoped. It exists to implement `.swe/spec/002-agent-sessions.md`. It does not cover the one-shot adapter mapping, which is in [`claude-agent-sdk-adapter`](../claude-agent-sdk-adapter/report.md).

## Knowledge

**Short answer:** all three SDKs can carry a conversation across turns without serfs resending history. Codex and Copilot keep a live handle that accepts further turns. Claude has no handle: each turn is a new `query()` that names the previous turn's `session_id` in `resume`. For stats, Codex and Copilot report each turn's usage as its own figures, so summing per turn is correct. Claude's result figures are cumulative for the whole session, so the adapter has to subtract a baseline to get per-turn numbers. None of the three reports a USD cost that is safe to sum across sessions. Codex has no cost at all, and Copilot's `cost` is a premium-request multiplier.

Every declaration below is in `node_modules` at the versions above. Reproduce with `artifacts/extract-sdk-surface.sh` (output in `artifacts/sdk-surface-output.txt`).

### Codex (`@openai/codex-sdk`)

Session handle: a `Thread`.
- `codex.startThread(options?: ThreadOptions): Thread` (sync). `codex.resumeThread(id, options?)` also exists; spec 002 does not use it.
- `Thread.id: string | null`. Set from the `thread.started` event (`thread_id`) during the first turn, so it is `null` before then. Not needed by the spec.
- Turn: `thread.runStreamed(input: string | UserInput[], turnOptions?: TurnOptions): Promise<StreamedTurn>`. `StreamedTurn.events` is an `AsyncGenerator<ThreadEvent>`. A second `runStreamed` on the same `Thread` continues the conversation; its docstring says "One thread can have multiple consecutive turns".
- `thread.run(input, turnOptions?)` returns a completed `Turn` with `usage: Usage | null`. Not needed when streaming.
- `TurnOptions` carries `outputSchema?: unknown` and `signal?: AbortSignal`, which is how a turn is cancelled.
- Stop and end: no session-level call exists. A turn is stopped through its `signal`. Dropping the `Thread` ends the session; there is no process to close between turns.
- Events of note: `thread.started`, `turn.started`, `turn.completed{usage}`, `turn.failed{error}`, `error`, plus item events.

Usage (`Usage`, from the `turn.completed` event):
- `input_tokens`, `cached_input_tokens`, `cache_write_input_tokens`, `output_tokens`, `reasoning_output_tokens`.
- Documented as "during the turn", so each turn's figures are already per-turn counters.
- No cost field. No context-window field. `AgentStats.costUsd` and `context` stay unset.
- The declarations do not say whether `input_tokens` includes `cached_input_tokens`. The current mapper adds them separately. Unverified.

### Copilot (`@github/copilot-sdk`)

Session handle: a `CopilotSession`.
- `client.createSession(config: SessionConfig): Promise<CopilotSession>`. `SessionConfig.sessionId?` lets the caller choose the id, and `session.sessionId: string` is a getter. Neither is needed by the spec.
- `client.resumeSession(id, config: ResumeSessionConfig)` exists; spec 002 does not use it.
- Turn: `session.send(prompt: string | MessageOptions): Promise<string>`. It resolves with the message id, not the reply. The reply arrives through `session.on(handler): () => void`. The `on` call returns an unsubscribe function.
- Completion: the current adapter waits for `session.idle` or `session.error` on the event stream. That works per turn, because the spec's busy guard means only one turn is in flight.
- Alternative `sendAndWait(options, timeout = 60000)` resolves with the assistant message, or with a parsed value when given a schema (`sendAndWait<TResult>(options, responseSchema, timeout)`). **Trap:** the timeout throws but does not abort the work. A turn longer than 60 s needs a larger value, or the event-stream approach.
- Stop a turn: `session.abort(): Promise<void>`. The session stays usable.
- End: `session.disconnect(): Promise<void>`. `client.stop()` ends the client and every session it opened.

Usage and context:
- `assistant.usage` is emitted once per model call: `inputTokens`, `outputTokens`, `cacheReadTokens`, `reasoningTokens`, `duration` (ms), and `cost`.
  - `cost` is marked `@experimental` and documented as "Model multiplier cost for billing". It is a premium-request multiplier, not USD. The current mapper (`copilot-events.ts`) stores it in `costUsd` and overwrites it on each call. Spec 002 drops it.
  - Token and duration fields are per call, so summing them over a turn gives the turn's counters.
- `session.usage_info` gives `tokenLimit` and `currentTokens`. This is a snapshot of the context window, so it maps to `context` and is never summed.
- `session.shutdown` (emitted on `disconnect`) carries session-wide `modelMetrics`, `totalNanoAiu`, `totalApiDurationMs`, `tokenDetails` and `codeChanges`. It is once per session and is not per turn. Not used by spec 002.
- `session.usage_checkpoint` is "for reconstructing aggregate accounting on resume". Not used.
- No USD figure appears in any of these events. Usage metrics show premium-request cost "may be fractional due to multipliers" and AI credits as `totalNanoAiu`. Neither is USD.

### Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`)

Session identity: a `session_id` string, not an object.
- It is on every SDK message. The docs say "As on every message, session_id is the session the CLI is in" (`sdk.d.ts`, near line 6823).
- A turn is one `query({ prompt: string, options })`. The returned `Query` is an async generator with `close()` and `interrupt()` (line ~3267).
- Continue: the next turn's `options.resume = previousSessionId`. The SDK loads the saved transcript.

Options that matter for sessions (`Options`):
- `resume?: string`: "Loads the conversation history from the specified session".
- `sessionId?: string`: "Must be a valid UUID. Cannot be used with `continue` or `resume` unless `forkSession` is also set".
- `forkSession?: boolean`: "resumed sessions will fork to a new session ID rather than continuing the previous session".
- `continue?: boolean`, `resumeSessionAt?: string`: not used by spec 002; the adapter must clear them from turn 2 on.
- `persistSession?: boolean`, default `true`. Per the docs, `false` means the session "cannot be resumed later".

Stop and end:
- Stop a turn: `AbortController` (the adapter already does this) or `Query.interrupt()` / `Query.close()`.
- End: nothing to release between turns. The SDK process ends with each query.

Result message (`SDKResultSuccess` and `SDKResultError`):
- `subtype`: `success`, or one of `error_during_execution`, `error_max_turns`, `error_max_budget_usd`, `error_max_structured_output_retries`.
- `session_id`.
- `total_cost_usd`: "Cumulative estimated cost in USD for this query() call", and "a resumed or forked session continues from the total its transcript saved… so the first result already carries the earlier turns". Estimate, not a billing statement.
- `modelUsage: Record<string, ModelUsage>`: per model id, cumulative in the same way. Covers subagents and internal calls.
- `usage: NonNullableUsage`: documented as "MAIN AGENT LOOP ONLY… and is per-turn in streaming-input sessions. Prefer modelUsage for token/cost accounting."
- `num_turns`: model round-trips within one `query()`. **Not** the conversation turn count.
- `duration_ms`, `duration_api_ms`, `result` (text), `structured_output`, `stop_reason`, `permission_denials`, `errors: string[]`.
- Crash and startup-error results "may carry zeroed values".

`ModelUsage` (per entry of `modelUsage`):
- `inputTokens`, `outputTokens`, `thinkingTokens?`, `cacheReadInputTokens`, `cacheCreationInputTokens`, `webSearchRequests`, `costUSD`, `contextWindow`, `maxOutputTokens`, `canonicalModel?`.

Init message (`SDKSystemMessage`, `subtype: 'init'`): `cwd`, `tools`, `model`, `permissionMode`, `session_id`. Not needed for stats.

## Gotchas

- **Claude token and cost totals are cumulative.** Use `modelUsage`, not `usage`. Subtract a baseline per turn (see Mapping).
- **Claude zeroed results.** A crash or startup-error result may report zeros. If the adapter moves its baseline to zero, the next turn reports the whole session as its own spend.
- **Claude `forkSession` changes the id every turn.** Always read `session_id` from the latest result; never reuse the first.
- **Claude `sessionId` and `resume`.** Setting `sessionId` on a resumed turn is rejected unless `forkSession` is also set. The adapter must set `resume` and clear `sessionId`, `continue` and `resumeSessionAt`.
- **Copilot `sendAndWait` timeout.** Default 60 s, throws on timeout, does not stop the agent.
- **Copilot event listeners.** `session.on` returns an unsubscribe. Each turn must unsubscribe when it ends, or handlers pile up across turns.
- **Copilot `cost` is not USD.** Do not store it as `costUsd`.
- **Codex and Copilot report no USD.** `costUsd` is absent for these providers, so `session.stats.costUsd` should stay undefined for them unless another source appears.
- **`context` is a snapshot everywhere.** Codex has none; Copilot's `usage_info` and Claude's `modelUsage[m].contextWindow` are not additive across turns.

## Mapping to spec 002

| Area | Codex | Copilot | Claude |
|---|---|---|---|
| Turn 1 handle | `startThread()` | `createSession()` | none; `query()` with no `resume` |
| Turn N | `runStreamed()` on the same `Thread` | `send()` on the same session, events via `on()` until `session.idle`/`session.error` | `query()` with `resume = latest session_id` |
| Per-turn counters | `turn.completed.usage` | sum of `assistant.usage` tokens and duration | per-turn delta of `modelUsage` (below) |
| `costUsd` | absent | absent (`cost` is not USD) | per-turn delta of `total_cost_usd` |
| `context` | absent | `session.usage_info`, latest | latest `modelUsage[m].contextWindow` |
| Stop a turn | `signal` | `session.abort()` | `AbortController` |
| End session | drop the `Thread` | `session.disconnect()` | mark closed only |

**Claude per-turn deltas.** The baseline is per model id: `modelUsage[m]` fields are subtracted from the previous successful result's `modelUsage[m]`, and `total_cost_usd` from the previous total. Per-model is safer than totals, because a model that is new in a turn has no baseline entry and its full value is its own. Move the baseline only on results that carry real totals. A zeroed crash result must not move it. A figure that goes below its baseline (the transcript kept no total) makes that turn report the raw figure, as spec 002 already says.

**Claude turn-1 id (option).** The adapter can generate a UUID and pass it as `sessionId` on turn 1. Then the id is known before any message arrives, and the spec's "failed first turn" branch can go. The cost is that the id is chosen before the SDK has shown that the session persists. Whether a failed turn 1 leaves a resumable session under that id is unverified.

## Findings

### 2026-12-08 — Does each SDK support session continuation and per-turn stats for spec 002, and what must the implementer know?

**Answer:** Yes for all three, with different mechanisms. Codex and Copilot continue on a live handle, and their usage is already per turn. Claude continues by `resume` on a new query, and its usage is cumulative, so it needs a baseline. No provider gives a USD figure fit to sum across sessions.

**Evidence:**
- Codex: `node_modules/@openai/codex-sdk/dist/index.d.ts` lines 107-110 (`thread.started`), 120-130 (`Usage`), 191-193 (`StreamedTurn`), 212-214 (`Thread.id`, `runStreamed`), 280/288 (`startThread`, `resumeThread`), 170-180 (`TurnOptions`).
- Copilot: `node_modules/@github/copilot-sdk/dist/client.d.ts:265` (`createSession`), `session.d.ts:104` (`sessionId`), `:195` (`sendAndWait` overload), `:245` (`on` returns unsubscribe), `types.d.ts:3134` (`SessionConfig.sessionId`); `generated/session-events.d.ts` for `assistant.usage` (`cost` marked experimental), `session.usage_info`, `session.shutdown`.
- Claude: `node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts` for `resume` (2301), `sessionId` (2307), `forkSession` (1892), `persistSession` (2000, default true), `ModelUsage` (1604), `SDKResultSuccess` (6627), the `total_cost_usd` and `modelUsage` docs (cumulative, resumed sessions carry earlier totals), and the `usage` doc ("MAIN AGENT LOOP ONLY").
- Current code agrees with the Claude `modelUsage` reading: `src/agents/claude/claude-events.ts` `buildResultStats` sums `modelUsage` and takes `total_cost_usd`. The Copilot mapper `src/agents/copilot/copilot-events.ts` (around line 179) overwrites `costUsd` with `assistant.usage.cost`.

**Artifacts:**
- [`artifacts/extract-sdk-surface.sh`](artifacts/extract-sdk-surface.sh) — prints each declaration above with file and line; shows `NO MATCH` if a declaration moved.
  - Reproduce: `bash .swe/research/agent-sdk-sessions-and-stats/artifacts/extract-sdk-surface.sh` from the repository root after `bun install`.
- [`artifacts/sdk-surface-output.txt`](artifacts/sdk-surface-output.txt) — output of the script at the versions above.

**Spec 002 consequences** (research only; the spec is not changed here):
- The "raw figures" fallback in the Claude stats section can double count after a zeroed crash result. Recommend the amendment in Knowledge: no baseline move on zero-total results, and a per-model baseline.
- The Copilot `cost` drop is confirmed by the declarations.
- The Claude turn-1 `sessionId` option is worth a decision before implementing.

**Verified against:** the installed declarations listed in the front matter. Not verified live: whether a resumed Claude query's `modelUsage` token counts carry over as the docs say; whether Codex resumes after an aborted turn; whether Copilot's `session.idle` arrives for every turn; whether Codex `input_tokens` includes cached tokens.

**Limitations:** Declarations and doc comments only. Field meaning is taken from the SDK's own docs. Line numbers refer to the versions above and will drift on upgrade.

## Related subjects

- [`../claude-agent-sdk-adapter/report.md`](../claude-agent-sdk-adapter/report.md) — one-shot Claude adapter feasibility, config and event mapping. This subject covers its session and stats details.
