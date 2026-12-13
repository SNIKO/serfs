# serfs

## 0.5.0

### Minor Changes

- 94d9c8d: Remove the built-in dashboard and its HTTP API, including the REST routes and server-sent events. Remove the `dashboard` option from `createSerfs()` calls. In-process events and job cancellation remain available through `serfs.on()` and `serfs.stopJob()`.

## 0.4.0

### Minor Changes

- 2533100: Add multi-turn agent sessions. `agent.createSession()` returns an `AgentSession` whose `send(options)` adds one turn to the same provider conversation (a Codex thread, a Copilot session, or a resumed Claude session) and returns the usual `RunHandle`. Each turn sends only its new messages. `session.stats` holds the session totals, and every `stats.updated` event reports the current turn only. `agent.run()` keeps its contract and now runs as a one-turn session.

  Other changes:

  - Copilot no longer reports `costUsd`. `assistant.usage.cost` is a premium-request multiplier, not USD.
  - `run()` and `send()` reject an empty `messages` array with `CONFIG_ERROR`.
  - Code that implements `Agent` itself must add `createSession()`.

- 6d6319e: Add a `claude` provider backed by the Claude Agent SDK. `createAgent({ provider: "claude" })` now runs Claude through `@anthropic-ai/claude-agent-sdk`. It supports streaming, abort, structured output, MCP servers, and token, cost and context stats, and it accepts any SDK option through `claudeOptions`.
- 5645e6b: Add `ctx.reviewLoop()`, which runs a worker agent and a reviewer agent in one step until the reviewer approves or `maxRounds` runs out.

  - The step holds two sessions, `worker` and `reviewer`, each one provider conversation. The reviewer's comments go to the worker session, and the worker's reply goes back to the reviewer session.
  - The reviewer gets the consumer's `reviewer.prompt` and the worker's reply. When `reviewer.prompt` is absent or blank, it gets the worker's task and generic review instructions instead. It replies in Markdown with a `**SERFS_REVIEW_RESULT**: true|false` verdict line. The library reads that line and passes the rest on as feedback. A reply without the line counts as not approved.
  - The worker treats reviewer comments as feedback: it makes the changes it agrees with and argues back on the rest, and the reviewer weighs those arguments.
  - Returns `{ approved, rounds, review, workerReply }`: whether the reviewer approved, how many reviewer turns ran, the reviewer's last comments, and the worker's last reply. The loop adds no extra worker turn after the review. Running out of rounds ends the step `done` with `approved: false`.
  - `AgentTurnState` gains an optional `from`, the role whose output the turn's input carries.

- e78b469: Record agent steps as sessions and turns, so one step can hold several agent conversations.

  Breaking changes to `state.json` and the exported state types:

  - `StepState` is now `CodeStepState | AgentStepState`, discriminated by `kind`. `AgentStepState.sessions` replaces `StepState.agent`.
  - Each `AgentSessionState` has a `role` (`"agent"` for `ctx.agent()`), provider, model, log path, and its `turns`. Each `AgentTurnState` has its own status, timing, error and usage. `AgentState` is removed.
  - Usage (tokens, tool calls, cost) is stored only on turns. `JobState.totals` is removed, and sessions carry no usage. Use the new `summarizeJobUsage(state)` export to sum a job's turns. The dashboard job list and job detail responses still include a `totals` field, computed from turns, which now also has `toolCalls`.
  - `RunState` gains `status` and `error`.
  - `agent.event` envelopes carry `role` and `turn`.
  - `ctx.agent()` requires a `stepId` that is unique among steps in the current run.
  - Agent logs move to `runs/{runId}/logs/{step}/{role}.log`. Each line is an `AgentLogEntry`: `turn.input` (the rendered messages), `turn.event` (one agent event), or `turn.output` (the parsed output).
  - The dashboard log route is now `/api/flows/:flowId/jobs/:jobId/runs/:runId/steps/:step/sessions/:role/log`. URL-encode the step ID and role as separate path segments.

  On its first `start()`, serfs now marks any job a previous process left `running` as failed, together with its running run, steps and turns.

### Patch Changes

- 58adc2f: Fix Claude turns that hang after the model has replied. A turn now ends at the SDK `result` message and closes the Claude Code process, even when the CLI would stay alive, for example for a background shell task. Claude runs now set `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` by default, so Bash commands are no longer moved to the background. To opt back in, set it to an empty string through `env` or `claudeOptions.env`.
- dec8c2b: Publish releases from Node 24. The release workflow failed on Node 20 because the latest npm no longer supports it, so no version has been published since. The package itself is unchanged.

## 0.3.0

### Minor Changes

- 11fa02e: Enhance agent events mapping

## 0.2.1

### Patch Changes

- 98aa3a1: Trigger release

## 0.2.0

### Minor Changes

- b9966f7: Change package name serfs -> serfs-ai

## 0.1.0

### Minor Changes

- b68af6c: Enhance agent provider configuration

## 0.0.2

### Patch Changes

- 8670edb: Test
