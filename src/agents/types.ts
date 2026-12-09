import type { Options as ClaudeSdkOptions } from "@anthropic-ai/claude-agent-sdk"
import type {
  CopilotClientOptions,
  SessionConfig as CopilotSessionConfig,
} from "@github/copilot-sdk"
import type { CodexOptions, ThreadOptions as CodexThreadOptions } from "@openai/codex-sdk"
import type { z } from "zod"

// ============================================
// SHARED TYPES
// ============================================

export interface Message<T = unknown> {
  role: string
  content: string
  data?: T
}

// ============================================
// PROVIDER & CONFIG
// ============================================

export type Provider = "copilot" | "codex" | "opencode" | "claude"

export type McpServerConfig =
  | {
      enabled: boolean
      type?: "stdio"
      command: string
      tools: string[]
      args?: string[]
      env?: Record<string, string>
    }
  | {
      enabled: boolean
      type: "http" | "sse"
      url: string
      tools: string[]
      headers?: Record<string, string>
    }

export type CodexProviderOptions = CodexOptions & CodexThreadOptions

export type CopilotProviderOptions = CopilotClientOptions & Partial<CopilotSessionConfig>

/** Any Claude Agent SDK option. Fields owned by BaseAgentConfig and RunOptions override their counterparts here. */
export type ClaudeProviderOptions = ClaudeSdkOptions

export type ReasoningEffort = "low" | "medium" | "high" | "xhigh"

export interface BaseAgentConfig {
  model: string
  effort?: ReasoningEffort
  cwd?: string
  env?: Record<string, string>
  mcpServers?: Record<string, McpServerConfig>
}

export interface CodexAgentConfig extends BaseAgentConfig {
  provider: "codex"
  codexOptions?: CodexProviderOptions
}

export interface CopilotAgentConfig extends BaseAgentConfig {
  provider: "copilot"
  copilotOptions?: CopilotProviderOptions
}

export interface OpenCodeAgentConfig extends BaseAgentConfig {
  provider: "opencode"
  opencodeOptions?: never
}

export interface ClaudeAgentConfig extends BaseAgentConfig {
  provider: "claude"
  claudeOptions?: ClaudeProviderOptions
}

export type AgentConfig =
  | CodexAgentConfig
  | CopilotAgentConfig
  | OpenCodeAgentConfig
  | ClaudeAgentConfig

// ============================================
// RUN OPTIONS & HANDLE
// ============================================

export interface RunOptions<T = string> {
  messages: Message[]
  streaming?: boolean
  abortSignal?: AbortSignal
  outputSchema?: z.ZodSchema<T>
  emitRawEvents?: boolean
}

/**
 * Handle returned by `agent.run()` or `session.send()`. Can be used in three ways:
 *
 * 1. **Await directly** for just the output:
 *    ```ts
 *    const output = await agent.run({ messages })
 *    ```
 *
 * 2. **Iterate** to receive events, then await for output:
 *    ```ts
 *    const handle = agent.run({ messages })
 *    for await (const event of handle) { handleEvent(event) }
 *    const output = await handle
 *    ```
 *
 * 3. **Access output promise** explicitly:
 *    ```ts
 *    const output = await agent.run({ messages }).output
 *    ```
 */
export type RunHandle<T = string> = Promise<T> & {
  [Symbol.asyncIterator](): AsyncGenerator<AgentEvent, void>
  output: Promise<T>
}

// ============================================
// AGENT
// ============================================

export interface Agent {
  readonly provider: string
  readonly model: string
  run<T = string>(options: RunOptions<T>): RunHandle<T>
  /** Opens a conversation. Provider resources are acquired on the first send. */
  createSession(): AgentSession
  /** Closes all open sessions, waits for active turns to settle, then releases provider resources. */
  close(): Promise<void>
}

export interface AgentSession {
  /** Sends this turn's new messages. Await the handle before sending another turn. */
  send<T = string>(options: RunOptions<T>): RunHandle<T>
  /** Settled turn counters and the latest reported context snapshot. */
  readonly stats: AgentStats
  /** Closes the session and waits for any active turn to settle without aborting it. */
  close(): Promise<void>
}

// ============================================
// STATS
// ============================================

export interface AgentStats {
  /** Token counters for the turn, or summed counters in session.stats. */
  tokens: {
    totalInput?: number
    cachedInput?: number
    totalOutput?: number
    reasoningOutput?: number
  }
  /** Snapshot of the latest reported context window. */
  context?: {
    contextSize?: number
    usedTokens?: number
  }
  /** Tool call counter. */
  toolCalls?: number
  /** Estimated USD cost counter, when reported by the provider. */
  costUsd?: number
  /** Wall-clock duration counter in milliseconds. */
  durationMs?: number
}

// ============================================
// EVENTS
// ============================================

export interface EventBase {
  type: string
  timestamp: number
}

export interface RawEvent<T = unknown> extends EventBase {
  type: "raw"
  provider: Provider
  data: T
}

// Messages
export interface MessageDeltaEvent extends EventBase {
  type: "message.delta"
  data: {
    messageId: string
    delta: string
  }
}

export interface MessageCompletedEvent extends EventBase {
  type: "message.completed"
  data: {
    messageId: string
    content: string
  }
}

// Reasoning
export interface ReasoningDeltaEvent extends EventBase {
  type: "reasoning.delta"
  data: {
    delta: string
  }
}

export interface ReasoningCompletedEvent extends EventBase {
  type: "reasoning.completed"
  data: {
    content: string
  }
}

// Tools
export type ToolType = "shell" | "file" | "mcp" | "web" | "other"

export type ToolStartedDetails =
  | ShellToolStartedDetails
  | FileToolStartedDetails
  | McpToolStartedDetails
  | WebToolDetails
  | OtherToolStartedDetails

export type ToolProgressDetails = ShellToolProgressDetails | OtherToolProgressDetails

export type ToolCompletedDetails =
  | ShellToolCompletedDetails
  | FileToolCompletedDetails
  | McpToolCompletedDetails
  | WebToolDetails
  | OtherToolCompletedDetails

export type ToolDetails = ToolStartedDetails | ToolProgressDetails | ToolCompletedDetails

export interface ShellToolStartedDetails {
  command: string
}

export interface ShellToolProgressDetails {
  output: string
}

export interface ShellToolCompletedDetails {
  command: string
  output?: string
  exitCode?: number | null
}

export type FileOperationKind = "view" | "add" | "update" | "delete"

export interface FileOperation {
  path: string
  kind: FileOperationKind
}

export interface FileToolStartedDetails {
  operations: FileOperation[]
}

export interface FileToolCompletedDetails extends FileToolStartedDetails {
  output?: unknown
  errorMessage?: string
}

export interface McpToolError {
  message: string
  [key: string]: unknown
}

export interface McpToolStartedDetails {
  server: string
  tool: string
  arguments?: unknown
}

export interface McpToolCompletedDetails {
  server: string
  tool: string
  arguments?: unknown
  result?: unknown
  error?: McpToolError
  errorMessage?: string
}

export type WebSearchAction = "search" | "open" | "other"

export type WebToolStartedDetails =
  | { action: "search"; query: string }
  | { action: "open"; url: string }
  | { action: "other"; input: unknown }

export type WebToolCompletedDetails = WebToolStartedDetails & {
  output?: unknown
  errorMessage?: string
}

export type WebToolDetails = WebToolStartedDetails

export interface OtherToolStartedDetails {
  name?: string
  input?: unknown
}

export interface OtherToolProgressDetails {
  name?: string
  output?: unknown
}

export interface OtherToolCompletedDetails {
  name?: string
  input?: unknown
  output?: unknown
}

export interface ToolStartedDetailsByType {
  shell: ShellToolStartedDetails
  file: FileToolStartedDetails
  mcp: McpToolStartedDetails
  web: WebToolStartedDetails
  other: OtherToolStartedDetails
}

export type ToolStartedData<T extends ToolType = ToolType> = {
  [K in T]: {
    toolId: string
    toolType: K
    details: ToolStartedDetailsByType[K]
  }
}[T]

export interface ToolStartedEvent extends EventBase {
  type: "tool.started"
  data: ToolStartedData
}

export interface ToolProgressEvent extends EventBase {
  type: "tool.progress"
  data: {
    toolId: string
    message: string
    details?: ToolProgressDetails
  }
}

export interface ToolCompletedDetailsByType {
  shell: ShellToolCompletedDetails
  file: FileToolCompletedDetails
  mcp: McpToolCompletedDetails
  web: WebToolCompletedDetails
  other: OtherToolCompletedDetails
}

export type ToolCompletedData<T extends ToolType = ToolType> = {
  [K in T]: {
    toolId: string
    toolType: K
    success: boolean
    details: ToolCompletedDetailsByType[K]
  }
}[T]

export interface ToolCompletedEvent extends EventBase {
  type: "tool.completed"
  data: ToolCompletedData
}

// Stats
export interface StatsUpdatedEvent extends EventBase {
  type: "stats.updated"
  data: AgentStats
}

// Errors
export type ErrorCode = "ABORTED" | "PARSE_ERROR" | "PROVIDER_ERROR" | "CONFIG_ERROR" | "UNKNOWN"

export interface AgentErrorEvent extends EventBase {
  type: "error"
  data: {
    code: ErrorCode
    message: string
    recoverable: boolean
  }
}

// Union
export type AgentEvent =
  | RawEvent
  | MessageDeltaEvent
  | MessageCompletedEvent
  | ReasoningDeltaEvent
  | ReasoningCompletedEvent
  | ToolStartedEvent
  | ToolProgressEvent
  | ToolCompletedEvent
  | StatsUpdatedEvent
  | AgentErrorEvent
