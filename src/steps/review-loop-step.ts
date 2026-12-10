import type { AgentConfig } from "../agents/index.ts"
import type { AgentStepState, ReviewLoopOptions, ReviewLoopResult } from "../jobs/index.ts"
import {
  buildFeedbackPrompt,
  buildFirstReviewPrompt,
  buildFollowUpReviewPrompt,
  buildSummaryPrompt,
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
  type StepTurnInput,
  sendStepTurn,
} from "./step-session.ts"

export interface RunReviewLoopStepArgs<T> {
  scope: StepScope
  options: ReviewLoopOptions<T>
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

interface ReviewOutcome {
  verdict: ReviewVerdict
  rounds: number
}

export async function runReviewLoopStep<T = string>(
  args: RunReviewLoopStepArgs<T>,
): Promise<ReviewLoopResult<T>> {
  const { scope, options } = args
  const isValidMaxRounds = Number.isInteger(options.maxRounds) && options.maxRounds >= 1
  if (!isValidMaxRounds) {
    throw new Error("Provide a maxRounds that is a whole number of at least 1")
  }
  const step = appendAgentStep(scope.state, options.stepId)
  return await runStep({ scope, step, work: () => executeReviewLoop(args, step) })
}

async function executeReviewLoop<T>(
  args: RunReviewLoopStepArgs<T>,
  step: AgentStepState,
): Promise<ReviewLoopResult<T>> {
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

function renderReviewerPrompt<T>(args: RunReviewLoopStepArgs<T>): string | null {
  const { scope, options } = args
  const template = options.reviewer.prompt ?? ""
  const reviewerPrompt = renderStepPrompt({ scope, template, vars: options.reviewer.vars ?? {} })
  if (reviewerPrompt.trim() === "") return null
  return reviewerPrompt
}

async function reviewWithWorker<T>(options: {
  args: RunReviewLoopStepArgs<T>
  step: AgentStepState
  prompts: LoopPrompts
  worker: StepSession
}): Promise<ReviewLoopResult<T>> {
  const { args, step, prompts, worker } = options
  const reviewer = await openLoopSession({
    scope: args.scope,
    step,
    role: "reviewer",
    agent: args.options.reviewer.agent,
  })
  try {
    const sessions = { worker, reviewer }
    const outcome = await runReviewRounds({ sessions, prompts, maxRounds: args.options.maxRounds })
    const output = await sendSummaryTurn({ worker, outcome, schema: args.options.worker.schema })
    return { approved: outcome.verdict.approved, message: outcome.verdict.message, output }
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
}): Promise<ReviewOutcome> {
  const { sessions, prompts, maxRounds } = options
  const firstReply = await sendStepTurn<string>(sessions.worker, { prompt: prompts.task })
  const firstReviewPrompt = buildFirstReviewPrompt({ ...prompts, workerReply: firstReply })
  let verdict = await sendReviewTurn(sessions.reviewer, firstReviewPrompt)
  let rounds = 1
  while (!verdict.approved && rounds < maxRounds) {
    const feedbackPrompt = buildFeedbackPrompt(verdict.message)
    const reply = await sendStepTurn<string>(sessions.worker, {
      prompt: feedbackPrompt,
      from: "reviewer",
    })
    verdict = await sendReviewTurn(sessions.reviewer, buildFollowUpReviewPrompt(reply))
    rounds += 1
  }
  return { verdict, rounds }
}

async function sendReviewTurn(reviewer: StepSession, prompt: string): Promise<ReviewVerdict> {
  const reply = await sendStepTurn<string>(reviewer, { prompt, from: "worker" })
  return parseReviewVerdict(reply)
}

function sendSummaryTurn<T>(options: {
  worker: StepSession
  outcome: ReviewOutcome
  schema: StepTurnInput<T>["schema"]
}): Promise<T> {
  const input: StepTurnInput<T> = { prompt: buildSummaryPrompt(options.outcome) }
  if (options.schema !== undefined) input.schema = options.schema
  return sendStepTurn(options.worker, input)
}
