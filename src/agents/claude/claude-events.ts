import type {
  ModelUsage,
  SDKAssistantMessage,
  SDKMessage,
  SDKPartialAssistantMessage,
  SDKResultMessage,
  SDKToolProgressMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk"

import type { AgentEvent, AgentStats, ErrorCode, RawEvent } from "../types.ts"
import {
  type ClaudeToolOutcome,
  describeToolCompletion,
  describeToolStart,
  type StartedClaudeTool,
} from "./claude-tools.ts"

type AssistantContentBlock = SDKAssistantMessage["message"]["content"][number]

type StreamEvent = SDKPartialAssistantMessage["event"]

export interface RunState {
  startTime: number
  mcpServerKeys: string[]
  streamMessageId: string
  lastAssistantText: string
  hasResult: boolean
  resultText: string
  structuredOutput: unknown
  errorMessage?: string
  tools: Map<string, StartedClaudeTool>
  stats: AgentStats
}

export function createRunState(mcpServerKeys: string[] = []): RunState {
  return {
    startTime: Date.now(),
    mcpServerKeys,
    streamMessageId: "",
    lastAssistantText: "",
    hasResult: false,
    resultText: "",
    structuredOutput: undefined,
    errorMessage: undefined,
    tools: new Map(),
    stats: { tokens: {} },
  }
}

export function mapClaudeMessage(message: SDKMessage, state: RunState): AgentEvent[] {
  switch (message.type) {
    case "stream_event":
      return message.parent_tool_use_id === null ? mapStreamEvent(message.event, state) : []
    case "assistant":
      return mapAssistantMessage(message, state)
    case "user":
      return mapUserMessage(message, state)
    case "tool_progress":
      return mapToolProgress(message, state)
    case "result":
      return mapResult(message, state)
    default:
      return []
  }
}

export function createRawEvent(message: SDKMessage): RawEvent<SDKMessage> {
  return { type: "raw", timestamp: Date.now(), provider: "claude", data: message }
}

export function createErrorEvent(
  code: ErrorCode,
  message: string,
  recoverable = false,
): AgentEvent {
  return { type: "error", timestamp: Date.now(), data: { code, message, recoverable } }
}

export const formatParseError = (error: Error): AgentEvent =>
  createErrorEvent("PARSE_ERROR", `Failed to parse output: ${error.message}`)

export function selectOutputSource(state: RunState, hasOutputSchema: boolean): string {
  if (hasOutputSchema && state.structuredOutput !== undefined) {
    return JSON.stringify(state.structuredOutput)
  }
  return state.resultText || state.lastAssistantText
}

export function snapshotStats(stats: AgentStats): AgentStats {
  return { ...stats, tokens: { ...stats.tokens }, context: stats.context && { ...stats.context } }
}

function mapStreamEvent(event: StreamEvent, state: RunState): AgentEvent[] {
  const timestamp = Date.now()
  if (event.type === "message_start") {
    state.streamMessageId = event.message.id
    return []
  }
  if (event.type !== "content_block_delta") {
    return []
  }

  const { delta } = event
  if (delta.type === "text_delta" && delta.text) {
    const data = { messageId: state.streamMessageId, delta: delta.text }
    return [{ type: "message.delta", timestamp, data }]
  }
  if (delta.type === "thinking_delta" && delta.thinking) {
    return [{ type: "reasoning.delta", timestamp, data: { delta: delta.thinking } }]
  }
  return []
}

function mapAssistantMessage(message: SDKAssistantMessage, state: RunState): AgentEvent[] {
  const isTopLevel = message.parent_tool_use_id === null
  const messageId = message.message.id
  return message.message.content.flatMap((block) =>
    mapAssistantBlock(block, messageId, isTopLevel, state),
  )
}

function mapAssistantBlock(
  block: AssistantContentBlock,
  messageId: string,
  isTopLevel: boolean,
  state: RunState,
): AgentEvent[] {
  const timestamp = Date.now()
  if (block.type === "tool_use") {
    return startTool(block, state)
  }
  if (!isTopLevel) {
    return []
  }
  if (block.type === "text" && block.text) {
    state.lastAssistantText = block.text
    return [{ type: "message.completed", timestamp, data: { messageId, content: block.text } }]
  }
  if (block.type === "thinking" && block.thinking) {
    return [{ type: "reasoning.completed", timestamp, data: { content: block.thinking } }]
  }
  return []
}

function startTool(
  toolUse: { id: string; name: string; input: unknown },
  state: RunState,
): AgentEvent[] {
  if (state.tools.has(toolUse.id)) {
    return []
  }

  const timestamp = Date.now()
  const started = describeToolStart(toolUse, state.mcpServerKeys)
  state.tools.set(toolUse.id, { name: toolUse.name, started })
  state.stats.toolCalls = (state.stats.toolCalls ?? 0) + 1
  return [
    { type: "tool.started", timestamp, data: started },
    { type: "stats.updated", timestamp, data: snapshotStats(state.stats) },
  ]
}

function mapUserMessage(message: SDKUserMessage, state: RunState): AgentEvent[] {
  const { content } = message.message
  if (typeof content === "string") {
    return []
  }

  const events: AgentEvent[] = []
  for (const block of content) {
    if (block.type !== "tool_result") {
      continue
    }
    const outcome = {
      isError: block.is_error ?? false,
      text: extractToolResultText(block.content),
      structured: message.tool_use_result,
    }
    events.push(...completeTool(block.tool_use_id, outcome, state))
  }
  return events
}

function completeTool(toolId: string, outcome: ClaudeToolOutcome, state: RunState): AgentEvent[] {
  const tool = state.tools.get(toolId)
  if (!tool) {
    return []
  }

  state.tools.delete(toolId)
  const data = describeToolCompletion(tool, outcome)
  return [{ type: "tool.completed", timestamp: Date.now(), data }]
}

function mapToolProgress(message: SDKToolProgressMessage, state: RunState): AgentEvent[] {
  if (!state.tools.has(message.tool_use_id)) {
    return []
  }

  const progressText = `${message.tool_name} running ${message.elapsed_time_seconds}s`
  const data = { toolId: message.tool_use_id, message: progressText }
  return [{ type: "tool.progress", timestamp: Date.now(), data }]
}

function mapResult(message: SDKResultMessage, state: RunState): AgentEvent[] {
  state.hasResult = true
  state.stats = { ...state.stats, ...buildResultStats(message) }
  const statsEvent: AgentEvent = {
    type: "stats.updated",
    timestamp: Date.now(),
    data: snapshotStats(state.stats),
  }

  const errorMessage = getResultErrorMessage(message)
  if (errorMessage !== undefined) {
    state.errorMessage = errorMessage
    return [statsEvent, createErrorEvent("PROVIDER_ERROR", errorMessage)]
  }

  if (message.subtype === "success") {
    state.resultText = message.result
    state.structuredOutput = message.structured_output
  }
  return [statsEvent]
}

function getResultErrorMessage(message: SDKResultMessage): string | undefined {
  if (message.subtype === "success") {
    return message.is_error ? message.result : undefined
  }
  return message.errors.join("; ") || message.subtype
}

function buildResultStats(message: SDKResultMessage): Omit<AgentStats, "toolCalls"> {
  const usages = Object.values(message.modelUsage)
  const contextWindows = usages.map((usage) => usage.contextWindow)
  return {
    tokens: buildTokenStats(usages),
    costUsd: message.total_cost_usd,
    context: usages.length > 0 ? { contextSize: Math.max(...contextWindows) } : undefined,
  }
}

function buildTokenStats(usages: ModelUsage[]): AgentStats["tokens"] {
  const tokens: AgentStats["tokens"] = {
    totalInput: sumOf(usages, getTotalInputTokens),
    cachedInput: sumOf(usages, (usage) => usage.cacheReadInputTokens),
    totalOutput: sumOf(usages, (usage) => usage.outputTokens),
  }

  const thinkingUsages = usages.filter((usage) => usage.thinkingTokens !== undefined)
  if (thinkingUsages.length > 0) {
    tokens.reasoningOutput = sumOf(thinkingUsages, (usage) => usage.thinkingTokens ?? 0)
  }
  return tokens
}

const getTotalInputTokens = (usage: ModelUsage) =>
  usage.inputTokens + usage.cacheReadInputTokens + usage.cacheCreationInputTokens

function extractToolResultText(content: unknown): string {
  if (typeof content === "string") {
    return content
  }
  if (!Array.isArray(content)) {
    return ""
  }

  const texts = content.map(getTextBlockText)
  return texts.filter((text) => text !== "").join("\n")
}

function getTextBlockText(block: unknown): string {
  if (typeof block !== "object" || block === null) {
    return ""
  }
  if (!("type" in block) || block.type !== "text" || !("text" in block)) {
    return ""
  }
  return typeof block.text === "string" ? block.text : ""
}

function sumOf<T>(values: T[], select: (value: T) => number): number {
  return values.reduce((total, value) => total + select(value), 0)
}
