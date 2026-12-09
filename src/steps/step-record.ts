import type { AgentStats } from "../agents/index.ts"
import type {
  AgentSessionState,
  AgentStepState,
  AgentTurnState,
  AgentUsage,
  CodeStepState,
  JobState,
  RunState,
  StepState,
} from "../jobs/index.ts"

export interface FinalizeArgs {
  status: "done" | "failed"
  endedAt: number
  error?: string
}

export interface SessionIdentity {
  role: string
  provider: string
  model: string
  logPath: string
}

const TOKEN_KEYS = ["totalInput", "cachedInput", "totalOutput"] as const

export function currentRun(state: JobState): RunState {
  const last = state.runs[state.runs.length - 1]
  if (!last) throw new Error("currentRun: no run on JobState")
  return last
}

export function appendCodeStep(state: JobState, name: string): CodeStepState {
  const step: CodeStepState = { name, kind: "code", status: "pending" }
  appendStep(currentRun(state), step)
  return step
}

export function appendAgentStep(state: JobState, name: string): AgentStepState {
  if (typeof name !== "string" || name.trim() === "") {
    throw new Error("Provide a non-blank agent stepId that can be used in a URL")
  }
  const isDotSegment = name === "." || name === ".."
  if (isDotSegment || !name.isWellFormed()) {
    throw new Error("Provide a non-blank agent stepId that can be used in a URL")
  }
  const step: AgentStepState = { name, kind: "agent", status: "pending", sessions: [] }
  appendStep(currentRun(state), step)
  return step
}

export function startStep(step: StepState, at: number): void {
  step.status = "running"
  step.startedAt = at
}

export function finalizeStep(step: StepState, args: FinalizeArgs): void {
  step.status = args.status
  step.endedAt = args.endedAt
  if (args.error !== undefined) step.error = args.error
}

export function addSession(step: AgentStepState, identity: SessionIdentity): AgentSessionState {
  if (step.sessions.some((session) => session.role === identity.role)) {
    throw new Error(`Step "${step.name}" already has a "${identity.role}" agent session`)
  }
  const session: AgentSessionState = { ...identity, turns: [] }
  step.sessions.push(session)
  return session
}

export function startTurn(session: AgentSessionState, at: number): AgentTurnState {
  const turn: AgentTurnState = {
    turn: session.turns.length + 1,
    status: "running",
    startedAt: at,
    ...emptyUsage(),
  }
  session.turns.push(turn)
  return turn
}

export function finalizeTurn(turn: AgentTurnState, args: FinalizeArgs): void {
  turn.status = args.status
  turn.endedAt = args.endedAt
  if (args.error !== undefined) turn.error = args.error
}

/** Records the turn's latest `stats.updated` snapshot. Fields the snapshot omits keep their value. */
export function applyTurnStats(turn: AgentTurnState, stats: AgentStats): void {
  for (const key of TOKEN_KEYS) {
    const latest = stats.tokens[key]
    if (latest !== undefined) turn.tokens[key] = latest
  }
  if (stats.toolCalls !== undefined) turn.toolCalls = stats.toolCalls
  if (stats.costUsd !== undefined) turn.costUsd = stats.costUsd
}

function appendStep(run: RunState, step: StepState): void {
  for (const existingStep of run.steps) {
    if (existingStep.name !== step.name) continue
    if (existingStep.kind === "agent" || step.kind === "agent") {
      throw new Error(`Step "${step.name}" already exists in this run. Use a different step ID.`)
    }
  }
  run.steps.push(step)
}

function emptyUsage(): AgentUsage {
  return { tokens: { totalInput: 0, cachedInput: 0, totalOutput: 0 }, toolCalls: 0 }
}
