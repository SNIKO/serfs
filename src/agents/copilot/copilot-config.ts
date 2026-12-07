import {
  approveAll,
  type CopilotClientOptions,
  type MCPServerConfig as CopilotMcpServerConfig,
  type SessionConfig,
} from "@github/copilot-sdk"

import type { CopilotAgentConfig, McpServerConfig, RunOptions } from "../types.ts"

const COPILOT_CLIENT_OPTION_KEYS = [
  "connection",
  "mode",
  "workingDirectory",
  "baseDirectory",
  "logLevel",
  "env",
  "gitHubToken",
  "useLoggedInUser",
  "onListModels",
  "telemetry",
  "onGetTraceContext",
  "sessionFs",
  "requestHandler",
  "onGitHubTelemetry",
  "sessionIdleTimeoutSeconds",
] satisfies (keyof CopilotClientOptions)[]

const COPILOT_SESSION_OPTION_KEYS = [
  "clientName",
  "model",
  "reasoningEffort",
  "reasoningSummary",
  "contextTier",
  "modelCapabilities",
  "largeOutput",
  "configDirectory",
  "enableConfigDiscovery",
  "tools",
  "canvases",
  "requestCanvasRenderer",
  "requestExtensions",
  "extensionSdkPath",
  "extensionInfo",
  "commands",
  "systemMessage",
  "availableTools",
  "excludedTools",
  "excludedBuiltinAgents",
  "provider",
  "capi",
  "providers",
  "models",
  "enableSessionTelemetry",
  "enableCitations",
  "sessionLimits",
  "skipCustomInstructions",
  "customAgentsLocalOnly",
  "coauthorEnabled",
  "manageScheduleEnabled",
  "onPermissionRequest",
  "onMcpAuthRequest",
  "onUserInputRequest",
  "onElicitationRequest",
  "enableMcpApps",
  "onExitPlanModeRequest",
  "onAutoModeSwitchRequest",
  "hooks",
  "workingDirectory",
  "streaming",
  "includeSubAgentStreamingEvents",
  "mcpOAuthTokenStorage",
  "mcpServers",
  "customAgents",
  "defaultAgent",
  "agent",
  "skillDirectories",
  "pluginDirectories",
  "instructionDirectories",
  "disabledSkills",
  "infiniteSessions",
  "memory",
  "gitHubToken",
  "skipEmbeddingRetrieval",
  "embeddingCacheStorage",
  "organizationCustomInstructions",
  "enableOnDemandInstructionDiscovery",
  "enableFileHooks",
  "enableHostGitOperations",
  "enableSessionStore",
  "enableSkills",
  "onEvent",
  "createSessionFsProvider",
  "sessionId",
  "cloud",
] satisfies (keyof SessionConfig)[]

export function buildCopilotClientOptions(config: CopilotAgentConfig): CopilotClientOptions {
  const clientOptions = config.copilotOptions
    ? pickDefinedOptions(config.copilotOptions, COPILOT_CLIENT_OPTION_KEYS)
    : {}

  return {
    ...clientOptions,
    workingDirectory: config.cwd ?? config.copilotOptions?.workingDirectory,
    env: config.env ?? config.copilotOptions?.env,
  }
}

export function buildCopilotSessionOptions<T>(
  config: CopilotAgentConfig,
  options: RunOptions<T>,
): SessionConfig {
  const sessionOptions = buildProviderSessionOptions(config.copilotOptions)

  return {
    ...sessionOptions,
    model: config.model ?? sessionOptions.model,
    reasoningEffort: config.effort ?? sessionOptions.reasoningEffort,
    onPermissionRequest: config.copilotOptions?.onPermissionRequest ?? approveAll,
    workingDirectory: config.cwd ?? sessionOptions.workingDirectory,
    streaming: options.streaming ?? sessionOptions.streaming,
    mcpServers: config.mcpServers
      ? translateMcpServers(config.mcpServers)
      : sessionOptions.mcpServers,
  }
}

function buildProviderSessionOptions(
  providerOptions: CopilotAgentConfig["copilotOptions"],
): Partial<SessionConfig> {
  if (!providerOptions) {
    return {}
  }

  return pickDefinedOptions(providerOptions, COPILOT_SESSION_OPTION_KEYS)
}

function pickDefinedOptions<TSource extends object, TKey extends keyof TSource>(
  source: TSource,
  keys: readonly TKey[],
): Partial<Pick<TSource, TKey>> {
  const options: Partial<Pick<TSource, TKey>> = {}

  for (const key of keys) {
    const value = source[key]
    if (value !== undefined) {
      options[key] = value
    }
  }

  return options
}

function translateMcpServers(
  servers?: Record<string, McpServerConfig>,
): Record<string, CopilotMcpServerConfig> | undefined {
  if (!servers) {
    return undefined
  }

  const translatedServers: Record<string, CopilotMcpServerConfig> = {}
  for (const [name, server] of Object.entries(servers)) {
    if (!server.enabled) continue
    translatedServers[name] = translateMcpServer(server)
  }
  return Object.keys(translatedServers).length > 0 ? translatedServers : undefined
}

function translateMcpServer(server: McpServerConfig): CopilotMcpServerConfig {
  const tools = server.tools.length > 0 ? server.tools : undefined
  if ("url" in server) {
    return { type: server.type, url: server.url, headers: server.headers, tools }
  }
  return { command: server.command, args: server.args ?? [], env: server.env, tools }
}
