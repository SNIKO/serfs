import { expect, mock, test } from "bun:test"
import type { Options, SDKResultSuccess, SDKSystemMessage } from "@anthropic-ai/claude-agent-sdk"

import type { RunOptions } from "../types.ts"
import { createClaudeAgent } from "./claude-agent.ts"

const prompt: RunOptions = { messages: [{ role: "user", content: "hello" }] }
const calls: (Options | undefined)[] = []
const closedQueries: number[] = []
const neverEnds = Symbol("never ends")
const response: Pick<
  SDKResultSuccess,
  "type" | "subtype" | "session_id" | "is_error" | "result" | "modelUsage" | "total_cost_usd"
> = {
  type: "result",
  subtype: "success",
  session_id: "provider-session",
  is_error: false,
  result: "ok",
  modelUsage: {},
  total_cost_usd: 0,
}
const replies: (
  | typeof response
  | Pick<SDKSystemMessage, "type" | "subtype" | "session_id">
  | Error
  | typeof neverEnds
)[][] = []

mock.module("@anthropic-ai/claude-agent-sdk", () => ({
  query({ options }: { options?: Options }) {
    const queryIndex = calls.push(options) - 1
    const messages = replies.shift() ?? [response]
    return Object.assign(
      (async function* () {
        for (const message of messages) {
          if (message === neverEnds) await new Promise(() => {})
          if (message instanceof Error) throw message
          yield message
        }
      })(),
      { close: () => closedQueries.push(queryIndex) },
    )
  },
}))

test("resumes the provider session and opens independent one-shot runs", async () => {
  calls.length = 0
  const agent = createClaudeAgent({ provider: "claude", model: "test" })
  const session = agent.createSession()
  expect(await session.send(prompt)).toBe("ok")
  expect(await session.send(prompt)).toBe("ok")
  expect(await agent.run(prompt)).toBe("ok")
  expect(calls.map((options) => options?.resume)).toEqual([
    undefined,
    "provider-session",
    undefined,
  ])
  await agent.close()
})

test("allows one turn per Claude session with persistence disabled", async () => {
  calls.length = 0
  const agent = createClaudeAgent({
    provider: "claude",
    model: "test",
    claudeOptions: { persistSession: false },
  })
  const session = agent.createSession()
  expect(await session.send(prompt)).toBe("ok")
  const followUp = session.send(prompt)
  expect(await Array.fromAsync(followUp)).toEqual([
    {
      type: "error",
      timestamp: expect.any(Number),
      data: {
        code: "CONFIG_ERROR",
        message: "Claude sessions require persistSession",
        recoverable: false,
      },
    },
  ])
  await expect(followUp).rejects.toThrow("Claude sessions require persistSession")
  expect(calls).toHaveLength(1)
  expect(await agent.run(prompt)).toBe("ok")
  await agent.close()
})

test("resumes from the latest session ID reported by the preceding turn", async () => {
  calls.length = 0
  replies.push(
    [
      { type: "system", subtype: "init", session_id: "initial-id" },
      { ...response, session_id: "forked-id" },
    ],
    [{ ...response, session_id: "updated-id" }],
  )
  const agent = createClaudeAgent({ provider: "claude", model: "test" })
  const session = agent.createSession()
  expect(await session.send(prompt)).toBe("ok")
  expect(await session.send(prompt)).toBe("ok")
  expect(await session.send(prompt)).toBe("ok")
  expect(calls.map((options) => options?.resume)).toEqual([undefined, "forked-id", "updated-id"])
  await agent.close()
})

test("retries a failed first turn without persistence when Claude reported no session ID", async () => {
  calls.length = 0
  replies.push([new Error("Claude failed to start")])
  const agent = createClaudeAgent({
    provider: "claude",
    model: "test",
    claudeOptions: { persistSession: false },
  })
  const session = agent.createSession()
  await expect(session.send(prompt)).rejects.toThrow("Claude failed to start")
  expect(await session.send(prompt)).toBe("ok")
  expect(calls.map((options) => options?.resume)).toEqual([undefined, undefined])
  await expect(session.send(prompt)).rejects.toThrow("Claude sessions require persistSession")
  await agent.close()
})

test("ends the turn at the result and closes Claude when the CLI stays alive", async () => {
  calls.length = 0
  closedQueries.length = 0
  replies.push([response, neverEnds])
  const agent = createClaudeAgent({ provider: "claude", model: "test" })
  expect(await agent.run(prompt)).toBe("ok")
  expect(closedQueries).toEqual([0])
  await agent.close()
})

test("a turn Claude leaves running blocks neither the next session turn nor close", async () => {
  calls.length = 0
  closedQueries.length = 0
  replies.push([response, neverEnds], [{ ...response, result: "second" }, neverEnds])
  const agent = createClaudeAgent({ provider: "claude", model: "test" })
  const session = agent.createSession()
  expect(await session.send(prompt)).toBe("ok")
  expect(await session.send(prompt)).toBe("second")
  await session.close()
  expect(closedQueries).toEqual([0, 1])
  expect(calls.map((options) => options?.resume)).toEqual([undefined, "provider-session"])
  await agent.close()
})
