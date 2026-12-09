import type {
  AgentErrorEvent,
  AgentEvent,
  AgentStats,
  ErrorCode,
  Message,
  RunOptions,
} from "./types.ts"

export type UsageCounters = Pick<AgentStats, "tokens" | "costUsd">

const TOKEN_COUNTERS = ["totalInput", "cachedInput", "totalOutput", "reasoningOutput"] as const
const RUN_COUNTERS = ["toolCalls", "costUsd", "durationMs"] as const

export function renderMessages(messages: Message[]): string {
  return messages
    .map((msg) => `<message role="${msg.role}">\n${msg.content.trim()}\n</message>`)
    .join("\n\n")
}

export function snapshotStats(stats: AgentStats): AgentStats {
  const snapshot = { ...stats, tokens: { ...stats.tokens } }
  if (stats.context) snapshot.context = { ...stats.context }
  return snapshot
}

export function subtractPreviousUsage(
  usage: UsageCounters,
  previous?: UsageCounters,
): UsageCounters {
  if (!previous) return usage
  const counters = { ...usage, tokens: { ...usage.tokens } }
  if (usage.costUsd !== undefined) {
    const baseline = previous.costUsd ?? 0
    if (usage.costUsd < baseline) return usage
    counters.costUsd = usage.costUsd - baseline
  }
  for (const key of TOKEN_COUNTERS) {
    const current = usage.tokens[key]
    if (current === undefined) continue
    const baseline = previous.tokens[key] ?? 0
    if (current < baseline) return usage
    counters.tokens[key] = current - baseline
  }
  return counters
}

export function stripCodeBlock(content: string): string {
  const trimmed = content.trim()
  const fence = /^```[\w-]*\s*\n?([\s\S]*?)\n?```$/m
  const match = trimmed.match(fence)
  return match?.[1]?.trim() ?? trimmed
}

export async function* parseTurnOutput<T>(
  rawOutput: string,
  schema: RunOptions<T>["outputSchema"],
): AsyncGenerator<AgentEvent, T> {
  const cleaned = stripCodeBlock(rawOutput)
  // RunOptions defaults to string when the caller supplies no output schema.
  if (!schema) return cleaned as T

  try {
    return schema.parse(JSON.parse(cleaned))
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err))
    yield createErrorEvent({
      code: "PARSE_ERROR",
      message: `Failed to parse output: ${error.message}`,
    })
    throw error
  }
}

export function addTurnStats(totals: AgentStats, turn: AgentStats): AgentStats {
  const next = snapshotStats(totals)
  for (const key of RUN_COUNTERS) {
    if (turn[key] !== undefined) next[key] = (next[key] ?? 0) + turn[key]
  }
  for (const key of TOKEN_COUNTERS) {
    if (turn.tokens[key] !== undefined)
      next.tokens[key] = (next.tokens[key] ?? 0) + turn.tokens[key]
  }
  if (turn.context) next.context = { ...turn.context }
  return next
}

export function createErrorEvent({
  code,
  message,
  recoverable = false,
}: {
  code: ErrorCode
  message: string
  recoverable?: boolean
}): AgentErrorEvent {
  return { type: "error", timestamp: Date.now(), data: { code, message, recoverable } }
}
