import type { z } from "zod"
import type {
  Agent,
  AgentConfig,
  AgentEvent,
  AgentSession,
  Message,
  RunHandle,
  RunOptions,
} from "../agents/index.ts"
import { createAgent } from "../agents/index.ts"
import type { AgentSessionState, AgentStepState, AgentTurnState } from "../jobs/index.ts"
import { type AgentLog, closeAgentLog, createAgentLog, writeAgentLog } from "../logging/index.ts"
import { agentLogPath } from "../state/index.ts"
import { addSession, applyTurnStats, finalizeTurn, startTurn } from "./step-record.ts"
import { errorMessage, type StepScope, saveScopeState } from "./step-run.ts"

export interface StepSession {
  scope: StepScope
  step: AgentStepState
  state: AgentSessionState
  log: AgentLog
  agent: Agent
  conversation: AgentSession | null
}

export interface OpenStepSessionArgs {
  scope: StepScope
  step: AgentStepState
  role: string
  agent: AgentConfig
  /** "one-shot" runs a single `agent.run()`; "session" keeps one provider conversation across turns. */
  mode: "one-shot" | "session"
}

export interface StepTurnInput<T> {
  prompt: string
  schema?: z.ZodSchema<T>
  /** The role whose output this input carries. */
  from?: string
}

interface TurnRecord {
  session: StepSession
  turn: AgentTurnState
}

export async function openStepSession(args: OpenStepSessionArgs): Promise<StepSession> {
  const { scope, step, role, agent: config } = args
  const logPath = agentLogPath({
    flowId: scope.flowId,
    jobId: scope.jobId,
    runId: scope.runId,
    stepId: step.name,
    role,
  })
  const state = addSession(step, {
    role,
    provider: config.provider,
    model: config.model,
    logPath,
  })
  const agent = createAgent({ ...config, cwd: config.cwd ?? scope.workspaceDir })
  const log = await createAgentLog(logPath)
  let conversation: AgentSession | null = null
  if (args.mode === "session") conversation = agent.createSession()
  return { scope, step, state, log, agent, conversation }
}

export async function sendStepTurn<T = string>(
  session: StepSession,
  input: StepTurnInput<T>,
): Promise<T> {
  const turn = startTurn(session.state, Date.now())
  if (input.from !== undefined) turn.from = input.from
  await saveScopeState(session.scope)
  const record = { session, turn }
  try {
    const output = await runTurn(record, input)
    finalizeTurn(turn, { status: "done", endedAt: Date.now() })
    return output
  } catch (err) {
    finalizeTurn(turn, { status: "failed", endedAt: Date.now(), error: errorMessage(err) })
    throw err
  } finally {
    await saveScopeState(session.scope)
  }
}

export async function closeStepSession(session: StepSession): Promise<void> {
  try {
    await session.agent.close()
  } finally {
    await closeAgentLog(session.log)
  }
}

async function runTurn<T>(record: TurnRecord, input: StepTurnInput<T>): Promise<T> {
  const { session, turn } = record
  const { scope, log } = session
  const messages: Message[] = [{ role: "user", content: input.prompt }]
  await writeAgentLog(log, {
    type: "turn.input",
    turn: turn.turn,
    timestamp: turn.startedAt,
    messages,
  })

  const options: RunOptions<T> = { messages, abortSignal: scope.signal }
  if (input.schema) options.outputSchema = input.schema
  const turnHandle = startProviderTurn(session, options)
  await recordTurnEvents(record, turnHandle)
  const output = await turnHandle.output
  await writeAgentLog(log, {
    type: "turn.output",
    turn: turn.turn,
    timestamp: Date.now(),
    output: output ?? null,
  })
  return output
}

function startProviderTurn<T>(session: StepSession, options: RunOptions<T>): RunHandle<T> {
  if (session.conversation !== null) return session.conversation.send(options)
  return session.agent.run(options)
}

async function recordTurnEvents(
  record: TurnRecord,
  events: AsyncIterable<AgentEvent>,
): Promise<void> {
  const { session, turn } = record
  for await (const event of events) {
    await writeAgentLog(session.log, { type: "turn.event", turn: turn.turn, event })
    emitAgentEvent(record, event)
    if (event.type === "stats.updated") applyTurnStats(turn, event.data)
  }
}

function emitAgentEvent(record: TurnRecord, event: AgentEvent): void {
  const { session, turn } = record
  const { scope, step, state } = session
  scope.events.emit({
    type: "agent.event",
    flowId: scope.flowId,
    jobId: scope.jobId,
    runId: scope.runId,
    step: step.name,
    role: state.role,
    turn: turn.turn,
    provider: state.provider,
    model: state.model,
    event,
  })
}
