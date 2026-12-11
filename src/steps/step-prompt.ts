import { parsePrompt, renderPrompt } from "../prompts/index.ts"
import type { StepScope } from "./step-run.ts"

/** Renders a prompt template with the built-in step variables and the caller's `vars`. Caller vars win. */
export function renderStepPrompt(options: {
  scope: StepScope
  template: string
  vars: Record<string, string>
}): string {
  const parsedTemplate = parsePrompt(options.template)
  const promptVariables = { ...buildBuiltinVariables(options.scope), ...options.vars }
  return renderPrompt(parsedTemplate, promptVariables)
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
