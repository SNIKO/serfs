import { Codex, type Thread } from "@openai/codex-sdk"
import { parseTurnOutput, renderMessages, type UsageCounters } from "../agent.ts"
import { createSessionAgent } from "../agent-session.ts"
import type { Agent, AgentEvent, CodexAgentConfig, RunOptions } from "../types.ts"
import { buildCodexOptions, buildCodexThreadOptions } from "./codex-config.ts"
import { createRawEvent, createRunState, mapCodexEvent } from "./codex-events.ts"

interface CodexConversation {
  thread: Thread
  cumulativeUsage?: UsageCounters
}

export function createCodexAgent(config: CodexAgentConfig): Agent {
  const client = new Codex(buildCodexOptions(config))
  const threadOptions = buildCodexThreadOptions(config)

  return createSessionAgent({
    provider: config.provider,
    model: config.model,
    createDriver() {
      const conversation = { thread: client.startThread(threadOptions) }
      return { turn: (options) => runCodexTurn(conversation, options) }
    },
  })
}

async function* runCodexTurn<T>(
  conversation: CodexConversation,
  options: RunOptions<T>,
): AsyncGenerator<AgentEvent, T> {
  const state = createRunState(conversation.cumulativeUsage)
  const prompt = renderMessages(options.messages)
  const signal = options.abortSignal
  const { events } = await conversation.thread.runStreamed(prompt, {
    outputSchema: options.outputSchema?.toJSONSchema(),
    signal,
  })

  for await (const event of events) {
    if (options.emitRawEvents) yield createRawEvent(event)
    const mapped = mapCodexEvent(event, state)
    if (state.cumulativeUsage) conversation.cumulativeUsage = state.cumulativeUsage
    yield* mapped
    if (state.errorMessage !== undefined) throw new Error(state.errorMessage)
  }

  signal?.throwIfAborted()
  if (!state.cumulativeUsage) throw new Error("Codex run ended without completing the turn")
  state.stats.durationMs = Date.now() - state.startTime
  yield { type: "stats.updated", timestamp: Date.now(), data: state.stats }

  return yield* parseTurnOutput(state.messageContent, options.outputSchema)
}
