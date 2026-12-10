import { afterEach, beforeEach, expect, mock, test } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import type { AgentConfig, AgentEvent, RunHandle, RunOptions } from "../agents/index.ts"
import { createEventBus } from "../events/index.ts"
import { buildJobContext, type JobContext } from "../jobs/index.ts"
import type { AgentStepState, JobState } from "../jobs/job.types.ts"
import { setHomeDirForTest } from "../state/index.ts"
import { createAsyncQueue } from "../utils/asyncQueue.ts"
import { parseReviewVerdict } from "./review-loop-prompts.ts"

interface ScriptedAgent {
  outputs: unknown[]
  prompts: string[]
  schemas: unknown[]
  sessionsCreated: number
  closed: number
}

let scripts = new Map<string, ScriptedAgent>()

mock.module("../agents/index.ts", () => ({
  createAgent: (cfg: AgentConfig) => createScriptedAgent(cfg),
}))

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "serfs-reviewloop-"))
  setHomeDirForTest(dir)
  scripts = new Map()
})
afterEach(async () => {
  setHomeDirForTest()
  await rm(dir, { recursive: true, force: true })
})

const workerAgent = { provider: "claude", model: "worker-model" } as const
const reviewerAgent = { provider: "codex", model: "reviewer-model" } as const

function script(model: string, outputs: unknown[]): ScriptedAgent {
  const scripted: ScriptedAgent = {
    outputs,
    prompts: [],
    schemas: [],
    sessionsCreated: 0,
    closed: 0,
  }
  scripts.set(model, scripted)
  return scripted
}

function createScriptedAgent(cfg: AgentConfig) {
  const scripted = scripts.get(cfg.model)
  if (!scripted) throw new Error(`no script for ${cfg.model}`)
  return {
    provider: cfg.provider,
    model: cfg.model,
    createSession() {
      scripted.sessionsCreated += 1
      return { send: (options: RunOptions<unknown>) => sendScripted(scripted, options) }
    },
    run() {
      throw new Error("review loop must use sessions")
    },
    close() {
      scripted.closed += 1
      return Promise.resolve()
    },
  }
}

function sendScripted(scripted: ScriptedAgent, options: RunOptions<unknown>): RunHandle<unknown> {
  const [message] = options.messages
  scripted.prompts.push(message?.content ?? "")
  scripted.schemas.push(options.outputSchema)
  const next = scripted.outputs.shift()
  const queue = createAsyncQueue<AgentEvent>()
  queue.close()
  let promise = Promise.resolve(next)
  if (next instanceof Error) {
    promise = Promise.reject(next)
    promise.catch(() => {})
  }
  const handle = Promise.resolve(undefined) as RunHandle<unknown>
  handle[Symbol.asyncIterator] = () => queue[Symbol.asyncIterator]()
  handle.output = promise
  return handle
}

function jobState(): JobState {
  return {
    jobId: "j",
    flowId: "f",
    status: "running",
    startedAt: 0,
    runs: [{ runId: 0, status: "running", startedAt: 0, steps: [] }],
  }
}

function context(): JobContext {
  return buildJobContext({
    state: jobState(),
    flowId: "f",
    jobId: "j",
    runId: 0,
    workspaceDir: dir,
    events: createEventBus(),
    signal: new AbortController().signal,
  })
}

function loopStep(ctx: JobContext): AgentStepState {
  const step = ctx.history.runs[0]?.steps[0]
  if (step?.kind !== "agent") throw new Error("expected an agent step")
  return step
}

const loopOptions = {
  stepId: "implement",
  maxRounds: 3,
  worker: { agent: workerAgent, prompt: "Fix {{ISSUE}}.", vars: { ISSUE: "BUG-1" } },
  reviewer: { agent: reviewerAgent, prompt: "Check for tests." },
}

function verdictReply(approved: boolean, message: string): string {
  return `**SERFS_REVIEW_RESULT**: ${approved}\n\n${message}`
}

test("passes comments between worker and reviewer sessions until approval, then summarizes", async () => {
  const worker = script("worker-model", ["first try", "added tests", "Fixed BUG-1 with tests."])
  const reviewer = script("reviewer-model", [
    verdictReply(false, "Add tests."),
    verdictReply(true, "Looks good."),
  ])
  const ctx = context()

  const result = await ctx.reviewLoop(loopOptions)

  expect(result).toEqual({
    approved: true,
    message: "Looks good.",
    output: "Fixed BUG-1 with tests.",
  })
  expect(worker.sessionsCreated).toBe(1)
  expect(reviewer.sessionsCreated).toBe(1)
  expect(worker.closed).toBe(1)
  expect(reviewer.closed).toBe(1)

  expect(worker.prompts[0]).toBe("Fix BUG-1.")
  expect(worker.prompts[1]).toContain("Add tests.")
  expect(worker.prompts[2]).toContain("approved your work after 2 review round(s)")
  expect(worker.prompts[2]).toContain("Looks good.")
  expect(reviewer.prompts[0]).toContain("Check for tests.")
  expect(reviewer.prompts[0]).not.toContain("Fix BUG-1.")
  expect(reviewer.prompts[0]).toContain("first try")
  expect(reviewer.prompts[1]).toContain("added tests")
  expect(reviewer.prompts[0]).toContain("**SERFS_REVIEW_RESULT**: <true|false>")
  expect(reviewer.schemas).toEqual([undefined, undefined])

  const step = loopStep(ctx)
  expect(step.status).toBe("done")
  expect(step.sessions.map((session) => session.role)).toEqual(["worker", "reviewer"])
  const [workerSession, reviewerSession] = step.sessions
  expect(workerSession?.turns.map((turn) => turn.from)).toEqual([undefined, "reviewer", undefined])
  expect(reviewerSession?.turns.map((turn) => turn.from)).toEqual(["worker", "worker"])
  const reviewerLog = await readFile(reviewerSession?.logPath ?? "", "utf8")
  expect(reviewerLog).toContain("SERFS_REVIEW_RESULT**: true")
})

test("ends done without approval when maxRounds runs out", async () => {
  const worker = script("worker-model", ["try 1", "try 2", "Partial fix."])
  script("reviewer-model", [
    verdictReply(false, "Wrong file."),
    verdictReply(false, "Still missing tests."),
  ])
  const ctx = context()

  const result = await ctx.reviewLoop({ ...loopOptions, maxRounds: 2 })

  expect(result).toEqual({
    approved: false,
    message: "Still missing tests.",
    output: "Partial fix.",
  })
  expect(worker.prompts[2]).toContain("ended after 2 round(s) without approval")
  expect(loopStep(ctx).status).toBe("done")
})

test("validates the worker summary with the worker schema", async () => {
  const worker = script("worker-model", ["done", { files: ["a.ts"] }])
  script("reviewer-model", [verdictReply(true, "ok")])
  const schema = z.object({ files: z.array(z.string()) })
  const ctx = context()

  const result = await ctx.reviewLoop({
    ...loopOptions,
    worker: { ...loopOptions.worker, schema },
  })

  expect(result.output).toEqual({ files: ["a.ts"] })
  expect(worker.schemas).toEqual([undefined, schema])
})

test("a failed turn fails the step and closes both sessions", async () => {
  const worker = script("worker-model", ["try 1"])
  const reviewer = script("reviewer-model", [new Error("reviewer crashed")])
  const ctx = context()

  await expect(ctx.reviewLoop(loopOptions)).rejects.toThrow("reviewer crashed")

  const step = loopStep(ctx)
  expect(step.status).toBe("failed")
  expect(step.sessions[1]?.turns[0]?.status).toBe("failed")
  expect(worker.closed).toBe(1)
  expect(reviewer.closed).toBe(1)
})

test("rejects an invalid maxRounds and a missing variable before any agent starts", async () => {
  const worker = script("worker-model", [])
  script("reviewer-model", [])
  const ctx = context()

  await expect(ctx.reviewLoop({ ...loopOptions, maxRounds: 0 })).rejects.toThrow(/maxRounds/)
  expect(ctx.history.runs[0]?.steps).toEqual([])

  const missingVar = {
    ...loopOptions,
    reviewer: { ...loopOptions.reviewer, prompt: "{{MISSING}}" },
  }
  await expect(ctx.reviewLoop(missingVar)).rejects.toThrow(/MISSING/)
  expect(loopStep(ctx).status).toBe("failed")
  expect(worker.sessionsCreated).toBe(0)
})

test("without a reviewer prompt, the reviewer gets the worker's task and generic instructions", async () => {
  script("worker-model", ["first try", "Fixed BUG-1."])
  const reviewer = script("reviewer-model", [verdictReply(true, "ok")])
  const ctx = context()

  await ctx.reviewLoop({ ...loopOptions, reviewer: { agent: reviewerAgent, prompt: "  " } })

  expect(reviewer.prompts[0]).toContain("Fix BUG-1.")
  expect(reviewer.prompts[0]).toContain("first try")
  expect(reviewer.prompts[0]).toContain("completes the task")
})

test("parseReviewVerdict reads the last verdict line and strips it from the message", () => {
  const reply =
    "**SERFS_REVIEW_RESULT**: false\n\n## Issues\n\n- Missing `creme-brulee` case\n\nSERFS_REVIEW_RESULT: TRUE"
  expect(parseReviewVerdict(reply)).toEqual({
    approved: true,
    message: "## Issues\n\n- Missing `creme-brulee` case",
  })
  expect(parseReviewVerdict("**SERFS_REVIEW_RESULT: true**\nok")).toEqual({
    approved: true,
    message: "ok",
  })
})

test("a reviewer reply without a verdict line counts as not approved", async () => {
  const worker = script("worker-model", ["try 1", "try 2", "Summary."])
  script("reviewer-model", ["Looks fine to me.", "Still fine."])
  const ctx = context()

  const result = await ctx.reviewLoop({ ...loopOptions, maxRounds: 2 })

  expect(result).toEqual({ approved: false, message: "Still fine.", output: "Summary." })
  expect(worker.prompts[1]).toContain("Looks fine to me.")
  expect(parseReviewVerdict("the SERFS_REVIEW_RESULT: true line")).toEqual({
    approved: false,
    message: "the SERFS_REVIEW_RESULT: true line",
  })
})
