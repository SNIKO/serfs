import type {
  McpServerConfig as ClaudeMcpServerConfig,
  Options as ClaudeOptions,
} from "@anthropic-ai/claude-agent-sdk"

import type { ClaudeAgentConfig, ClaudeProviderOptions, McpServerConfig } from "../types.ts"

export interface ClaudeRunSettings {
  includePartialMessages: boolean
  abortController: AbortController
  outputSchema?: Record<string, unknown>
  resume?: string
}

const DEFAULT_CLAUDE_ENV = { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" }

export function buildClaudeOptions(
  agentConfig: ClaudeAgentConfig,
  runSettings: ClaudeRunSettings,
): ClaudeOptions {
  const providerOptions: ClaudeProviderOptions = agentConfig.claudeOptions ?? {}
  const { abortController, includePartialMessages, outputSchema, resume } = runSettings

  return {
    ...providerOptions,
    ...buildPermissionOptions(providerOptions),
    ...buildMcpOptions(agentConfig.mcpServers),
    cwd: agentConfig.cwd ?? providerOptions.cwd,
    model: agentConfig.model ?? providerOptions.model,
    effort: agentConfig.effort ?? providerOptions.effort,
    env: buildClaudeEnv(agentConfig.env, providerOptions.env),
    abortController,
    includePartialMessages,
    outputFormat: buildOutputFormat(outputSchema),
    ...(resume
      ? { resume, continue: undefined, forkSession: undefined, sessionId: undefined }
      : {}),
  }
}

export function getMcpServerKeys(options: ClaudeOptions): string[] {
  return Object.keys(options.mcpServers ?? {})
}

function buildPermissionOptions(providerOptions: ClaudeProviderOptions): ClaudeOptions {
  if (providerOptions.permissionMode !== undefined) {
    return {}
  }
  return { permissionMode: "bypassPermissions", allowDangerouslySkipPermissions: true }
}

function buildMcpOptions(mcpServers?: Record<string, McpServerConfig>): ClaudeOptions {
  if (!mcpServers) {
    return {}
  }
  return { strictMcpConfig: true, mcpServers: translateMcpServers(mcpServers) }
}

// A background task outlives the turn: the run closes Claude at `result`, and on Windows
// closing it orphans Git Bash children. Callers can opt back in through `env`.
function buildClaudeEnv(
  agentEnv?: Record<string, string>,
  claudeEnv?: ClaudeOptions["env"],
): ClaudeOptions["env"] {
  return { ...DEFAULT_CLAUDE_ENV, ...process.env, ...claudeEnv, ...agentEnv }
}

// Claude Code validates the schema against draft-07 and rejects zod's 2020-12 `$schema` URI.
function buildOutputFormat(outputSchema?: Record<string, unknown>): ClaudeOptions["outputFormat"] {
  if (!outputSchema) {
    return undefined
  }
  const schemaEntries = Object.entries(outputSchema).filter(([key]) => key !== "$schema")
  return { type: "json_schema", schema: Object.fromEntries(schemaEntries) }
}

function translateMcpServers(
  mcpServers: Record<string, McpServerConfig>,
): Record<string, ClaudeMcpServerConfig> {
  const enabledServers = Object.entries(mcpServers).filter(([, server]) => server.enabled)
  const translatedServers = enabledServers.map(
    ([name, server]): [string, ClaudeMcpServerConfig] => [name, translateMcpServer(server)],
  )
  return Object.fromEntries(translatedServers)
}

function translateMcpServer(server: McpServerConfig): ClaudeMcpServerConfig {
  if ("url" in server) {
    return { type: server.type, url: server.url, headers: server.headers }
  }
  return { type: "stdio", command: server.command, args: server.args, env: server.env }
}
