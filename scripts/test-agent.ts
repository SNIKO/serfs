#!/usr/bin/env bun

import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { appendFile, mkdtemp, readdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { z } from "zod"

import type {
  Agent,
  AgentConfig,
  AgentEvent,
  AgentSession,
  AgentStats,
  McpServerConfig,
  RunHandle,
  RunOptions,
} from "../src/agents/index.ts"
import { createAgent } from "../src/agents/index.ts"
import { createEventBus } from "../src/events/index.ts"
import { buildJobContext, type JobState, summarizeJobUsage } from "../src/jobs/index.ts"
import { setHomeDirForTest } from "../src/state/index.ts"

type TestProvider = "codex" | "copilot" | "claude"

const LOG_PATH = process.env.SERFS_AGENT_TEST_LOG ?? "agent-events.jsonl"
const RECALL_SCHEMA = z.object({ codeWord: z.string() })
const PROVIDER_EVENT = z.object({ type: z.string() }).passthrough()
const CLAUDE_RESULT = z.object({
  type: z.literal("result"),
  total_cost_usd: z.number(),
  modelUsage: z.record(z.string(), z.object({ outputTokens: z.number() })),
})
const CODEX_USAGE = z.object({
  type: z.literal("turn.completed"),
  usage: z.object({ output_tokens: z.number() }),
})
const COPILOT_USAGE = z.object({
  type: z.literal("assistant.usage"),
  data: z.object({ outputTokens: z.number().optional() }),
})

const QUOTE_SCHEMA = z.object({
  ticker: z.string(),
  price: z.number(),
  currency: z.string(),
  usedMcpTool: z.boolean(),
  note: z.string().nullable(),
})

const MCP_SERVERS: Record<string, McpServerConfig> = {
  yfinance: {
    enabled: true,
    command: "uvx",
    tools: [],
    args: ["--from", "git+https://github.com/Alex2Yang97/yahoo-finance-mcp", "yahoo-finance-mcp"],
  },
}

const AGENT_FACTORIES: Record<TestProvider, () => Agent> = {
  codex: createCodexAgent,
  copilot: createCopilotAgent,
  claude: createClaudeAgent,
}

// Small models keep the review loop cheap. The loop runs several turns per agent.
const REVIEW_LOOP_AGENTS: Record<TestProvider, AgentConfig> = {
  codex: {
    provider: "codex",
    model: "gpt-5.6-luna",
    codexOptions: {
      sandboxMode: "workspace-write",
      modelReasoningEffort: "low",
      skipGitRepoCheck: true,
    },
  },
  copilot: { provider: "copilot", model: "gpt-5.6-luna", effort: "low" },
  claude: { provider: "claude", model: "claude-haiku-5-5", effort: "low" },
}

const REVIEW_LOOP_SUMMARY_SCHEMA = z.object({
  files: z.array(z.string()).describe("Paths of the files you created or changed"),
  summary: z.string(),
})

const REVIEW_LOOP_TASK = `In the current directory, create {{FILE}} exporting \`slugify(text: string): string\`.
It lowercases the text and joins words with single hyphens.`

const REVIEW_LOOP_CRITERIA = `You are a strict TypeScript reviewer. Read the files in the current directory; do not edit them.
Approve only when {{FILE}}:
- strips diacritics, so "Crème Brûlée" becomes "creme-brulee"
- collapses runs of spaces, underscores and punctuation into one hyphen
- has no leading or trailing hyphens
- has a bun:test file next to it that covers each rule above`

async function main(): Promise<void> {
  const provider = parseProvider(process.argv[2])
  await prepareJsonlLog(LOG_PATH)
  const reviewLoopFlag = process.argv.find((arg) => arg.startsWith("--review-loop"))
  if (reviewLoopFlag !== undefined) {
    const reviewer = parseProvider(reviewLoopFlag.split("=")[1] ?? provider)
    await runReviewLoopTest({ worker: provider, reviewer })
    return
  }
  const agent = AGENT_FACTORIES[provider]()

  try {
    if (!process.argv.includes("--session-only")) {
      await runProbe(agent)
      await runOutputSchemaTest(agent)
    }
    await runSessionTest(agent)
  } finally {
    await agent.close()
  }
}

function parseProvider(value: string | undefined): TestProvider {
  if (value === undefined || value === "codex" || value === "copilot" || value === "claude") {
    return value ?? "codex"
  }
  throw new Error(`Unknown provider "${value}". Use "codex", "copilot" or "claude".`)
}

function createCodexAgent(): Agent {
  return createAgent({
    provider: "codex",
    model: "gpt-5.6-luna",
    mcpServers: MCP_SERVERS,
    codexOptions: {
      sandboxMode: "workspace-write",
      networkAccessEnabled: true,
      modelReasoningEffort: "low",
    },
  })
}

function createCopilotAgent(): Agent {
  return createAgent({
    provider: "copilot",
    model: "gpt-5.6-luna",
    effort: "low",
    mcpServers: MCP_SERVERS,
  })
}

function createClaudeAgent(): Agent {
  return createAgent({
    provider: "claude",
    model: "claude-sonnet-5-5",
    effort: "low",
    mcpServers: MCP_SERVERS,
  })
}

async function runProbe(agent: Agent): Promise<void> {
  printSection(`PROBE (${agent.provider} / ${agent.model})`)
  const handle = agent.run({
    messages: [{ role: "user", content: "What MCP tools and skills do you have?" }],
  })

  const output = await consumeRun(handle)
  printSection("PROBE OUTPUT")
  console.log(output)
}

async function runOutputSchemaTest(agent: Agent): Promise<void> {
  printSection(`OUTPUT SCHEMA (${agent.provider} / ${agent.model})`)
  const handle = agent.run({
    messages: [
      {
        role: "user",
        content:
          "Use the yfinance MCP server to get the latest stock price of MSFT. Set usedMcpTool to true only if you called an MCP tool.",
      },
    ],
    outputSchema: QUOTE_SCHEMA,
  })

  const output = await consumeRun(handle)
  printSection("OUTPUT SCHEMA RESULT")
  console.log(JSON.stringify(output, null, 2))
  console.log(`typeof price: ${typeof output.price}, usedMcpTool: ${output.usedMcpTool}`)
}

async function runSessionTest(agent: Agent): Promise<void> {
  printSection(`MULTI-TURN SESSION (${agent.provider} / ${agent.model})`)
  const session = agent.createSession()
  const codeWord = randomUUID()
  const rememberEvents: AgentEvent[] = []
  const recallEvents: AgentEvent[] = []
  const recoveryEvents: AgentEvent[] = []

  try {
    const remember = sessionPrompt(
      `Remember the code word ${codeWord}. Reply OK. Do not use any tools.`,
    )
    const rememberTurn = session.send(remember)
    assert.deepEqual(session.stats, { tokens: {} })
    await assertBusySessionRejectsSend(session)
    await consumeRun(rememberTurn, (event) => rememberEvents.push(event))
    assertSessionStats(session.stats, [finalStats(rememberEvents)])
    const recallOptions = {
      ...sessionPrompt("What code word did I ask you to remember? Do not use any tools."),
      outputSchema: RECALL_SCHEMA,
    }
    const recalled = await consumeRun(session.send(recallOptions), (event) =>
      recallEvents.push(event),
    )
    assert.equal(recalled.codeWord, codeWord)
    assertTurnUsage({ provider: agent.provider, rememberEvents, recallEvents })
    assertSessionStats(session.stats, [finalStats(rememberEvents), finalStats(recallEvents)])

    const abortedEvents = await abortSessionTurn(session, agent.provider)
    const afterAbort = await consumeRun(
      session.send({ ...recallOptions, abortSignal: AbortSignal.timeout(90_000) }),
      (event) => recoveryEvents.push(event),
    )
    assert.equal(afterAbort.codeWord, codeWord)
    const turns = [rememberEvents, recallEvents, abortedEvents, recoveryEvents]
    assertSessionStats(session.stats, turns.map(finalStats))
    console.log("Session retained context across structured output and an aborted turn.")
    console.log(`[session.stats] ${JSON.stringify(session.stats)}`)
  } finally {
    await session.close()
  }
}

async function runReviewLoopTest(options: {
  worker: TestProvider
  reviewer: TestProvider
}): Promise<void> {
  const workerAgent = REVIEW_LOOP_AGENTS[options.worker]
  const reviewerAgent = REVIEW_LOOP_AGENTS[options.reviewer]
  printSection(`REVIEW LOOP (worker ${workerAgent.model}, reviewer ${reviewerAgent.model})`)
  const homeDir = await mkdtemp(join(tmpdir(), "serfs-review-home-"))
  const workspaceDir = await mkdtemp(join(tmpdir(), "serfs-review-workspace-"))
  setHomeDirForTest(homeDir)
  console.log(`workspace: ${workspaceDir}\nstate: ${homeDir}`)

  const events = createEventBus()
  let currentTurn = ""
  events.on("agent.event", (envelope) => {
    if (envelope.type !== "agent.event") return
    const turnLabel = `${envelope.role} turn ${envelope.turn}`
    if (turnLabel !== currentTurn) {
      currentTurn = turnLabel
      printSection(turnLabel.toUpperCase())
    }
    void logJsonlEvent(LOG_PATH, envelope.event)
    if (envelope.event.type !== "raw") printEvent(envelope.event)
  })
  const ctx = buildJobContext({
    flowId: "review-loop-test",
    jobId: "slugify",
    runId: 0,
    workspaceDir,
    state: {
      jobId: "slugify",
      flowId: "review-loop-test",
      status: "running",
      startedAt: Date.now(),
      runs: [{ runId: 0, status: "running", startedAt: Date.now(), steps: [] }],
    },
    signal: AbortSignal.timeout(15 * 60_000),
    events,
  })

  const result = await ctx.reviewLoop({
    stepId: "slugify",
    maxRounds: 3,
    worker: {
      agent: workerAgent,
      prompt: REVIEW_LOOP_TASK,
      vars: { FILE: "slugify.ts" },
      schema: REVIEW_LOOP_SUMMARY_SCHEMA,
    },
    reviewer: { agent: reviewerAgent, prompt: REVIEW_LOOP_CRITERIA, vars: { FILE: "slugify.ts" } },
  })

  printSection("REVIEW LOOP RESULT")
  console.log(JSON.stringify(result, null, 2))
  assertReviewLoopState(ctx.history)
  console.log(`workspace files: ${(await readdir(workspaceDir)).join(", ")}`)
}

function assertReviewLoopState(state: JobState): void {
  const step = state.runs[0]?.steps[0]
  assert.ok(step?.kind === "agent", "The review loop did not record an agent step")
  assert.equal(step.status, "done")
  const [worker, reviewer] = step.sessions
  assert.ok(worker && reviewer, "The review loop did not record two sessions")
  assert.equal(worker.role, "worker")
  assert.equal(reviewer.role, "reviewer")
  const rounds = reviewer.turns.length
  assert.equal(
    worker.turns.length,
    rounds + 1,
    "The worker should have one turn per round plus a summary",
  )
  const expectedWorkerFrom: (string | undefined)[] = [undefined]
  for (let round = 2; round <= rounds; round++) expectedWorkerFrom.push("reviewer")
  expectedWorkerFrom.push(undefined)
  assert.deepEqual(
    worker.turns.map((turn) => turn.from),
    expectedWorkerFrom,
  )
  assert.ok(reviewer.turns.every((turn) => turn.from === "worker"))
  for (const session of step.sessions) {
    printSection(`${session.role.toUpperCase()} SESSION (${session.provider} / ${session.model})`)
    for (const turn of session.turns) {
      const from = turn.from ?? "-"
      const seconds = ((turn.endedAt ?? turn.startedAt) - turn.startedAt) / 1000
      console.log(
        `turn ${turn.turn} from=${from} status=${turn.status} ${seconds}s tokens=${JSON.stringify(turn.tokens)} tools=${turn.toolCalls}`,
      )
    }
    console.log(`log: ${session.logPath}`)
  }
  console.log(`\nJob usage: ${JSON.stringify(summarizeJobUsage(state))}`)
}

async function assertBusySessionRejectsSend(session: AgentSession): Promise<void> {
  const overlappingTurn = session.send(sessionPrompt("Reply with BUSY. Do not use any tools."))
  const events = await Array.fromAsync(overlappingTurn)
  assert.equal(events.length, 1)
  const event = events[0]
  assert.ok(event?.type === "error")
  assert.equal(event.data.code, "CONFIG_ERROR")
  await assert.rejects(overlappingTurn.output, /a turn is already in progress/)
  console.log("An overlapping send was rejected. The active turn can continue.")
}

async function abortSessionTurn(session: AgentSession, provider: string): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  const controller = new AbortController()
  const turn = session.send({
    ...sessionPrompt("Write 500 lines of original poetry. Do not use any tools."),
    streaming: true,
    abortSignal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
  })
  await assert.rejects(
    consumeRun(turn, (event) => {
      events.push(event)
      const started =
        provider === "codex" &&
        event.type === "raw" &&
        PROVIDER_EVENT.safeParse(event.data).data?.type === "turn.started"
      if (started || event.type === "message.delta") controller.abort()
    }),
  )
  assert.ok(controller.signal.aborted, "The turn never started streaming before it settled")
  assert.ok(events.some((event) => event.type === "error" && event.data.code === "ABORTED"))
  return events
}

function sessionPrompt(content: string): RunOptions {
  return {
    messages: [{ role: "user", content }],
    emitRawEvents: true,
    abortSignal: AbortSignal.timeout(90_000),
  }
}

function assertTurnUsage({
  provider,
  rememberEvents,
  recallEvents,
}: {
  provider: string
  rememberEvents: AgentEvent[]
  recallEvents: AgentEvent[]
}): void {
  const turn = finalStats(recallEvents)
  assert.ok(turn?.tokens.totalOutput, "The second turn did not report output tokens")
  const rememberRaw = rawEvents(rememberEvents)
  const recallRaw = rawEvents(recallEvents)
  switch (provider) {
    case "claude": {
      const prior = lastClaudeResult(rememberRaw)
      const cumulative = lastClaudeResult(recallRaw)
      assert.equal(turn.tokens.totalOutput, cumulative.outputTokens - prior.outputTokens)
      assert.equal(turn.costUsd, cumulative.costUsd - prior.costUsd)
      return
    }
    case "codex": {
      const prior = lastCodexOutputTokens(rememberRaw)
      const cumulative = lastCodexOutputTokens(recallRaw)
      assert.equal(turn.tokens.totalOutput, cumulative - prior)
      return
    }
    case "copilot":
      assert.equal(turn.tokens.totalOutput, sumCopilotOutputTokens(recallRaw))
      return
    default:
      throw new Error(`No usage assertion for provider ${provider}`)
  }
}

function rawEvents(events: AgentEvent[]): unknown[] {
  return events.filter((event) => event.type === "raw").map((event) => event.data)
}

function lastCodexOutputTokens(events: unknown[]): number {
  const parsed = events.map((event) => CODEX_USAGE.safeParse(event))
  const completed = parsed.findLast((event) => event.success)
  assert.ok(completed?.data, "Codex did not emit raw turn usage")
  return completed.data.usage.output_tokens
}

function lastClaudeResult(events: unknown[]) {
  const parsed = events.map((event) => CLAUDE_RESULT.safeParse(event))
  const result = parsed.findLast((event) => event.success)
  assert.ok(result?.data, "Claude did not emit a raw usage result")
  const { modelUsage, total_cost_usd } = result.data
  return {
    outputTokens: Object.values(modelUsage).reduce((sum, model) => sum + model.outputTokens, 0),
    costUsd: total_cost_usd,
  }
}

function sumCopilotOutputTokens(events: unknown[]): number {
  let outputTokens = 0
  for (const event of events) {
    const usage = COPILOT_USAGE.safeParse(event)
    if (usage.success) outputTokens += usage.data.data.outputTokens ?? 0
  }
  return outputTokens
}

function finalStats(events: AgentEvent[]): AgentStats | undefined {
  return events.findLast((event) => event.type === "stats.updated")?.data
}

function assertSessionStats(stats: AgentStats, turns: (AgentStats | undefined)[]): void {
  const sum = (values: (number | undefined)[]) =>
    values.some((value) => value !== undefined)
      ? values.reduce<number>((total, value) => total + (value ?? 0), 0)
      : undefined
  for (const key of ["totalInput", "cachedInput", "totalOutput", "reasoningOutput"] as const) {
    assert.equal(stats.tokens[key], sum(turns.map((turn) => turn?.tokens[key])))
  }
  for (const key of ["toolCalls", "costUsd", "durationMs"] as const) {
    assert.equal(stats[key], sum(turns.map((turn) => turn?.[key])))
  }
  assert.deepEqual(stats.context, turns.findLast((turn) => turn?.context)?.context)
}

async function consumeRun<T>(
  handle: RunHandle<T>,
  onEvent?: (event: AgentEvent) => void,
): Promise<T> {
  for await (const event of handle) {
    onEvent?.(event)
    await logJsonlEvent(LOG_PATH, event)
    if (!onEvent || event.type !== "raw") printEvent(event)
  }
  return handle.output
}

async function prepareJsonlLog(path: string): Promise<void> {
  await Bun.write(path, "")
}

async function logJsonlEvent(path: string, event: AgentEvent): Promise<void> {
  await appendFile(path, `${JSON.stringify(event)}\n`)
}

function printEvent(event: AgentEvent): void {
  switch (event.type) {
    case "message.delta":
      process.stdout.write(event.data.delta)
      return
    case "message.completed":
      console.log("\n[message.completed]")
      return
    case "reasoning.delta":
      process.stderr.write(event.data.delta)
      return
    case "tool.started":
      console.log(`\n[tool.started] ${event.data.toolType} ${JSON.stringify(event.data.details)}`)
      return
    case "tool.progress":
      process.stdout.write(event.data.message)
      return
    case "tool.completed":
      console.log(`\n[tool.completed] ${event.data.toolType} success=${event.data.success}`)
      return
    case "stats.updated":
      console.log(`\n[stats.updated] ${JSON.stringify(event.data)}`)
      return
    case "error":
      console.error(`\n[error] ${event.data.code}: ${event.data.message}`)
      return
    case "raw":
      console.log(`\n[raw] ${JSON.stringify(event.data)}`)
      return
    default:
      console.log(`\n[event] ${event.type}`)
  }
}

function printSection(title: string): void {
  console.log(`\n=== ${title} ===`)
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`Agent test failed: ${message}`)
  process.exit(1)
})
