import { expect, test } from "bun:test"
import { z } from "zod"

import { createSessionAgent } from "./agent-session.ts"
import type { AgentEvent, AgentStats, ErrorCode, RunHandle, RunOptions } from "./types.ts"

const prompt: RunOptions = { messages: [{ role: "user", content: "hello" }] }
const identity = { provider: "test", model: "test-model" }
const stringSchema = z.string()

test("guards busy and closed sessions and closes the driver after the active turn", async () => {
  const gate = Promise.withResolvers<void>()
  const calls: string[] = []
  const agent = createSessionAgent({
    ...identity,
    createDriver: () => ({
      async *turn() {
        await gate.promise
        calls.push("turn")
        yield { type: "stats.updated", timestamp: 0, data: { tokens: {} } }
        throw new Error("provider failed")
      },
      close() {
        calls.push("session")
      },
    }),
    closeProvider() {
      calls.push("agent")
    },
  })
  const session = agent.createSession()
  const turn = session.send(prompt)
  await expectFailure(session.send(prompt), "CONFIG_ERROR", "a turn is already in progress")

  const closing = agent.close()
  expect(session.close()).toBe(session.close())
  expect(closing).toBe(agent.close())
  await expectFailure(session.send(prompt), "CONFIG_ERROR", "session is closed")
  expect(calls).toEqual([])
  gate.resolve()
  await expectFailure(turn, "PROVIDER_ERROR", "provider failed")
  await closing
  expect(calls).toEqual(["turn", "session", "agent"])
  await expectFailure(agent.run(prompt), "CONFIG_ERROR", "session is closed")
})

test("sums settled turn counters and keeps the latest context across failures", async () => {
  const gate = Promise.withResolvers<void>()
  const firstStats = Promise.withResolvers<void>()
  let turns = 0
  const agent = createSessionAgent({
    ...identity,
    createDriver: () => ({
      async *turn<T>(options: RunOptions<T>): AsyncGenerator<AgentEvent, T> {
        turns += 1
        const stats: AgentStats = { tokens: { totalInput: turns }, toolCalls: 0 }
        if (turns === 1) {
          stats.context = { usedTokens: 10 }
          yield { type: "stats.updated", timestamp: 0, data: stats }
          firstStats.resolve()
          await gate.promise
          stats.tokens.totalInput = 4
        }
        if (turns === 2) stats.context = { usedTokens: 20 }
        yield { type: "stats.updated", timestamp: 0, data: stats }
        if (turns === 1) throw new Error("first turn failed")
        return options.outputSchema?.parse("ok") ?? failMissingTestSchema()
      },
    }),
  })
  const session = agent.createSession()
  const first = session.send(prompt)
  await firstStats.promise
  expect(session.stats).toEqual({ tokens: {} })
  gate.resolve()
  const events = await Array.fromAsync(first)
  await expect(first).rejects.toThrow("first turn failed")
  expect(
    events
      .filter((event) => event.type === "stats.updated")
      .map((event) => event.data.tokens.totalInput),
  ).toEqual([1, 4])
  expect(session.stats).toEqual({
    tokens: { totalInput: 4 },
    context: { usedTokens: 10 },
    toolCalls: 0,
  })

  const options = { ...prompt, outputSchema: stringSchema }
  expect(await session.send(options)).toBe("ok")
  expect(await session.send(options)).toBe("ok")
  await session.close()
  const totals = { tokens: { totalInput: 9 }, context: { usedTokens: 20 }, toolCalls: 0 }
  expect(session.stats).toEqual(totals)
  session.stats.tokens.totalInput = 100
  expect(session.stats).toEqual(totals)
})

test("opens independently and closes a one-shot session when its turn settles", async () => {
  const released = Promise.withResolvers<void>()
  let opened = 0
  const agent = createSessionAgent({
    ...identity,
    createDriver() {
      const id = ++opened
      return {
        async *turn<T>(options: RunOptions<T>): AsyncGenerator<AgentEvent, T> {
          yield { type: "stats.updated", timestamp: 0, data: { tokens: {} } }
          return options.outputSchema?.parse(String(id)) ?? failMissingTestSchema()
        },
        close() {
          if (id === 2) released.resolve()
        },
      }
    },
  })
  const session = agent.createSession()
  await expectFailure(session.send({ messages: [] }), "CONFIG_ERROR", "messages must not be empty")
  expect(opened).toBe(0)
  const options = { ...prompt, outputSchema: stringSchema }
  expect(await session.send(options)).toBe("1")
  expect(await agent.run(options)).toBe("2")
  await released.promise
  expect(await session.send(options)).toBe("1")
  await agent.close()
})

async function expectFailure(turn: RunHandle, code: ErrorCode, message: string): Promise<void> {
  const events = await Array.fromAsync(turn)
  const errors = events.filter((event) => event.type === "error")
  expect(errors.map((event) => event.data)).toEqual([{ code, message, recoverable: false }])
  await expect(turn).rejects.toThrow(message)
}

function failMissingTestSchema(): never {
  throw new Error("Example turn requires a schema")
}
