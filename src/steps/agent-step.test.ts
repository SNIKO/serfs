import { afterEach, beforeEach, expect, mock, test } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import type { AgentConfig, AgentEvent, RunHandle } from "../agents/index.ts"
import { createEventBus } from "../events/index.ts"
import { buildJobContext } from "../jobs/index.ts"
import type { JobState } from "../jobs/job.types.ts"
import { setHomeDirForTest } from "../state/index.ts"
import { createAsyncQueue } from "../utils/asyncQueue.ts"
import { runAgentStep } from "./agent-step.ts"

let activeFactory: (cfg: AgentConfig) => unknown = () => {
  throw new Error("No factory set")
}

mock.module("../agents/index.ts", () => ({
  createAgent: (cfg: AgentConfig) => activeFactory(cfg),
}))

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "serfs-agentstep-"))
  setHomeDirForTest(dir)
})
afterEach(async () => {
  setHomeDirForTest()
  await rm(dir, { recursive: true, force: true })
})

function jobState(): JobState {
  return {
    jobId: "j",
    flowId: "f",
    status: "running",
    startedAt: 0,
    runs: [{ runId: 0, status: "running", startedAt: 0, steps: [] }],
  }
}

interface FakeAgentArgs {
  events: AgentEvent[]
  output: unknown
  provider?: string
  model?: string
}

function makeFakeAgentFactory(args: FakeAgentArgs) {
  return mock((cfg: AgentConfig) => {
    return {
      provider: cfg.provider,
      model: cfg.model,
      run() {
        const queue = createAsyncQueue<AgentEvent>()
        for (const e of args.events) queue.push(e)
        queue.close()
        const promise = Promise.resolve(args.output)
        const handle = promise as RunHandle<unknown>
        handle[Symbol.asyncIterator] = () => queue[Symbol.asyncIterator]()
        handle.output = promise
        return handle
      },
      close: () => Promise.resolve(),
    }
  })
}

test("uses agent config, writes NDJSON, emits agent.event, returns string output", async () => {
  const bus = createEventBus()
  const seenAgentEvents: string[] = []
  bus.on("agent.event", (e) => seenAgentEvents.push(e.type))

  const events: AgentEvent[] = [
    { type: "message.delta", timestamp: 1, data: { messageId: "m", delta: "hi" } },
    {
      type: "stats.updated",
      timestamp: 2,
      data: {
        tokens: { totalInput: 7, cachedInput: 2, totalOutput: 3 },
        toolCalls: 1,
        costUsd: 0.02,
      },
    },
  ]
  const factory = makeFakeAgentFactory({ events, output: "Done." })
  activeFactory = factory
  const state = jobState()

  const result = await runAgentStep({
    name: "investigate",
    template: "Investigate {{INCIDENT_ID}}.",
    vars: { INCIDENT_ID: "INC-1" },
    options: { agent: { provider: "copilot", model: "gpt-5.2" } },
    scope: {
      state,
      flowId: "f",
      jobId: "j",
      runId: 0,
      workspaceDir: dir,
      events: bus,
      signal: new AbortController().signal,
    },
  })

  expect(result).toBe("Done.")
  expect(factory).toHaveBeenCalledWith(
    expect.objectContaining({ provider: "copilot", model: "gpt-5.2" }),
  )

  const step = state.runs[0]?.steps[0]
  if (step?.kind !== "agent") throw new Error("expected an agent step")
  expect(step.status).toBe("done")
  expect(step.sessions).toHaveLength(1)
  const [session] = step.sessions
  if (!session) throw new Error("expected an agent session")
  expect(session.role).toBe("agent")
  expect(session.turns).toEqual([
    expect.objectContaining({
      turn: 1,
      status: "done",
      tokens: { totalInput: 7, cachedInput: 2, totalOutput: 3 },
      toolCalls: 1,
      costUsd: 0.02,
    }),
  ])
  expect(seenAgentEvents).toEqual(["agent.event", "agent.event"])

  const log = await readFile(session.logPath, "utf8")
  const entries = log
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
  expect(entries.map((entry) => entry.type)).toEqual([
    "turn.input",
    "turn.event",
    "turn.event",
    "turn.output",
  ])
  expect(entries[0].messages).toEqual([{ role: "user", content: "Investigate INC-1." }])
  expect(entries[3]).toEqual(expect.objectContaining({ turn: 1, output: "Done." }))
})

test("uses call-site agent config", async () => {
  const factory = makeFakeAgentFactory({ events: [], output: "ok" })
  activeFactory = factory
  const state = jobState()

  await runAgentStep({
    name: "step",
    template: "hi",
    vars: {},
    options: {
      agent: {
        provider: "codex",
        model: "gpt-5-codex",
        cwd: dir,
        codexOptions: { sandboxMode: "workspace-write" },
      },
    },
    scope: {
      state,
      flowId: "f",
      jobId: "j",
      runId: 0,
      workspaceDir: dir,
      events: createEventBus(),
      signal: new AbortController().signal,
    },
  })

  expect(factory).toHaveBeenCalledWith(
    expect.objectContaining({
      provider: "codex",
      model: "gpt-5-codex",
      cwd: dir,
      codexOptions: { sandboxMode: "workspace-write" },
    }),
  )
})

test("missing variable fails the step", async () => {
  const factory = makeFakeAgentFactory({ events: [], output: "" })
  activeFactory = factory
  const state = jobState()

  await expect(
    runAgentStep({
      name: "x",
      template: "{{MISSING}}",
      vars: {},
      options: { agent: { provider: "copilot", model: "m" } },
      scope: {
        state,
        flowId: "f",
        jobId: "j",
        runId: 0,
        workspaceDir: dir,
        events: createEventBus(),
        signal: new AbortController().signal,
      },
    }),
  ).rejects.toThrow(/MISSING/)

  expect(state.runs[0]?.steps[0]?.status).toBe("failed")
  expect(factory).not.toHaveBeenCalled()
})

test("schema validates output and returns typed result", async () => {
  const factory = makeFakeAgentFactory({
    events: [],
    output: { approved: true },
  })
  activeFactory = factory
  const state = jobState()

  const result = await runAgentStep<{ approved: boolean }>({
    name: "review",
    template: "review",
    vars: {},
    options: {
      agent: { provider: "copilot", model: "m" },
      schema: z.object({ approved: z.boolean() }),
    },
    scope: {
      state,
      flowId: "f",
      jobId: "j",
      runId: 0,
      workspaceDir: dir,
      events: createEventBus(),
      signal: new AbortController().signal,
    },
  })

  expect(result).toEqual({ approved: true })
})

test("returns parsed bigint output and logs it as a decimal string", async () => {
  const schema = z
    .object({ id: z.string() })
    .overwrite((output) => Object.assign(output, { exactId: BigInt(output.id) }))
  const parsed = schema.parse({ id: "9007199254740993" })
  activeFactory = makeFakeAgentFactory({ events: [], output: parsed })
  const ctx = buildJobContext({
    state: jobState(),
    flowId: "f",
    jobId: "j",
    runId: 0,
    workspaceDir: dir,
    events: createEventBus(),
    signal: new AbortController().signal,
  })

  const result = await ctx.agent("read id", {
    stepId: "read-id",
    agent: { provider: "codex", model: "m" },
    schema,
  })

  expect(result).toBe(parsed)
  const step = ctx.history.runs[0]?.steps[0]
  if (step?.kind !== "agent" || !step.sessions[0]) throw new Error("expected an agent session")
  const session = step.sessions[0]
  expect(step.status).toBe("done")
  expect(session.turns[0]?.status).toBe("done")
  const log = await readFile(session.logPath, "utf8")
  expect(log).toContain('"output":{"id":"9007199254740993","exactId":"9007199254740993"}')
})

test("rejects agent step IDs already in use in the same run", async () => {
  const factory = makeFakeAgentFactory({ events: [], output: "ok" })
  activeFactory = factory
  const ctx = buildJobContext({
    state: jobState(),
    flowId: "f",
    jobId: "j",
    runId: 0,
    workspaceDir: dir,
    events: createEventBus(),
    signal: new AbortController().signal,
  })
  const options = { stepId: "review", agent: { provider: "codex", model: "m" } } as const
  await ctx.step("prepare", async () => {})
  await expect(ctx.agent("review", { ...options, stepId: "prepare" })).rejects.toThrow(
    /already exists/,
  )
  await expect(ctx.agent("review", { ...options, stepId: "" })).rejects.toThrow(/stepId/)
  await expect(ctx.agent("review", options)).resolves.toBe("ok")
  await expect(ctx.agent("again", options)).rejects.toThrow(/already exists/)
  await expect(ctx.step("review", async () => {})).rejects.toThrow(/already exists/)
  expect(factory).toHaveBeenCalledTimes(1)
  expect(ctx.history.runs[0]?.steps.map((step) => step.name)).toEqual(["prepare", "review"])
})

test("provides built-in vars (WORKSPACE_DIR, FLOW_ID, JOB_ID, RUN_ID, TODAY)", async () => {
  let renderedBody = ""
  const factory = mock(() => ({
    provider: "p",
    model: "m",
    run(opts: { messages: { content: string }[] }) {
      const [message] = opts.messages
      if (!message) throw new Error("expected a rendered prompt")
      renderedBody = message.content
      const queue = createAsyncQueue<AgentEvent>()
      queue.close()
      const promise = Promise.resolve("ok")
      const h = promise as RunHandle<string>
      h[Symbol.asyncIterator] = () => queue[Symbol.asyncIterator]()
      h.output = promise
      return h
    },
    close: () => Promise.resolve(),
  }))
  activeFactory = factory

  await runAgentStep({
    name: "x",
    template: "{{WORKSPACE_DIR}}|{{FLOW_ID}}|{{JOB_ID}}|{{RUN_ID}}|{{TODAY}}",
    vars: {},
    options: { agent: { provider: "copilot", model: "m" } },
    scope: {
      state: jobState(),
      flowId: "F",
      jobId: "J",
      runId: 0,
      workspaceDir: "/ws",
      events: createEventBus(),
      signal: new AbortController().signal,
    },
  })

  expect(renderedBody).toContain("/ws")
  expect(renderedBody).toContain("F")
  expect(renderedBody).toContain("J")
  expect(renderedBody).toContain("0")
})

test("pre-aborted signal fails the step without calling the agent", async () => {
  const factory = makeFakeAgentFactory({ events: [], output: "ok" })
  activeFactory = factory
  const state = jobState()
  const ctrl = new AbortController()
  ctrl.abort()

  await expect(
    runAgentStep({
      name: "x",
      template: "hi",
      vars: {},
      options: { agent: { provider: "copilot", model: "m" } },
      scope: {
        state,
        flowId: "f",
        jobId: "j",
        runId: 0,
        workspaceDir: dir,
        events: createEventBus(),
        signal: ctrl.signal,
      },
    }),
  ).rejects.toThrow(/abort/i)

  expect(factory).not.toHaveBeenCalled()
  expect(state.runs[0]?.steps[0]?.status).toBe("failed")
})

test("agent output rejection ends step failed and rethrows the error", async () => {
  const factory = mock(() => ({
    provider: "p",
    model: "m",
    run() {
      const queue = createAsyncQueue<AgentEvent>()
      queue.close()
      const rejected = Promise.reject<string>(new Error("agent exploded"))
      rejected.catch(() => {}) // suppress unhandled rejection
      const placeholder = Promise.resolve("") as RunHandle<string>
      placeholder[Symbol.asyncIterator] = () => queue[Symbol.asyncIterator]()
      placeholder.output = rejected
      return placeholder
    },
    close: () => Promise.resolve(),
  }))
  activeFactory = factory
  const state = jobState()

  await expect(
    runAgentStep({
      name: "x",
      template: "hi",
      vars: {},
      options: { agent: { provider: "copilot", model: "m" } },
      scope: {
        state,
        flowId: "f",
        jobId: "j",
        runId: 0,
        workspaceDir: dir,
        events: createEventBus(),
        signal: new AbortController().signal,
      },
    }),
  ).rejects.toThrow("agent exploded")

  const step = state.runs[0]?.steps[0]
  if (step?.kind !== "agent") throw new Error("expected an agent step")
  expect(step.status).toBe("failed")
  expect(step.error).toBe("agent exploded")
  expect(step.sessions[0]?.turns[0]).toEqual(
    expect.objectContaining({ status: "failed", error: "agent exploded" }),
  )
})
