import { CopilotClient, type CopilotSession, type SessionEvent } from "@github/copilot-sdk"

import { createAsyncQueue } from "../../utils/asyncQueue.ts"
import { parseTurnOutput, renderMessages } from "../agent.ts"
import { createSessionAgent } from "../agent-session.ts"
import type { Agent, AgentEvent, CopilotAgentConfig, RunOptions } from "../types.ts"
import { buildCopilotClientOptions, buildCopilotSessionOptions } from "./copilot-config.ts"
import { createRawEvent, createRunState, mapCopilotEvent } from "./copilot-events.ts"

export function createCopilotAgent(config: CopilotAgentConfig): Agent {
  const client = new CopilotClient(buildCopilotClientOptions(config))
  const sessionOptions = buildCopilotSessionOptions(config)
  const defaultStreaming = config.copilotOptions?.streaming ?? false

  return createSessionAgent({
    provider: config.provider,
    model: config.model,
    createDriver(mode) {
      const sessionId = mode === "one-shot" ? config.copilotOptions?.sessionId : undefined
      let session: CopilotSession | undefined
      return {
        async *turn(options) {
          session ??= await client.createSession({ ...sessionOptions, sessionId })
          return yield* runCopilotTurn(session, {
            ...options,
            streaming: options.streaming ?? defaultStreaming,
          })
        },
        close: () => session?.disconnect(),
      }
    },
    async closeProvider() {
      await client.stop()
    },
  })
}

async function* runCopilotTurn<T>(
  session: CopilotSession,
  options: RunOptions<T> & { streaming: boolean },
): AsyncGenerator<AgentEvent, T> {
  const state = createRunState({ isStreaming: options.streaming })
  for await (const event of streamCopilotTurn(session, options)) {
    const isDelta =
      event.type === "assistant.message_delta" || event.type === "assistant.reasoning_delta"
    if (options.emitRawEvents && (options.streaming || !isDelta)) yield createRawEvent(event)
    yield* mapCopilotEvent(event, state)
  }

  state.stats.durationMs = Date.now() - state.startTime
  yield { type: "stats.updated", timestamp: Date.now(), data: state.stats }

  if (state.errorMessage !== undefined) throw new Error(state.errorMessage)
  return yield* parseTurnOutput(state.messageContent, options.outputSchema)
}

async function* streamCopilotTurn<T>(
  session: CopilotSession,
  options: RunOptions<T>,
): AsyncGenerator<SessionEvent, void> {
  const signal = options.abortSignal
  signal?.throwIfAborted()

  const queue = createAsyncQueue<SessionEvent>()
  const unsubscribe = session.on((event) => queue.push(event))
  let abortRequest: Promise<void> | undefined
  const abort = () => {
    abortRequest ??= abortTurn()
  }

  try {
    const messageId = await session.send({
      prompt: renderMessages(options.messages),
      responseSchema: options.outputSchema,
    })
    signal?.addEventListener("abort", abort, { once: true })
    if (signal?.aborted) abort()

    yield* readCopilotTurn(queue, { messageId, signal })
    signal?.throwIfAborted()
  } finally {
    signal?.removeEventListener("abort", abort)
    unsubscribe()
    await abortRequest
  }

  async function abortTurn(): Promise<void> {
    try {
      await session.abort()
    } catch (error) {
      queue.fail(error)
    }
  }
}

async function* readCopilotTurn(
  events: AsyncIterable<SessionEvent>,
  { messageId, signal }: { messageId: string; signal: AbortSignal | undefined },
): AsyncGenerator<SessionEvent, void> {
  let hasStarted = false
  for await (const event of events) {
    if (event.type === "session.shutdown") throw new Error("Copilot session shut down")
    if (event.type === "session.error" && !event.agentId) {
      const { originatingMessageId } = event.data
      if (originatingMessageId && originatingMessageId !== messageId) continue
      yield event
      return
    }
    hasStarted ||= startsCopilotTurn(event, messageId)
    const isIdle = event.type === "session.idle" && !event.agentId
    // Cancelling a queued turn can produce an aborted idle before its message is consumed.
    const isCancelledBeforeStart = isIdle && event.data.aborted && signal?.aborted
    if (!hasStarted && !isCancelledBeforeStart) continue
    yield event
    if (!isIdle) continue
    if (event.data.aborted) throw new DOMException("Copilot turn aborted", "AbortError")
    return
  }
}

function startsCopilotTurn(event: SessionEvent, messageId: string): boolean {
  switch (event.type) {
    case "user.message":
      return event.data.messageId === messageId
    case "session.warning":
      return (
        event.data.warningType === "policy_blocked" && event.data.originatingMessageId === messageId
      )
    case "assistant.message":
      return !event.agentId && event.data.originatingMessageId === messageId
    default:
      return false
  }
}
