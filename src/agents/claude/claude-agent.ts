import { type Options as ClaudeOptions, query } from "@anthropic-ai/claude-agent-sdk"

import { renderMessages, runWithEvents, tryParseOutput } from "../agent.ts"
import type { Agent, AgentEvent, ClaudeAgentConfig, RunHandle, RunOptions } from "../types.ts"
import { buildClaudeOptions, getMcpServerKeys } from "./claude-config.ts"
import {
  createErrorEvent,
  createRawEvent,
  createRunState,
  formatParseError,
  mapClaudeMessage,
  type RunState,
  selectOutputSource,
  snapshotStats,
} from "./claude-events.ts"

interface ClaudeRun<T> {
  options: RunOptions<T>
  sdkOptions: ClaudeOptions
  state: RunState
  resolve: (output: T) => void
  reject: (error: Error) => void
}

export function createClaudeAgent(config: ClaudeAgentConfig): Agent {
  return {
    provider: config.provider,
    model: config.model,
    run: (options) => runClaudeAgent(options, config),
    close: closeClaudeAgent,
  }
}

function runClaudeAgent<T = string>(
  options: RunOptions<T>,
  config: ClaudeAgentConfig,
): RunHandle<T> {
  const abortController = linkAbortController(options.abortSignal)
  const sdkOptions = buildClaudeOptions(config, {
    abortController,
    includePartialMessages: options.streaming ?? false,
    outputSchema: options.outputSchema?.toJSONSchema(),
  })
  const state = createRunState(getMcpServerKeys(sdkOptions))
  const { promise, resolve, reject } = Promise.withResolvers<T>()
  const events = streamClaudeRunEvents({ options, sdkOptions, state, resolve, reject })

  return runWithEvents(events, promise, reject)
}

async function* streamClaudeRunEvents<T>(run: ClaudeRun<T>): AsyncGenerator<AgentEvent, void> {
  try {
    yield* runClaudeQuery(run)
    yield* finishClaudeRun(run)
  } catch (error) {
    const runError = error instanceof Error ? error : new Error(String(error))
    const isAborted = run.options.abortSignal?.aborted ?? false
    // The SDK throws after an error result, which has already produced its error event.
    if (run.state.errorMessage === undefined) {
      yield createErrorEvent(isAborted ? "ABORTED" : "PROVIDER_ERROR", runError.message, isAborted)
    }
    run.reject(runError)
  }
}

async function* runClaudeQuery<T>(run: ClaudeRun<T>): AsyncGenerator<AgentEvent, void> {
  const { options, sdkOptions, state } = run
  const prompt = renderMessages(options.messages)
  const claudeQuery = query({ prompt, options: sdkOptions })
  let isDrained = false

  try {
    for await (const message of claudeQuery) {
      if (options.emitRawEvents ?? false) {
        yield createRawEvent(message)
      }
      yield* mapClaudeMessage(message, state)
    }
    isDrained = true
  } finally {
    if (!isDrained) {
      claudeQuery.close()
    }
  }
}

async function* finishClaudeRun<T>(run: ClaudeRun<T>): AsyncGenerator<AgentEvent, void> {
  const { options, state } = run
  if (state.errorMessage !== undefined) {
    run.reject(new Error(state.errorMessage))
    return
  }
  if (!state.hasResult) {
    const isAborted = options.abortSignal?.aborted ?? false
    throw new Error(isAborted ? "Claude run aborted" : "Claude run ended without a result")
  }

  state.stats.durationMs = Date.now() - state.startTime
  yield { type: "stats.updated", timestamp: Date.now(), data: snapshotStats(state.stats) }

  const outputSource = selectOutputSource(state, options.outputSchema !== undefined)
  const parsedOutput = tryParseOutput<T>(outputSource, options.outputSchema, formatParseError)
  if (!parsedOutput.ok) {
    yield parsedOutput.event
    run.reject(parsedOutput.error)
    return
  }

  run.resolve(parsedOutput.output)
}

function linkAbortController(signal?: AbortSignal): AbortController {
  const abortController = new AbortController()
  if (signal?.aborted) {
    abortController.abort(signal.reason)
    return abortController
  }

  signal?.addEventListener("abort", () => abortController.abort(signal.reason), { once: true })
  return abortController
}

function closeClaudeAgent(): Promise<void> {
  return Promise.resolve()
}
