import { readdir } from "node:fs/promises"
import { join } from "node:path"
import type { JobState, RunState, StepState } from "../jobs/index.ts"
import { defaultHomeDir, flowJobsDir } from "./state-paths.ts"
import { loadState, saveState } from "./state-store.ts"

const INTERRUPTED_ERROR = "Interrupted: serfs stopped before this finished"

/**
 * Marks jobs a previous process left `running` as failed, down to their runs, steps and turns.
 * Call once at startup, before any job of the flow runs in this process.
 */
export async function recoverInterruptedJobs(
  flowId: string,
  homeDir = defaultHomeDir(),
): Promise<void> {
  const jobDirs = await listJobDirs(flowJobsDir(flowId, homeDir))
  await Promise.all(jobDirs.map(recoverJob))
}

/** Returns true when the state was running and is now marked interrupted. */
function markInterrupted(state: JobState, at: number): boolean {
  if (state.status !== "running") return false
  state.status = "failed"
  state.error = INTERRUPTED_ERROR
  state.endedAt = at
  for (const run of state.runs) markRunInterrupted(run, at)
  return true
}

async function listJobDirs(flowDir: string): Promise<string[]> {
  try {
    const entries = await readdir(flowDir, { withFileTypes: true })
    return entries.filter((entry) => entry.isDirectory()).map((entry) => join(flowDir, entry.name))
  } catch (err) {
    if (isNotFound(err)) return []
    throw err
  }
}

async function recoverJob(jobDir: string): Promise<void> {
  const state = await loadState(jobDir)
  if (state && markInterrupted(state, Date.now())) await saveState(jobDir, state)
}

function markRunInterrupted(run: RunState, at: number): void {
  if (run.status !== "running") return
  run.status = "failed"
  run.error = INTERRUPTED_ERROR
  run.endedAt = at
  for (const step of run.steps) markStepInterrupted(step, at)
}

function markStepInterrupted(step: StepState, at: number): void {
  if (step.status === "running" || step.status === "pending") {
    step.status = "failed"
    step.error = INTERRUPTED_ERROR
    step.endedAt = at
  }
  if (step.kind !== "agent") return
  for (const session of step.sessions) {
    for (const turn of session.turns) {
      if (turn.status !== "running") continue
      turn.status = "failed"
      turn.error = INTERRUPTED_ERROR
      turn.endedAt = at
    }
  }
}

function isNotFound(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === "ENOENT"
}
