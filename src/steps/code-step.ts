import { appendCodeStep } from "./step-record.ts"
import { runStep, type StepScope } from "./step-run.ts"

export interface RunCodeStepArgs {
  scope: StepScope
  name: string
  fn: () => Promise<void>
}

export async function runCodeStep(args: RunCodeStepArgs): Promise<void> {
  const step = appendCodeStep(args.scope.state, args.name)
  await runStep({ scope: args.scope, step, work: args.fn })
}
