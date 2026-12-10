import type { EventBus } from "../events/index.ts"
import { runAgentStep, runCodeStep, runReviewLoopStep, type StepScope } from "../steps/index.ts"
import type { AgentStepOptions, JobContext, JobState, ReviewLoopOptions } from "./job.types.ts"

export interface BuildJobContextArgs {
  flowId: string
  jobId: string
  runId: number
  workspaceDir: string
  state: JobState
  signal: AbortSignal
  events: EventBus
}

export function buildJobContext(args: BuildJobContextArgs): JobContext {
  const scope: StepScope = {
    state: args.state,
    flowId: args.flowId,
    jobId: args.jobId,
    runId: args.runId,
    workspaceDir: args.workspaceDir,
    events: args.events,
    signal: args.signal,
  }

  return {
    jobId: args.jobId,
    flowId: args.flowId,
    runId: args.runId,
    workspaceDir: args.workspaceDir,
    history: args.state,

    step(name, fn) {
      return runCodeStep({ scope, name, fn })
    },

    agent<T = string>(template: string, options: AgentStepOptions<T>) {
      return runAgentStep<T>({
        scope,
        name: options.stepId,
        template,
        vars: options.vars ?? {},
        options,
      })
    },

    reviewLoop<T = string>(options: ReviewLoopOptions<T>) {
      return runReviewLoopStep<T>({ scope, options })
    },
  }
}
