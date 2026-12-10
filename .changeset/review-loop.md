---
"serfs-ai": minor
---

Add `ctx.reviewLoop()`, which runs a worker agent and a reviewer agent in one step until the reviewer approves or `maxRounds` runs out.

- The step holds two sessions, `worker` and `reviewer`, each one provider conversation. The reviewer's comments go to the worker session, and the worker's reply goes back to the reviewer session.
- The reviewer gets the consumer's `reviewer.prompt` and the worker's reply. When `reviewer.prompt` is absent or blank, it gets the worker's task and generic review instructions instead. It replies in Markdown with a `**SERFS_REVIEW_RESULT**: true|false` verdict line. The library reads that line and passes the rest on as feedback. A reply without the line counts as not approved.
- The worker treats reviewer comments as feedback: it makes the changes it agrees with and argues back on the rest, and the reviewer weighs those arguments.
- After the loop, the worker summarizes what it did against the task. Pass `worker.schema` to validate that summary.
- Returns `{ approved, message, output }`: whether the reviewer approved, the reviewer's last comments, and the worker's summary. Running out of rounds ends the step `done` with `approved: false`.
- `AgentTurnState` gains an optional `from`, the role whose output the turn's input carries.
