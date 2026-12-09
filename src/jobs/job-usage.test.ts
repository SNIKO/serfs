import { expect, test } from "bun:test"
import type { AgentSessionState, AgentTurnState, JobState, TokenUsage } from "./job.types.ts"
import { summarizeJobUsage } from "./job-usage.ts"

function turn(tokens: TokenUsage, costUsd?: number): AgentTurnState {
  const usage: AgentTurnState = { turn: 1, status: "done", startedAt: 0, tokens, toolCalls: 1 }
  if (costUsd !== undefined) usage.costUsd = costUsd
  return usage
}

function session(role: string, turns: AgentTurnState[]): AgentSessionState {
  return { role, provider: "p", model: "m", logPath: "/log", turns }
}

test("summarizeJobUsage sums every turn across runs, steps and sessions", () => {
  const state: JobState = {
    jobId: "j",
    flowId: "f",
    status: "done",
    startedAt: 0,
    runs: [
      {
        runId: 0,
        status: "failed",
        startedAt: 0,
        steps: [
          { name: "prep", kind: "code", status: "done" },
          {
            name: "review",
            kind: "agent",
            status: "failed",
            sessions: [
              session("worker", [
                turn({ totalInput: 100, cachedInput: 10, totalOutput: 5 }, 0.5),
                turn({ totalInput: 200, cachedInput: 20, totalOutput: 6 }),
              ]),
              session("reviewer", [turn({ totalInput: 30, cachedInput: 0, totalOutput: 7 }, 0.25)]),
            ],
          },
        ],
      },
      {
        runId: 1,
        status: "done",
        startedAt: 1,
        steps: [
          {
            name: "review",
            kind: "agent",
            status: "done",
            sessions: [session("agent", [turn({ totalInput: 4, cachedInput: 1, totalOutput: 2 })])],
          },
        ],
      },
    ],
  }

  expect(summarizeJobUsage(state)).toEqual({
    tokens: { totalInput: 334, cachedInput: 31, totalOutput: 20 },
    toolCalls: 4,
    costUsd: 0.75,
  })
})

test("summarizeJobUsage omits costUsd when no turn reports one", () => {
  const state: JobState = {
    jobId: "j",
    flowId: "f",
    status: "running",
    startedAt: 0,
    runs: [{ runId: 0, status: "running", startedAt: 0, steps: [] }],
  }
  expect(summarizeJobUsage(state)).toEqual({
    tokens: { totalInput: 0, cachedInput: 0, totalOutput: 0 },
    toolCalls: 0,
  })
})
