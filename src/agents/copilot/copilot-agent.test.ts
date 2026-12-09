import { afterAll, expect, mock, test } from "bun:test"
import type { SessionEvent } from "@github/copilot-sdk"
import * as copilotSdk from "@github/copilot-sdk"

import type { RunOptions } from "../types.ts"
import { createCopilotAgent } from "./copilot-agent.ts"

const sdkExports = { ...copilotSdk }
const options: RunOptions = { messages: [{ role: "user", content: "hello" }], emitRawEvents: true }
const envelope = { id: "event", parentId: null, timestamp: "2026-12-08T00:00:00.000Z" }
const providerEvents: SessionEvent[] = [
  { ...envelope, type: "user.message", data: { messageId: "turn", content: "hello" } },
  {
    ...envelope,
    type: "assistant.message_delta",
    ephemeral: true,
    data: { messageId: "assistant", deltaContent: "hi" },
  },
  {
    ...envelope,
    type: "assistant.reasoning_delta",
    ephemeral: true,
    data: { reasoningId: "reason", deltaContent: "think" },
  },
  { ...envelope, type: "assistant.message", data: { messageId: "assistant", content: "hi" } },
  { ...envelope, type: "session.idle", ephemeral: true, data: {} },
]

afterAll(() => mock.module("@github/copilot-sdk", () => sdkExports))

test("emits raw and mapped deltas only when the turn enables streaming", async () => {
  mockCopilotSession(() => providerEvents)
  const agent = createCopilotAgent({ provider: "copilot", model: "test" })
  const session = agent.createSession()
  try {
    const streaming = await Array.fromAsync(session.send({ ...options, streaming: true }))
    expect(streaming.filter((event) => event.type === "raw").map((event) => event.data)).toEqual(
      providerEvents,
    )
    expect(streaming.map((event) => event.type)).toContain("message.delta")
    expect(streaming.map((event) => event.type)).toContain("reasoning.delta")

    const expectedRaw = providerEvents.filter(
      (event) =>
        event.type !== "assistant.message_delta" && event.type !== "assistant.reasoning_delta",
    )
    for (const turn of [session.send({ ...options, streaming: false }), agent.run(options)]) {
      const events = await Array.fromAsync(turn)
      expect(events.filter((event) => event.type === "raw").map((event) => event.data)).toEqual(
        expectedRaw,
      )
      expect(events.map((event) => event.type)).not.toContain("message.delta")
      expect(events.map((event) => event.type)).not.toContain("reasoning.delta")
      expect(await turn).toBe("hi")
    }
  } finally {
    await agent.close()
  }
})

test("recovers after a queued turn aborts before its user message arrives", async () => {
  const queued = Promise.withResolvers<void>()
  const abortedIdle: SessionEvent = {
    ...envelope,
    type: "session.idle",
    ephemeral: true,
    data: { aborted: true },
  }
  mockCopilotSession(
    (turnNumber) => {
      if (turnNumber > 1) return providerEvents
      queued.resolve()
      return []
    },
    [abortedIdle],
  )

  const agent = createCopilotAgent({ provider: "copilot", model: "test" })
  const session = agent.createSession()
  const controller = new AbortController()
  try {
    const turn = session.send({ ...options, abortSignal: controller.signal })
    await queued.promise
    controller.abort()
    const events = await Array.fromAsync(turn)
    const errors = events.filter((event) => event.type === "error")
    expect(errors.map((event) => event.data.code)).toEqual(["ABORTED"])
    await expect(turn).rejects.toThrow("Copilot turn aborted")
    expect(await session.send(options)).toBe("hi")
  } finally {
    await agent.close()
  }
})

function mockCopilotSession(
  eventsForTurn: (turnNumber: number) => SessionEvent[],
  abortEvents: SessionEvent[] = [],
): void {
  mock.module("@github/copilot-sdk", () => ({
    ...sdkExports,
    CopilotClient: class {
      async createSession() {
        let receive: ((event: SessionEvent) => void) | undefined
        let turnNumber = 0
        return {
          on(listener: (event: SessionEvent) => void) {
            receive = listener
            return () => {
              receive = undefined
            }
          },
          async send() {
            turnNumber += 1
            for (const event of eventsForTurn(turnNumber)) receive?.(event)
            return "turn"
          },
          async abort() {
            for (const event of abortEvents) receive?.(event)
          },
          async disconnect() {},
        }
      }
      async stop() {}
    },
  }))
}
