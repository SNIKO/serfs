import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { JobState } from "../jobs/job.types.ts"
import { jobDir } from "./state-paths.ts"
import { recoverInterruptedJobs } from "./state-recovery.ts"
import { loadState, saveState } from "./state-store.ts"

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "serfs-recovery-"))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

function interruptedJob(jobId: string): JobState {
  const usage = { tokens: { totalInput: 0, cachedInput: 0, totalOutput: 0 }, toolCalls: 0 }
  return {
    jobId,
    flowId: "f",
    status: "running",
    startedAt: 0,
    runs: [
      { runId: 0, status: "done", startedAt: 0, endedAt: 1, steps: [] },
      {
        runId: 1,
        status: "running",
        startedAt: 2,
        steps: [
          { name: "prep", kind: "code", status: "done", startedAt: 2, endedAt: 3 },
          {
            name: "gaps",
            kind: "agent",
            status: "running",
            startedAt: 3,
            sessions: [
              {
                role: "worker",
                provider: "copilot",
                model: "m",
                logPath: "/log",
                turns: [
                  { turn: 1, status: "done", startedAt: 3, endedAt: 4, ...usage },
                  { turn: 2, status: "running", startedAt: 5, ...usage },
                ],
              },
            ],
          },
        ],
      },
    ],
  }
}

test("marks a running job and its running run, step and turn as interrupted", async () => {
  await saveState(jobDir("f", "J1", dir), interruptedJob("J1"))

  await recoverInterruptedJobs("f", dir)

  const state = await loadState(jobDir("f", "J1", dir))
  if (!state) throw new Error("state missing")
  expect(state.status).toBe("failed")
  expect(state.error).toMatch(/interrupted/i)
  const [finishedRun, interruptedRun] = state.runs
  expect(finishedRun.status).toBe("done")
  expect(interruptedRun.status).toBe("failed")
  const [prep, gaps] = interruptedRun.steps
  expect(prep.status).toBe("done")
  expect(gaps.status).toBe("failed")
  if (gaps.kind !== "agent") throw new Error("expected an agent step")
  expect(gaps.sessions[0].turns.map((turn) => turn.status)).toEqual(["done", "failed"])
})

test("leaves finished jobs untouched and ignores a missing flow directory", async () => {
  const finished: JobState = { ...interruptedJob("J2"), status: "done", endedAt: 9 }
  await saveState(jobDir("f", "J2", dir), finished)

  await recoverInterruptedJobs("f", dir)
  await recoverInterruptedJobs("no-such-flow", dir)

  expect(await loadState(jobDir("f", "J2", dir))).toEqual(finished)
})
