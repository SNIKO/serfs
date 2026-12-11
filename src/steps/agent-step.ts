import type { z } from "zod"
import type { AgentConfig } from "../agents/index.ts"
import type { AgentStepState } from "../jobs/index.ts"
import { renderStepPrompt } from "./step-prompt.ts"
import { appendAgentStep } from "./step-record.ts"
import { runStep, type StepScope } from "./step-run.ts"
import {
  closeStepSession,
  openStepSession,
  type StepTurnInput,
  sendStepTurn,
} from "./step-session.ts"

export interface RunAgentStepArgs<T> {
  scope: StepScope
  name: string
  template: string
  vars: Record<string, string>
  options: {
    agent: AgentConfig
    schema?: z.ZodSchema<T>
  }
}

export async function runAgentStep<T = string>(args: RunAgentStepArgs<T>): Promise<T> {
  const { scope } = args
  const step = appendAgentStep(scope.state, args.name)
  return await runStep({ scope, step, work: () => executeAgentStep(args, step) })
}

async function executeAgentStep<T>(args: RunAgentStepArgs<T>, step: AgentStepState): Promise<T> {
  const { scope, options } = args
  const prompt = renderStepPrompt({ scope, template: args.template, vars: args.vars })
  const session = await openStepSession({
    scope,
    step,
    role: "agent",
    agent: options.agent,
    mode: "one-shot",
  })
  const input: StepTurnInput<T> = { prompt }
  if (options.schema !== undefined) input.schema = options.schema
  try {
    return await sendStepTurn(session, input)
  } finally {
    await closeStepSession(session)
  }
}
