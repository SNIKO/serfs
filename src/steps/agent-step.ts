import type { z } from "zod"
import type { AgentConfig } from "../agents/index.ts"
import type { AgentStepState } from "../jobs/index.ts"
import { parsePrompt, renderPrompt } from "../prompts/index.ts"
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
  const parsedTemplate = parsePrompt(args.template)
  const promptVariables = { ...buildBuiltinVariables(scope), ...args.vars }
  const prompt = renderPrompt(parsedTemplate, promptVariables)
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

function buildBuiltinVariables(scope: StepScope): Record<string, string> {
  return {
    WORKSPACE_DIR: scope.workspaceDir,
    FLOW_ID: scope.flowId,
    JOB_ID: scope.jobId,
    RUN_ID: String(scope.runId),
    TODAY: new Date().toISOString().slice(0, 10),
  }
}
