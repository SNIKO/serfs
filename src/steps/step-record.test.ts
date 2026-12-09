import { expect, test } from "bun:test"
import type { JobState } from "../jobs/index.ts"
import {
  addSession,
  appendAgentStep,
  appendCodeStep,
  applyTurnStats,
  finalizeStep,
  finalizeTurn,
  startStep,
  startTurn,
} from "./step-record.ts"

function makeJobState(): JobState {
  return {
    jobId: "j",
    flowId: "f",
    status: "running",
    startedAt: 0,
    runs: [{ runId: 0, status: "running", startedAt: 0, steps: [] }],
  }
}

const identity = { role: "worker", provider: "copilot", model: "gpt-5.2", logPath: "/log" }

test("appendCodeStep and appendAgentStep add pending steps of their kind to the latest run", () => {
  const s = makeJobState()
  const code = appendCodeStep(s, "post")
  const agent = appendAgentStep(s, "investigate")
  expect(code).toEqual({ name: "post", kind: "code", status: "pending" })
  expect(agent).toEqual({ name: "investigate", kind: "agent", status: "pending", sessions: [] })
  expect(s.runs[0]?.steps).toEqual([code, agent])
})

test("startStep and finalizeStep record status, timing and error", () => {
  const step = appendCodeStep(makeJobState(), "x")
  startStep(step, 42)
  expect(step).toEqual(expect.objectContaining({ status: "running", startedAt: 42 }))
  finalizeStep(step, { status: "failed", endedAt: 99, error: "boom" })
  expect(step).toEqual(expect.objectContaining({ status: "failed", endedAt: 99, error: "boom" }))
})

test("addSession rejects a second session with the same role in one step", () => {
  const step = appendAgentStep(makeJobState(), "review")
  addSession(step, identity)
  addSession(step, { ...identity, role: "reviewer" })
  expect(step.sessions.map((session) => session.role)).toEqual(["worker", "reviewer"])
  expect(() => addSession(step, identity)).toThrow(/already has a "worker"/)
})

test("startTurn numbers turns from 1 and finalizeTurn records the outcome", () => {
  const session = addSession(appendAgentStep(makeJobState(), "x"), identity)
  const first = startTurn(session, 10)
  finalizeTurn(first, { status: "done", endedAt: 20 })
  const second = startTurn(session, 30)
  expect(first).toEqual(expect.objectContaining({ turn: 1, status: "done", endedAt: 20 }))
  expect(second).toEqual(expect.objectContaining({ turn: 2, status: "running", startedAt: 30 }))
})

test("applyTurnStats keeps the latest snapshot and leaves the session without usage", () => {
  const session = addSession(appendAgentStep(makeJobState(), "x"), identity)
  const turn = startTurn(session, 0)

  const firstStats = {
    tokens: { totalInput: 100, cachedInput: 40, totalOutput: 50 },
    toolCalls: 1,
    costUsd: 0.04,
  }
  const lastStats = { tokens: { totalInput: 200, totalOutput: 80 }, toolCalls: 3 }
  applyTurnStats(turn, firstStats)
  applyTurnStats(turn, lastStats)

  const latest = { totalInput: 200, cachedInput: 40, totalOutput: 80 }
  expect(turn).toEqual(expect.objectContaining({ tokens: latest, toolCalls: 3, costUsd: 0.04 }))
  expect(session).not.toHaveProperty("tokens")
})
