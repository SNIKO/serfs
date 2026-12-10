import type { z } from "zod"
import type { AgentConfig } from "../agents/index.ts"

export type JobStatus = "queued" | "running" | "done" | "failed" | "stopped"

export type RunStatus = "running" | "done" | "failed" | "stopped"

export type StepStatus = "pending" | "running" | "done" | "failed"

export type TurnStatus = "running" | "done" | "failed"

export interface TokenUsage {
  totalInput: number
  cachedInput: number
  totalOutput: number
}

export interface AgentUsage {
  tokens: TokenUsage
  costUsd?: number
  toolCalls: number
}

/**
 * One `send()` to an agent session. Usage counts this turn only. Turns are the only place usage
 * is stored; sum them for session, step or job usage (see `summarizeJobUsage`).
 */
export interface AgentTurnState extends AgentUsage {
  turn: number
  status: TurnStatus
  startedAt: number
  endedAt?: number
  error?: string
  /** The role whose output this turn's input carries, e.g. "reviewer". Absent when the caller or the library wrote the input. */
  from?: string
}

/** One provider conversation within a step. */
export interface AgentSessionState {
  /** Names the session within its step, e.g. "agent", "worker" or "reviewer". */
  role: string
  provider: string
  model: string
  logPath: string
  turns: AgentTurnState[]
}

interface StepStateBase {
  name: string
  status: StepStatus
  startedAt?: number
  endedAt?: number
  error?: string
}

export interface CodeStepState extends StepStateBase {
  kind: "code"
}

export interface AgentStepState extends StepStateBase {
  kind: "agent"
  sessions: AgentSessionState[]
}

export type StepState = CodeStepState | AgentStepState

export interface RunState {
  runId: number
  status: RunStatus
  startedAt: number
  endedAt?: number
  error?: string
  steps: StepState[]
}

export interface JobState {
  jobId: string
  flowId: string
  status: JobStatus
  startedAt: number
  endedAt?: number
  error?: string
  runs: RunState[]
}

export interface AgentStepOptions<T> {
  /** Identifies the agent step within the current run. Must be unique among its steps. */
  stepId: string
  agent: AgentConfig
  schema?: z.ZodSchema<T>
  vars?: Record<string, string>
}

export interface ReviewLoopWorkerOptions<T> {
  agent: AgentConfig
  /** The task, as a prompt template. */
  prompt: string
  vars?: Record<string, string>
  /** Validates the worker's final summary turn. Earlier worker turns are free text. */
  schema?: z.ZodSchema<T>
}

export interface ReviewLoopReviewerOptions {
  agent: AgentConfig
  /**
   * What to review for, as a prompt template. The reviewer gets only this and the worker's reply.
   * When absent or blank, the reviewer gets the worker's task and generic review instructions.
   */
  prompt?: string
  vars?: Record<string, string>
}

export interface ReviewLoopOptions<T> {
  /** Identifies the step within the current run. Must be unique among its steps. */
  stepId: string
  /** The most reviewer turns to run before the loop ends without approval. A whole number, at least 1. */
  maxRounds: number
  worker: ReviewLoopWorkerOptions<T>
  reviewer: ReviewLoopReviewerOptions
}

export interface ReviewLoopResult<T> {
  /** Whether the reviewer approved before `maxRounds` ran out. */
  approved: boolean
  /** The reviewer's last comments. */
  message: string
  /** The worker's final summary of what it did against the task. */
  output: T
}

export interface JobContext {
  jobId: string
  flowId: string
  runId: number
  workspaceDir: string
  history: JobState

  step(name: string, fn: () => Promise<void>): Promise<void>
  agent<T = string>(promptTemplate: string, options: AgentStepOptions<T>): Promise<T>
  /** Runs a worker and a reviewer in one step until the reviewer approves or `maxRounds` runs out. */
  reviewLoop<T = string>(options: ReviewLoopOptions<T>): Promise<ReviewLoopResult<T>>
}
