import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { createEventBus } from "../events/index.ts"
import type { Flow } from "../flows/index.ts"
import { createFlowRegistry } from "../flows/index.ts"
import {
  type AgentTurnState,
  createJobQueue,
  type RunState,
  type StepState,
  type TokenUsage,
} from "../jobs/index.ts"
import { agentLogPath, jobDir, saveState, setHomeDirForTest } from "../state/index.ts"
import { createSseStream } from "./dashboard-events.ts"
import { startDashboard } from "./dashboard-server.ts"

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "serfs-dash-"))
  setHomeDirForTest(dir)
})
afterEach(async () => {
  setHomeDirForTest()
  await rm(dir, { recursive: true, force: true })
})

const flow = (id: string): Flow => ({
  id,
  config: { workspaceDir: "/" },
  fetchJobs: async () => [],
  getJobId: () => "",
  isRunnable: async () => true,
  run: async () => {},
})

/** A finished run with one agent step whose single turn used `tokens`. */
function usageRun(runId: number, tokens: TokenUsage): RunState {
  const turn: AgentTurnState = { turn: 1, status: "done", startedAt: 1, tokens, toolCalls: 0 }
  const session = { role: "agent", provider: "p", model: "m", logPath: "/log", turns: [turn] }
  const step: StepState = { name: "analyze", kind: "agent", status: "done", sessions: [session] }
  return { runId, status: "done", startedAt: 1, steps: [step] }
}

test("GET / serves the SPA placeholder", async () => {
  const registry = createFlowRegistry()
  registry.register(flow("a"))
  const queue = createJobQueue({ globalLimit: 1 })
  const events = createEventBus()
  const dash = startDashboard({
    port: 0,
    host: "127.0.0.1",
    registry,
    queue,
    events,
  })

  try {
    const res = await fetch(`http://127.0.0.1:${dash.port}/`)
    expect(res.status).toBe(200)
    const body = await res.text()
    expect(body).toContain("Serfs Dashboard")
  } finally {
    await dash.stop()
  }
})

test("GET /api/flows returns registered flows", async () => {
  const registry = createFlowRegistry()
  registry.register(flow("a"))
  registry.register(flow("b"))
  const queue = createJobQueue({ globalLimit: 1 })
  const events = createEventBus()
  const dash = startDashboard({
    port: 0,
    host: "127.0.0.1",
    registry,
    queue,
    events,
  })

  try {
    const res = await fetch(`http://127.0.0.1:${dash.port}/api/flows`)
    const body = (await res.json()) as { id: string }[]
    expect(body.map((f) => f.id).sort()).toEqual(["a", "b"])
  } finally {
    await dash.stop()
  }
})

test("GET /api/flows/:id/jobs/:jobId returns the persisted job state", async () => {
  const registry = createFlowRegistry()
  registry.register(flow("a"))
  const queue = createJobQueue({ globalLimit: 1 })
  const events = createEventBus()

  await saveState(jobDir("a", "J1", dir), {
    jobId: "J1",
    flowId: "a",
    status: "done",
    startedAt: 1,
    runs: [
      {
        runId: 0,
        status: "done",
        startedAt: 1,
        steps: [
          {
            name: "analyze",
            kind: "agent",
            status: "done",
            sessions: [
              {
                role: "agent",
                provider: "copilot",
                model: "gpt-5",
                logPath: "/log",
                turns: [
                  {
                    turn: 1,
                    status: "done",
                    startedAt: 1,
                    tokens: { totalInput: 80, cachedInput: 20, totalOutput: 15 },
                    toolCalls: 2,
                    costUsd: 0.25,
                  },
                  {
                    turn: 2,
                    status: "done",
                    startedAt: 2,
                    tokens: { totalInput: 40, cachedInput: 20, totalOutput: 15 },
                    toolCalls: 1,
                  },
                ],
              },
            ],
          },
          { name: "publish", kind: "code", status: "done" },
        ],
      },
    ],
  })

  const dash = startDashboard({
    port: 0,
    host: "127.0.0.1",
    registry,
    queue,
    events,
  })

  try {
    const res = await fetch(`http://127.0.0.1:${dash.port}/api/flows/a/jobs/J1`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      jobId: string
      status: string
      totals: unknown
      runs: { steps: { sessions?: { turns: unknown[] }[] }[] }[]
    }
    expect(body.jobId).toBe("J1")
    expect(body.status).toBe("done")
    expect(body.totals).toEqual({
      tokens: { totalInput: 120, cachedInput: 40, totalOutput: 30 },
      toolCalls: 3,
      costUsd: 0.25,
    })
    const step = body.runs[0]?.steps[0]
    expect(step?.sessions?.[0]?.turns).toHaveLength(2)
  } finally {
    await dash.stop()
  }
})

test("POST /api/flows/:id/jobs/:jobId/stop returns 204 and aborts the job signal", async () => {
  const registry = createFlowRegistry()
  const queue = createJobQueue({ globalLimit: 1 })
  const events = createEventBus()

  queue.enqueue({ flowId: "a", jobId: "J1", payload: null }, { flowLimit: 1 })
  const running = queue.next()

  const dash = startDashboard({
    port: 0,
    host: "127.0.0.1",
    registry,
    queue,
    events,
  })

  try {
    const res = await fetch(`http://127.0.0.1:${dash.port}/api/flows/a/jobs/J1/stop`, {
      method: "POST",
    })
    expect(res.status).toBe(204)
    expect(running?.handle.signal.aborted).toBe(true)
  } finally {
    await dash.stop()
  }
})

test("GET /api/events returns a text/event-stream response", () => {
  const events = createEventBus()
  const res = createSseStream({ events })
  expect(res.status).toBe(200)
  expect(res.headers.get("content-type")).toContain("text/event-stream")
  expect(res.headers.get("x-accel-buffering")).toBe("no")
  res.body?.cancel()
})

test("GET /api/unknown-endpoint returns 404", async () => {
  const registry = createFlowRegistry()
  const queue = createJobQueue({ globalLimit: 1 })
  const events = createEventBus()
  const dash = startDashboard({
    port: 0,
    host: "127.0.0.1",
    registry,
    queue,
    events,
  })

  try {
    const res = await fetch(`http://127.0.0.1:${dash.port}/api/unknown-endpoint`)
    expect(res.status).toBe(404)
  } finally {
    await dash.stop()
  }
})

test("GET /api/flows/:id/jobs lists jobs filtered by status (default queued,running)", async () => {
  const registry = createFlowRegistry()
  registry.register(flow("a"))
  const queue = createJobQueue({ globalLimit: 1 })
  const events = createEventBus()

  await saveState(jobDir("a", "J1", dir), {
    jobId: "J1",
    flowId: "a",
    status: "running",
    startedAt: 1000,
    runs: [
      usageRun(0, { totalInput: 10, cachedInput: 4, totalOutput: 3 }),
      usageRun(1, { totalInput: 8, cachedInput: 2, totalOutput: 1 }),
    ],
  })
  await saveState(jobDir("a", "J2", dir), {
    jobId: "J2",
    flowId: "a",
    status: "done",
    startedAt: 2000,
    endedAt: 3000,
    runs: [],
  })

  const dash = startDashboard({
    port: 0,
    host: "127.0.0.1",
    registry,
    queue,
    events,
  })

  try {
    const res = await fetch(`http://127.0.0.1:${dash.port}/api/flows/a/jobs`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      jobId: string
      status: string
      totals: { tokens: { totalInput: number; cachedInput: number; totalOutput: number } }
    }[]
    expect(body.length).toBe(1)
    const [job] = body
    expect(job?.jobId).toBe("J1")
    expect(job?.status).toBe("running")
    expect(job?.totals.tokens).toEqual({ totalInput: 18, cachedInput: 6, totalOutput: 4 })
  } finally {
    await dash.stop()
  }
})

test("GET /api/flows/:id/jobs respects ?status and ?limit/?offset", async () => {
  const registry = createFlowRegistry()
  registry.register(flow("a"))
  const queue = createJobQueue({ globalLimit: 1 })
  const events = createEventBus()

  for (const [id, startedAt] of [
    ["J1", 1000],
    ["J2", 2000],
    ["J3", 3000],
  ] as [string, number][]) {
    await saveState(jobDir("a", id, dir), {
      jobId: id,
      flowId: "a",
      status: "done",
      startedAt,
      endedAt: startedAt + 500,
      runs: [],
    })
  }

  const dash = startDashboard({
    port: 0,
    host: "127.0.0.1",
    registry,
    queue,
    events,
  })

  try {
    const res1 = await fetch(
      `http://127.0.0.1:${dash.port}/api/flows/a/jobs?status=done&limit=2&offset=0`,
    )
    const page1 = (await res1.json()) as { jobId: string }[]
    expect(page1.map((j) => j.jobId)).toEqual(["J3", "J2"])

    const res2 = await fetch(
      `http://127.0.0.1:${dash.port}/api/flows/a/jobs?status=done&limit=2&offset=2`,
    )
    const page2 = (await res2.json()) as { jobId: string }[]
    expect(page2.map((j) => j.jobId)).toEqual(["J1"])
  } finally {
    await dash.stop()
  }
})

test("GET /api/flows/:id/jobs returns [] for an unknown flow", async () => {
  const registry = createFlowRegistry()
  const queue = createJobQueue({ globalLimit: 1 })
  const events = createEventBus()

  const dash = startDashboard({
    port: 0,
    host: "127.0.0.1",
    registry,
    queue,
    events,
  })

  try {
    const res = await fetch(`http://127.0.0.1:${dash.port}/api/flows/no-such-flow/jobs`)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toEqual([])
  } finally {
    await dash.stop()
  }
})

test.each([
  ["analyze", "agent"],
  ["review/changes", "review lead"],
])("GET session log for step %s and role %s returns NDJSON", async (stepId, role) => {
  const registry = createFlowRegistry()
  registry.register(flow("a"))
  const queue = createJobQueue({ globalLimit: 1 })
  const events = createEventBus()

  const logContent = '{"type":"turn.input","turn":1}\n'
  const logPath = agentLogPath({ flowId: "a", jobId: "J1", runId: 0, stepId, role, homeDir: dir })

  await saveState(jobDir("a", "J1", dir), {
    jobId: "J1",
    flowId: "a",
    status: "done",
    startedAt: 1000,
    runs: [
      {
        runId: 0,
        status: "done",
        startedAt: 1000,
        steps: [
          {
            name: stepId,
            kind: "agent",
            status: "done",
            sessions: [
              {
                role,
                provider: "anthropic",
                model: "claude-opus-4-5",
                logPath,
                turns: [],
              },
            ],
          },
        ],
      },
    ],
  })

  await mkdir(dirname(logPath), { recursive: true })
  await writeFile(logPath, logContent)

  const dash = startDashboard({
    port: 0,
    host: "127.0.0.1",
    registry,
    queue,
    events,
  })

  try {
    const base = `http://127.0.0.1:${dash.port}/api/flows/a/jobs/J1/runs/0/steps/${encodeURIComponent(stepId)}`
    const res = await fetch(`${base}/sessions/${encodeURIComponent(role)}/log`)
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toContain("application/x-ndjson")
    const body = await res.text()
    expect(body).toBe(logContent)

    const unknownRole = await fetch(`${base}/sessions/reviewer/log`)
    expect(unknownRole.status).toBe(404)
    const malformedRole = await fetch(`${base}/sessions/%/log`)
    expect(malformedRole.status).toBe(404)
  } finally {
    await dash.stop()
  }
})

test("GET …/steps/:step/sessions/:role/log returns 404 for a code step", async () => {
  const registry = createFlowRegistry()
  registry.register(flow("a"))
  const queue = createJobQueue({ globalLimit: 1 })
  const events = createEventBus()

  await saveState(jobDir("a", "J1", dir), {
    jobId: "J1",
    flowId: "a",
    status: "done",
    startedAt: 1000,
    runs: [
      {
        runId: 0,
        status: "done",
        startedAt: 1000,
        steps: [{ name: "analyze", kind: "code", status: "done" }],
      },
    ],
  })

  const dash = startDashboard({
    port: 0,
    host: "127.0.0.1",
    registry,
    queue,
    events,
  })

  try {
    const res = await fetch(
      `http://127.0.0.1:${dash.port}/api/flows/a/jobs/J1/runs/0/steps/analyze/sessions/agent/log`,
    )
    expect(res.status).toBe(404)
  } finally {
    await dash.stop()
  }
})

test("GET /api/events sends stream.ready as first frame", async () => {
  const events = createEventBus()
  const res = createSseStream({ events })

  if (res.body === null) throw new Error("Expected an event stream")
  const reader = res.body.getReader()
  const decoder = new TextDecoder()

  const { value } = await reader.read()
  const text = decoder.decode(value)
  expect(text).toBe('data: {"type":"stream.ready"}\n\n')

  await reader.cancel()
})

test("GET /api/events suppresses agent.event frames where inner type is raw", async () => {
  const bus = createEventBus()
  const res = createSseStream({ events: bus })

  if (res.body === null) throw new Error("Expected an event stream")
  const reader = res.body.getReader()
  const decoder = new TextDecoder()

  // Consume the initial stream.ready frame
  await reader.read()

  // Emit a raw event — should be suppressed
  bus.emit({
    type: "agent.event",
    flowId: "a",
    jobId: "J1",
    runId: 0,
    step: "s",
    role: "agent",
    turn: 1,
    provider: "anthropic",
    model: "claude-opus-4-5",
    event: { type: "raw", timestamp: Date.now(), provider: "claude", data: {} },
  })

  // Emit a non-raw event — should appear
  bus.emit({
    type: "job.queued",
    flowId: "a",
    jobId: "J1",
    at: 1000,
  })

  // Give the stream a tick to flush
  await new Promise((r) => setTimeout(r, 10))

  // Read one chunk — should be job.queued, not the raw event
  const chunks: string[] = []
  const { value, done } = await reader.read()
  if (!done && value) chunks.push(decoder.decode(value))

  reader.cancel()

  expect(chunks.length).toBe(1)
  expect(chunks[0]).toContain('"type":"job.queued"')
})
