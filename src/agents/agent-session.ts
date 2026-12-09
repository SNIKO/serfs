import { createAsyncQueue } from "../utils/asyncQueue.ts"
import { addTurnStats, createErrorEvent, snapshotStats } from "./agent.ts"
import type { Agent, AgentEvent, AgentSession, AgentStats, RunHandle, RunOptions } from "./types.ts"

interface SessionDriver {
  turn<T>(options: RunOptions<T>): AsyncGenerator<AgentEvent, T>
  close?(): Promise<void> | void
}

interface SessionAgentOptions extends Pick<Agent, "provider" | "model"> {
  createDriver(mode: "one-shot" | "session"): SessionDriver
  closeProvider?(): Promise<void> | void
}

interface TurnOptions {
  signal?: AbortSignal
  onSettled?(stats: AgentStats | undefined): void
}

export function createSessionAgent(options: SessionAgentOptions): Agent {
  const { provider, model, createDriver, closeProvider } = options
  const sessions = new Set<AgentSession>()
  let closing: Promise<void> | undefined

  return {
    provider,
    model,
    createSession: () => openSession("session"),
    run(options) {
      const session = openSession("one-shot")
      const turn = session.send(options)
      // The one-shot handle reports the turn outcome. Agent close also releases provider resources.
      void Promise.allSettled([session.close()])
      return turn
    },
    close() {
      closing ??= closeAgentSessions(sessions, closeProvider)
      return closing
    },
  }

  function openSession(mode: "one-shot" | "session"): AgentSession {
    const session = createAgentSession({
      createDriver: () => createDriver(mode),
      onClosed: () => sessions.delete(session),
      isAgentClosed: closing !== undefined,
    })
    if (!closing) sessions.add(session)
    return session
  }
}

export async function* rejectTurn(message: string): AsyncGenerator<AgentEvent, never> {
  yield createErrorEvent({ code: "CONFIG_ERROR", message })
  throw new Error(message)
}

function createAgentSession({
  createDriver,
  onClosed,
  isAgentClosed,
}: {
  createDriver: () => SessionDriver
  onClosed: () => void
  isAgentClosed: boolean
}): AgentSession {
  let totals: AgentStats = { tokens: {} }
  let driver: SessionDriver | undefined
  let activeTurn: RunHandle<unknown> | undefined
  let closing: Promise<void> | undefined

  return {
    get stats() {
      return snapshotStats(totals)
    },
    send,
    close() {
      closing ??= closeSession()
      return closing
    },
  }

  function send<T>(options: RunOptions<T>): RunHandle<T> {
    if (isAgentClosed || closing) return createRunHandle(rejectTurn("session is closed"))
    if (activeTurn) return createRunHandle(rejectTurn("a turn is already in progress"))
    if (!options.messages.length) return createRunHandle(rejectTurn("messages must not be empty"))

    const turn = createRunHandle(startTurn(options), {
      signal: options.abortSignal,
      onSettled(stats) {
        if (stats) totals = addTurnStats(totals, stats)
        activeTurn = undefined
      },
    })
    activeTurn = turn
    return turn
  }

  async function closeSession(): Promise<void> {
    try {
      await Promise.allSettled(activeTurn ? [activeTurn] : [])
      await driver?.close?.()
    } finally {
      driver = undefined
      onClosed()
    }
  }

  async function* startTurn<T>(options: RunOptions<T>): AsyncGenerator<AgentEvent, T> {
    options.abortSignal?.throwIfAborted()
    driver ??= createDriver()
    return yield* driver.turn(options)
  }
}

function createRunHandle<T>(
  source: AsyncGenerator<AgentEvent, T>,
  options: TurnOptions = {},
): RunHandle<T> {
  const queue = createAsyncQueue<AgentEvent>()
  const output = collectEvents()
  // A consumer may drain the event stream before awaiting the output.
  void Promise.allSettled([output])
  return Object.assign(output, {
    output,
    [Symbol.asyncIterator]: () => queue[Symbol.asyncIterator](),
  })

  async function collectEvents(): Promise<T> {
    let latestStats: AgentStats | undefined
    let hasFatalError = false
    // Register the active handle before calling the provider.
    await Promise.resolve()
    try {
      while (true) {
        const next = await source.next()
        if (next.done) return next.value
        const event = next.value
        if (event.type === "stats.updated") {
          latestStats = snapshotStats(event.data)
          queue.push({ ...event, data: snapshotStats(latestStats) })
          continue
        }
        if (event.type === "error" && !event.data.recoverable) hasFatalError = true
        queue.push(event)
      }
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err))
      if (!hasFatalError) queue.push(createTurnError(error, options.signal))
      throw error
    } finally {
      options.onSettled?.(latestStats)
      queue.close()
    }
  }
}

function createTurnError(error: Error, signal?: AbortSignal): AgentEvent {
  const isAborted = signal?.aborted === true || error.name === "AbortError"
  return createErrorEvent({
    code: isAborted ? "ABORTED" : "PROVIDER_ERROR",
    message: error.message,
    recoverable: isAborted,
  })
}

async function closeAgentSessions(
  sessions: Set<AgentSession>,
  closeProvider?: () => Promise<void> | void,
): Promise<void> {
  const settled = await Promise.allSettled(Array.from(sessions, (session) => session.close()))
  await closeProvider?.()
  const failure = settled.find((outcome) => outcome.status === "rejected")
  if (failure) throw failure.reason
}
