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

test("accumulates usage from completed turns", () => {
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
  const second = statsFrom(
    mapCodexEvent(
      completedTurn({
        input_tokens: 60,
        cached_input_tokens: 10,
        cache_write_input_tokens: 0,
        output_tokens: 15,
        reasoning_output_tokens: 7,
      }),
      state,
    ),
  )

  expect(first.tokens).toEqual({
    totalInput: 100,
    cachedInput: 40,
    totalOutput: 20,
    reasoningOutput: 5,
  })
  expect(second.tokens).toEqual({
    totalInput: 160,
    cachedInput: 50,
    totalOutput: 35,
    reasoningOutput: 7,
  })
})
