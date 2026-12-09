import type { EventBus, JobEndEvent } from "../events/index.ts"
import { jobDir as buildJobDir, loadState, saveState } from "../state/index.ts"
import type { JobContext, JobState, RunState, RunStatus } from "./job.types.ts"
import { buildJobContext } from "./job-context.ts"

export interface RunJobArgs<TPayload> {
  flowId: string
  jobId: string
  payload: TPayload
  workspaceDir: string
  events: EventBus
  signal: AbortSignal
  run: (payload: TPayload, ctx: JobContext) => Promise<void>
}

interface JobRunOutcome {
  status: RunStatus
  error?: string
}

export async function runJob<TPayload>(args: RunJobArgs<TPayload>): Promise<void> {
  const jobDirectory = buildJobDir(args.flowId, args.jobId)
  const { state, run } = await startJobRun(jobDirectory, args)
  const outcome = await executeRun({ args, state, runId: run.runId })
  const endedAt = Date.now()
  run.status = outcome.status
  run.endedAt = endedAt
  state.status = outcome.status
  state.endedAt = endedAt
  if (outcome.error !== undefined) {
    run.error = outcome.error
    state.error = outcome.error
  }
  await saveState(jobDirectory, state)
  emitJobEnd({ events: args.events, state, run, endedAt })
}

async function startJobRun<TPayload>(
  jobDirectory: string,
  args: RunJobArgs<TPayload>,
): Promise<{ state: JobState; run: RunState }> {
  const previousState = await loadState(jobDirectory)
  const run: RunState = {
    runId: previousState?.runs.length ?? 0,
    status: "running",
    startedAt: Date.now(),
    steps: [],
  }
  const state = createRunningJob({ args, previousState, run })
  await saveState(jobDirectory, state)

  args.events.emit({
    type: "job.start",
    flowId: args.flowId,
    jobId: args.jobId,
    runId: run.runId,
    at: Date.now(),
  })
  return { state, run }
}

function createRunningJob<TPayload>(options: {
  args: RunJobArgs<TPayload>
  previousState: JobState | null
  run: RunState
}): JobState {
  const { args, previousState, run } = options
  const previousRuns = previousState?.runs ?? []
  return {
    jobId: args.jobId,
    flowId: args.flowId,
    status: "running",
    startedAt: previousState?.startedAt ?? run.startedAt,
    runs: [...previousRuns, run],
  }
}

async function executeRun<TPayload>(options: {
  args: RunJobArgs<TPayload>
  state: JobState
  runId: number
}): Promise<JobRunOutcome> {
  const { args, state, runId } = options
  const context = buildJobContext({
    flowId: args.flowId,
    jobId: args.jobId,
    runId,
    workspaceDir: args.workspaceDir,
    state,
    signal: args.signal,
    events: args.events,
  })
  try {
    await args.run(args.payload, context)
    return { status: "done" }
  } catch (err) {
    const status = args.signal.aborted ? "stopped" : "failed"
    const error = err instanceof Error ? err.message : String(err)
    return { status, error }
  }
}

function emitJobEnd(options: {
  events: EventBus
  state: JobState
  run: RunState
  endedAt: number
}): void {
  const { events, state, run, endedAt } = options
  const event: JobEndEvent = {
    type: "job.end",
    flowId: state.flowId,
    jobId: state.jobId,
    runId: run.runId,
    at: endedAt,
    status: run.status,
  }
  if (run.error !== undefined) event.error = run.error
  events.emit(event)
}
