import type { AgentConfig } from "../agents/index.ts"
import type { AgentStepState, ReviewLoopOptions, ReviewLoopResult } from "../jobs/index.ts"
import {
  buildFeedbackPrompt,
  buildFirstReviewPrompt,
  buildFollowUpReviewPrompt,
  parseReviewVerdict,
  type ReviewVerdict,
} from "./review-loop-prompts.ts"
import { renderStepPrompt } from "./step-prompt.ts"
import { appendAgentStep } from "./step-record.ts"
import { runStep, type StepScope } from "./step-run.ts"
import {
  closeStepSession,
  openStepSession,
  type StepSession,
  sendStepTurn,
} from "./step-session.ts"

export interface RunReviewLoopStepArgs {
  scope: StepScope
  options: ReviewLoopOptions
}

interface LoopPrompts {
  task: string
  /** null when the caller gave no reviewer prompt. */
  reviewerPrompt: string | null
}

interface LoopSessions {
  worker: StepSession
  reviewer: StepSession
}

export async function runReviewLoopStep(args: RunReviewLoopStepArgs): Promise<ReviewLoopResult> {
  const { scope, options } = args
  const isValidMaxRounds = Number.isInteger(options.maxRounds) && options.maxRounds >= 1
  if (!isValidMaxRounds) {
    throw new Error("Provide a maxRounds that is a whole number of at least 1")
  }
  const step = appendAgentStep(scope.state, options.stepId)
  return await runStep({ scope, step, work: () => executeReviewLoop(args, step) })
}

async function executeReviewLoop(
  args: RunReviewLoopStepArgs,
  step: AgentStepState,
): Promise<ReviewLoopResult> {
  const { scope, options } = args
  // Render both prompts first, so a missing variable fails before any agent starts.
  const task = renderStepPrompt({
    scope,
    template: options.worker.prompt,
    vars: options.worker.vars ?? {},
  })
  const prompts: LoopPrompts = { task, reviewerPrompt: renderReviewerPrompt(args) }
  const worker = await openLoopSession({ scope, step, role: "worker", agent: options.worker.agent })
  try {
    return await reviewWithWorker({ args, step, prompts, worker })
  } finally {
    await closeStepSession(worker)
  }
}

function renderReviewerPrompt(args: RunReviewLoopStepArgs): string | null {
  const { scope, options } = args
  const template = options.reviewer.prompt ?? ""
  const reviewerPrompt = renderStepPrompt({ scope, template, vars: options.reviewer.vars ?? {} })
  if (reviewerPrompt.trim() === "") return null
  return reviewerPrompt
}

async function reviewWithWorker(options: {
  args: RunReviewLoopStepArgs
  step: AgentStepState
  prompts: LoopPrompts
  worker: StepSession
}): Promise<ReviewLoopResult> {
  const { args, step, prompts, worker } = options
  const reviewer = await openLoopSession({
    scope: args.scope,
    step,
    role: "reviewer",
    agent: args.options.reviewer.agent,
  })
  try {
    const sessions = { worker, reviewer }
    return await runReviewRounds({ sessions, prompts, maxRounds: args.options.maxRounds })
  } finally {
    await closeStepSession(reviewer)
  }
}

function openLoopSession(options: {
  scope: StepScope
  step: AgentStepState
  role: string
  agent: AgentConfig
}): Promise<StepSession> {
  return openStepSession({ ...options, mode: "session" })
}

async function runReviewRounds(options: {
  sessions: LoopSessions
  prompts: LoopPrompts
  maxRounds: number
}): Promise<ReviewLoopResult> {
  const { sessions, prompts, maxRounds } = options
  let workerReply = await sendStepTurn<string>(sessions.worker, { prompt: prompts.task })
  const firstReviewPrompt = buildFirstReviewPrompt({ ...prompts, workerReply })
  let verdict = await sendReviewTurn(sessions.reviewer, firstReviewPrompt)
  let rounds = 1
  while (!verdict.approved && rounds < maxRounds) {
    const feedbackPrompt = buildFeedbackPrompt(verdict.message)
    workerReply = await sendStepTurn<string>(sessions.worker, {
      prompt: feedbackPrompt,
      from: "reviewer",
    })
    verdict = await sendReviewTurn(sessions.reviewer, buildFollowUpReviewPrompt(workerReply))
    rounds += 1
  }
  return { approved: verdict.approved, rounds, review: verdict.message, workerReply }
}

async function sendReviewTurn(reviewer: StepSession, prompt: string): Promise<ReviewVerdict> {
  const reply = await sendStepTurn<string>(reviewer, { prompt, from: "worker" })
  return parseReviewVerdict(reply)
}
