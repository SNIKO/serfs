---
"serfs-ai": minor
---

Record agent steps as sessions and turns, so one step can hold several agent conversations.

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
