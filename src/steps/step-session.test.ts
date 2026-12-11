import { afterEach, beforeEach, expect, mock, test } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentConfig, AgentEvent, RunHandle, RunOptions } from "../agents/index.ts"
import { createEventBus, type SerfsEvent } from "../events/index.ts"
import type { JobState } from "../jobs/job.types.ts"
import { setHomeDirForTest } from "../state/index.ts"
import { createAsyncQueue } from "../utils/asyncQueue.ts"
import { appendAgentStep } from "./step-record.ts"
import type { StepScope } from "./step-run.ts"
import { closeStepSession, openStepSession, sendStepTurn } from "./step-session.ts"

let activeFactory: (cfg: AgentConfig) => unknown = () => {
  throw new Error("No factory set")
}

mock.module("../agents/index.ts", () => ({
  createAgent: (cfg: AgentConfig) => activeFactory(cfg),
}))

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "serfs-stepsession-"))
  setHomeDirForTest(dir)
})
afterEach(async () => {
  setHomeDirForTest()
  await rm(dir, { recursive: true, force: true })
})

function makeScope(events = createEventBus()): StepScope {
  const state: JobState = {
    jobId: "j",
    flowId: "f",
    status: "running",
    startedAt: 0,
    runs: [{ runId: 0, status: "running", startedAt: 0, steps: [] }],
  }
  return {
    state,
    events,
    flowId: "f",
    jobId: "j",
    runId: 0,
    workspaceDir: dir,
    signal: new AbortController().signal,
  }
}

function makeHandle<T>(output: T, events: AgentEvent[]): RunHandle<T> {
  const queue = createAsyncQueue<AgentEvent>()
  for (const event of events) queue.push(event)
  queue.close()
  const promise = Promise.resolve(output)
  return Object.assign(promise, {
    output: promise,
    [Symbol.asyncIterator]: () => queue[Symbol.asyncIterator](),
  })
}

/** Replies "reply to <message>" and reports 10 input tokens per turn. */
function makeSessionAgentFactory() {
  const sentMessages: string[] = []
  const createSession = mock(() => ({
    send(options: RunOptions<unknown>) {
      const content = options.messages[0]?.content ?? ""
      sentMessages.push(content)
      const stats: AgentEvent = {
        type: "stats.updated",
        timestamp: 1,
        data: { tokens: { totalInput: 10, totalOutput: 1 }, toolCalls: 1 },
      }
      return makeHandle(`reply to ${content}`, [stats])
    },
    close: () => Promise.resolve(),
  }))
  const factory = mock((cfg: AgentConfig) => ({
    provider: cfg.provider,
    model: cfg.model,
    createSession,
    close: () => Promise.resolve(),
  }))
  return { factory, createSession, sentMessages }
}

async function readLogEntries(path: string): Promise<{ type: string; turn: number }[]> {
  const log = await readFile(path, "utf8")
  return log
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
}

test("records two roles in one step, each with its own turns, log and events", async () => {
  const { factory, createSession, sentMessages } = makeSessionAgentFactory()
  activeFactory = factory
  const bus = createEventBus()
  const envelopes: SerfsEvent[] = []
  bus.on("agent.event", (event) => envelopes.push(event))
  const scope = makeScope(bus)
  const step = appendAgentStep(scope.state, "gaps")
  const agent = { provider: "copilot", model: "gpt-5.2" } as const

  const worker = await openStepSession({ scope, step, role: "worker", agent, mode: "session" })
  const reviewer = await openStepSession({ scope, step, role: "reviewer", agent, mode: "session" })
  const draft = await sendStepTurn(worker, { prompt: "work" })
  const review = await sendStepTurn(reviewer, { prompt: draft })
  const revision = await sendStepTurn(worker, { prompt: review })
  await Promise.all([closeStepSession(worker), closeStepSession(reviewer)])

  expect(createSession).toHaveBeenCalledTimes(2)
  expect(sentMessages).toEqual(["work", "reply to work", "reply to reply to work"])
  expect(revision).toBe("reply to reply to reply to work")

  const [workerState, reviewerState] = step.sessions
  if (!workerState || !reviewerState) throw new Error("Expected work and review sessions")
  const workerTurns = workerState.turns.map((turn) => [
    turn.turn,
    turn.status,
    turn.tokens.totalInput,
  ])
  expect(workerTurns).toEqual([
    [1, "done", 10],
    [2, "done", 10],
  ])
  expect(reviewerState.turns).toHaveLength(1)
  expect(reviewerState.turns[0]?.tokens.totalInput).toBe(10)

  const routing = envelopes.map((event) => event.type === "agent.event" && [event.role, event.turn])
  expect(routing).toEqual([
    ["worker", 1],
    ["reviewer", 1],
    ["worker", 2],
  ])

  const workerEntries = await readLogEntries(workerState.logPath)
  expect(workerEntries.map((entry) => `${entry.type}:${entry.turn}`)).toEqual([
    "turn.input:1",
    "turn.event:1",
    "turn.output:1",
    "turn.input:2",
    "turn.event:2",
    "turn.output:2",
  ])
  expect(reviewerState.logPath).not.toBe(workerState.logPath)
})

test("rejects a second session with a role the step already has", async () => {
  activeFactory = makeSessionAgentFactory().factory
  const scope = makeScope()
  const step = appendAgentStep(scope.state, "gaps")
  const agent = { provider: "copilot", model: "m" } as const

  const worker = await openStepSession({ scope, step, role: "worker", agent, mode: "session" })
  await expect(
    openStepSession({ scope, step, role: "worker", agent, mode: "session" }),
  ).rejects.toThrow(/already has a "worker"/)
  await closeStepSession(worker)
})
