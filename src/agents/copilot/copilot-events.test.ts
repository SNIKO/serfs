import { expect, test } from "bun:test"
import type { SessionEvent } from "@github/copilot-sdk"
import type { AgentEvent } from "../types.ts"
import { createRunState, mapCopilotEvent } from "./copilot-events.ts"

type UsageEvent = Extract<SessionEvent, { type: "assistant.usage" }>

function statsFrom(events: AgentEvent[]): Extract<AgentEvent, { type: "stats.updated" }>["data"] {
  const event = events[0]
  if (event?.type !== "stats.updated") {
    throw new Error("Expected a stats.updated event")
  }
  return event.data
}

function usageEvent(id: string, data: UsageEvent["data"], agentId?: string): UsageEvent {
  return {
    type: "assistant.usage",
    id,
    parentId: null,
    timestamp: "2026-07-12T00:00:00.000Z",
    ephemeral: true,
    ...(agentId ? { agentId } : {}),
    data,
  }
}

test("accumulates usage events, including delegated calls and omitted counts", () => {
  const state = createRunState()

  const first = statsFrom(
    mapCopilotEvent(
      usageEvent("usage-1", {
        model: "gpt-5",
        inputTokens: 100,
        cacheReadTokens: 40,
        outputTokens: 20,
        reasoningTokens: 5,
        cost: 0.1,
        duration: 10,
      }),
      state,
    ),
  )
  const second = statsFrom(
    mapCopilotEvent(
      usageEvent(
        "usage-2",
        {
          model: "gpt-5",
          inputTokens: 60,
          cacheReadTokens: 10,
          outputTokens: 15,
          initiator: "sub-agent",
        },
        "delegate-1",
      ),
      state,
    ),
  )
  const omitted = statsFrom(mapCopilotEvent(usageEvent("usage-3", { model: "gpt-5" }), state))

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
    reasoningOutput: 5,
  })
  expect(omitted.tokens).toEqual({
    totalInput: 160,
    cachedInput: 50,
    totalOutput: 35,
    reasoningOutput: 5,
  })
  expect(first.costUsd).toBe(0.1)
  expect(first.durationMs).toBe(10)
})
