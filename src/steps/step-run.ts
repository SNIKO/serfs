import type { EventBus } from "../events/index.ts"
import type { JobState, StepState } from "../jobs/index.ts"
import { jobDir as buildJobDir, saveState } from "../state/index.ts"
import { finalizeStep, startStep } from "./step-record.ts"

/** The job a step runs in. Shared by every step kind. */
export interface StepScope {
  state: JobState
  flowId: string
  jobId: string
  runId: number
  workspaceDir: string
  events: EventBus
  signal: AbortSignal
}

/** Runs `work` as the recorded step: persists its status and emits `step.start` and `step.end`. */
export async function runStep<T>(options: {
  scope: StepScope
  step: StepState
  work: () => Promise<T>
}): Promise<T> {
  const { scope, step, work } = options
  if (scope.signal.aborted) {
    finalizeStep(step, { status: "failed", endedAt: Date.now(), error: "aborted" })
    await saveScopeState(scope)
    throw new Error(`Step "${step.name}" aborted before start`)
  }

  startStep(step, Date.now())
  await saveScopeState(scope)
  scope.events.emit({ type: "step.start", ...eventIds(scope, step), at: step.startedAt ?? 0 })

  try {
    const output = await work()
    await endStep({ scope, step, outcome: { status: "done" } })
    return output
  } catch (err) {
    const error = errorMessage(err)
    await endStep({ scope, step, outcome: { status: "failed", error } })
    throw err
  }
}

export function saveScopeState(scope: StepScope): Promise<void> {
  return saveState(buildJobDir(scope.flowId, scope.jobId), scope.state)
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

async function endStep(options: {
  scope: StepScope
  step: StepState
  outcome: { status: "done" } | { status: "failed"; error: string }
}): Promise<void> {
  const { scope, step, outcome } = options
  finalizeStep(step, { ...outcome, endedAt: Date.now() })
  await saveScopeState(scope)
  scope.events.emit({
    type: "step.end",
    ...eventIds(scope, step),
    at: step.endedAt ?? 0,
    ...outcome,
  })
}

function eventIds(scope: StepScope, step: StepState) {
  return { flowId: scope.flowId, jobId: scope.jobId, runId: scope.runId, step: step.name }
}
