import { type Options as ClaudeOptions, query } from "@anthropic-ai/claude-agent-sdk"
import { parseTurnOutput, renderMessages, type UsageCounters } from "../agent.ts"
import { createSessionAgent, rejectTurn } from "../agent-session.ts"
import type { Agent, AgentEvent, ClaudeAgentConfig, RunOptions } from "../types.ts"
import { buildClaudeOptions, getMcpServerKeys } from "./claude-config.ts"
import {
  createRawEvent,
  createRunState,
  mapClaudeMessage,
  type RunState,
  selectOutputSource,
} from "./claude-events.ts"

interface ClaudeConversation {
  id?: string
  cumulativeUsage?: UsageCounters
}

export function createClaudeAgent(config: ClaudeAgentConfig): Agent {
  return createSessionAgent({
    provider: config.provider,
    model: config.model,
    createDriver() {
      const conversation: ClaudeConversation = {}
      return { turn: (options) => runClaudeTurn(options, { config, conversation }) }
    },
  })
}

async function* runClaudeTurn<T>(
  options: RunOptions<T>,
  { config, conversation }: { config: ClaudeAgentConfig; conversation: ClaudeConversation },
): AsyncGenerator<AgentEvent, T> {
  if (conversation.id !== undefined && config.claudeOptions?.persistSession === false) {
    return yield* rejectTurn("Claude sessions require persistSession")
  }

  const abortController = new AbortController()
  const sdkOptions = buildClaudeOptions(config, {
    abortController,
    includePartialMessages: options.streaming ?? false,
    outputSchema: options.outputSchema?.toJSONSchema(),
    resume: conversation.id,
  })
  const state = createRunState(getMcpServerKeys(sdkOptions), conversation.cumulativeUsage)
  yield* streamClaudeQuery(options, { sdkOptions, abortController, state, conversation })
  if (state.errorMessage !== undefined) throw new Error(state.errorMessage)
  options.abortSignal?.throwIfAborted()
  if (!state.hasResult) throw new Error("Claude run ended without a result")

  state.stats.durationMs = Date.now() - state.startTime
  yield { type: "stats.updated", timestamp: Date.now(), data: state.stats }

  const output = selectOutputSource(state, { hasOutputSchema: options.outputSchema !== undefined })
  return yield* parseTurnOutput(output, options.outputSchema)
}

async function* streamClaudeQuery(
  options: Pick<RunOptions, "messages" | "abortSignal" | "emitRawEvents">,
  {
    sdkOptions,
    abortController,
    state,
    conversation,
  }: {
    sdkOptions: ClaudeOptions
    abortController: AbortController
    state: RunState
    conversation: ClaudeConversation
  },
): AsyncGenerator<AgentEvent, void> {
  const signal = options.abortSignal
  const abort = () => abortController.abort(signal?.reason)
  const prompt = renderMessages(options.messages)
  let claudeQuery: ReturnType<typeof query> | undefined

  signal?.throwIfAborted()
  signal?.addEventListener("abort", abort, { once: true })
  try {
    claudeQuery = query({ prompt, options: sdkOptions })
    for await (const message of claudeQuery) {
      const reportsSessionId =
        message.type === "result" || (message.type === "system" && message.subtype === "init")
      if (reportsSessionId && message.session_id) conversation.id = message.session_id
      if (options.emitRawEvents) yield createRawEvent(message)
      yield* mapClaudeMessage(message, state)
      // The turn is over at `result`; the CLI can stay alive past it, e.g. for a background task.
      if (state.hasResult) break
    }
  } finally {
    signal?.removeEventListener("abort", abort)
    if (state.cumulativeUsage) conversation.cumulativeUsage = state.cumulativeUsage
    claudeQuery?.close()
  }
}
