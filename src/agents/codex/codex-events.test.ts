import { expect, test } from "bun:test"
import type { ThreadEvent, Usage } from "@openai/codex-sdk"
import type { AgentEvent } from "../types.ts"
import { createRunState, mapCodexEvent } from "./codex-events.ts"

function statsFrom(events: AgentEvent[]): Extract<AgentEvent, { type: "stats.updated" }>["data"] {
  const event = events[0]
  if (event?.type !== "stats.updated") {
    throw new Error("Expected a stats.updated event")
  }
  return event.data
}

function completedTurn(usage: Usage): ThreadEvent {
  return { type: "turn.completed", usage }
}

test("reports the difference between consecutive thread usage totals", () => {
  const state = createRunState()

  const first = statsFrom(
    mapCodexEvent(
      completedTurn({
        input_tokens: 100,
        cached_input_tokens: 40,
        cache_write_input_tokens: 0,
        output_tokens: 20,
        reasoning_output_tokens: 5,
      }),
      state,
    ),
  )
  const resumed = createRunState(state.cumulativeUsage)
  const second = statsFrom(
    mapCodexEvent(
      completedTurn({
        input_tokens: 160,
        cached_input_tokens: 50,
        cache_write_input_tokens: 0,
        output_tokens: 35,
        reasoning_output_tokens: 12,
      }),
      resumed,
    ),
  )

  expect(first.tokens).toEqual({
    totalInput: 100,
    cachedInput: 40,
    totalOutput: 20,
    reasoningOutput: 5,
  })
  expect(second.tokens).toEqual({
    totalInput: 60,
    cachedInput: 10,
    totalOutput: 15,
    reasoningOutput: 7,
  })
})
