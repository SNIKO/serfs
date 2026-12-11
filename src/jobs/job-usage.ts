import type { AgentTurnState, AgentUsage, JobState, StepState } from "./job.types.ts"

/**
 * Sums the usage of every agent turn in the job, across all runs.
 * `costUsd` is set only when at least one turn reports a cost.
 */
export function summarizeJobUsage(state: JobState): AgentUsage {
  const summary: AgentUsage = {
    tokens: { totalInput: 0, cachedInput: 0, totalOutput: 0 },
    toolCalls: 0,
  }
  for (const turn of listJobTurns(state)) addTurnUsage(summary, turn)
  return summary
}

function listJobTurns(state: JobState): AgentTurnState[] {
  const turns: AgentTurnState[] = []
  for (const run of state.runs) {
    for (const step of run.steps) turns.push(...listStepTurns(step))
  }
  return turns
}

function listStepTurns(step: StepState): AgentTurnState[] {
  if (step.kind !== "agent") return []
  const turns: AgentTurnState[] = []
  for (const session of step.sessions) turns.push(...session.turns)
  return turns
}

function addTurnUsage(summary: AgentUsage, turn: AgentTurnState): void {
  summary.tokens.totalInput += turn.tokens.totalInput
  summary.tokens.cachedInput += turn.tokens.cachedInput
  summary.tokens.totalOutput += turn.tokens.totalOutput
  summary.toolCalls += turn.toolCalls
  if (turn.costUsd !== undefined) summary.costUsd = (summary.costUsd ?? 0) + turn.costUsd
}
