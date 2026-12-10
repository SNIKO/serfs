export interface ReviewVerdict {
  approved: boolean
  /** The reviewer's Markdown feedback, without the verdict line. */
  message: string
}

const VERDICT_MARKER = "SERFS_REVIEW_RESULT"

// Tolerates the bold markers being dropped or extended, e.g. "SERFS_REVIEW_RESULT: true" or "**SERFS_REVIEW_RESULT: true**".
const VERDICT_LINE = /^\s*\**SERFS_REVIEW_RESULT\**\s*:\s*\**\s*(true|false)\s*\**\s*$/i

const VERDICT_FORMAT = `Start your reply with this line, then your feedback to the worker in Markdown:

**${VERDICT_MARKER}**: <true|false>

Use true only when the work meets what you are reviewing for and you have no remaining concerns. Otherwise use false and explain your concerns, so the worker can address them or argue back.`

/**
 * The reviewer's first turn. With a reviewer prompt, the reviewer gets only that prompt and the
 * worker's reply. Without one, it gets the worker's task and generic review instructions instead.
 */
export function buildFirstReviewPrompt(options: {
  reviewerPrompt: string | null
  task: string
  workerReply: string
}): string {
  if (options.reviewerPrompt === null) {
    return buildGenericReviewPrompt({ task: options.task, workerReply: options.workerReply })
  }
  return `${options.reviewerPrompt}

<worker_reply>
${options.workerReply}
</worker_reply>

${VERDICT_FORMAT}`
}

/** A later reviewer turn. The reviewer's session already holds what it reviews for. */
export function buildFollowUpReviewPrompt(workerReply: string): string {
  return `The worker replied to your feedback:

<worker_reply>
${workerReply}
</worker_reply>

The worker may have made changes, disagreed with some points, or both. Review the work again. Where the worker disagrees, weigh the argument: accept it if it convinces you, or explain why you still disagree.

Reply in the same format: start with the **${VERDICT_MARKER}** line, then your feedback.`
}

/** A worker turn that passes on the reviewer's feedback. */
export function buildFeedbackPrompt(message: string): string {
  return `A reviewer checked your work and has not approved it yet. Their feedback:

<review_feedback>
${message}
</review_feedback>

Consider each point. Where you agree, make the change. Where you disagree, do not change the work; explain why instead. Then reply to the reviewer with what you changed and where you disagree.`
}

/** The worker's final turn, after the reviewer approved or the rounds ran out. */
export function buildSummaryPrompt(options: { verdict: ReviewVerdict; rounds: number }): string {
  const { verdict, rounds } = options
  let outcome = `The reviewer approved your work after ${rounds} review round(s).`
  if (!verdict.approved) {
    outcome = `The review ended after ${rounds} round(s) without approval.`
  }
  return `${outcome} The reviewer's last comments:

<review_feedback>
${verdict.message}
</review_feedback>

The review is over. Do not make further changes. Summarize what you did against your original task.`
}

/**
 * Reads the verdict line from a reviewer reply. The last verdict line wins. A reply without one
 * counts as not approved, so a reviewer that ignores the format can never approve by accident.
 */
export function parseReviewVerdict(reply: string): ReviewVerdict {
  let approved = false
  const messageLines: string[] = []
  for (const line of reply.split("\n")) {
    const match = VERDICT_LINE.exec(line)
    if (match === null) {
      messageLines.push(line)
      continue
    }
    approved = match[1]?.toLowerCase() === "true"
  }
  return { approved, message: messageLines.join("\n").trim() }
}

function buildGenericReviewPrompt(options: { task: string; workerReply: string }): string {
  return `You are reviewing work done by another agent, the worker. The worker was given this task:

<task>
${options.task}
</task>

The worker replied:

<worker_reply>
${options.workerReply}
</worker_reply>

Check whether the work completes the task fully and correctly. Inspect the actual work, not only the worker's reply.

${VERDICT_FORMAT}`
}
