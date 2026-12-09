## 🤖 Code Review — Uncommitted changes on `master` (step sessions, state recovery)

**Verdict:** 🔴 Request changes  
**Tier:** Standard  
**Agents:** Standard review  
**Record:** `.swe/code-review/master/` · run 2, incremental over run 20261209T032225Z

### Summary

This run reviewed the changes made since run 1. They fix the log serialization failure, the step and role log collisions, the stale retry error and the over-exported helpers. Both TypeScript configs type-check. `bun test src` gives 137 passes and 7 failures, all 7 pre-existing on `HEAD`. Changes are still requested: `src/runtime/serfs.ts` and the recovery logic are unchanged, so the three blocking startup and recovery findings from run 1 remain.

### Since Last Review

- **Fixed:** F2 Keep output logging from failing a successful turn · F3 Give each step occurrence a distinct log identity · F6 Clear stale interruption details on retry · F9 Keep file-local helpers private
- **Still open:** F1 Do not recover jobs that still have an active owner · F4 Prevent a pending start from polling after stop · F5 Contain recovery failures and allow startup to retry · F7 Update the dashboard state and replay contract (partly fixed) · F8 Document the import convention the repository supports
- **Regressed:** None
- **New this run:** 1

### Findings

**🔴 B1 · 🐛 Bug · Do not recover jobs that still have an active owner**
`src/state/state-recovery.ts:13-30` · **Confidence:** High · **Ledger:** F1 — carried from run 20261209T032225Z

Unchanged. `recoverInterruptedJobs` marks every `running` job as failed with no check on whether another live process owns it. A second Serfs instance started on the same home directory still fails the first instance's in-flight jobs, and its scheduler may enqueue them again.

**Fix:** Take exclusive ownership of the flow's state before recovery, or record the owning process and skip jobs whose owner is still alive.

---

**🔴 B2 · 🐛 Bug · Prevent a pending start from polling after stop**
`src/runtime/serfs.ts:33-36` · **Confidence:** High · **Ledger:** F4 — carried from run 20261209T032225Z

Unchanged. `start()` awaits `recovery` and only then installs the schedulers and sets `pumpStopped = false`. If `stop()` runs during that await, it finds no schedulers to stop and returns. The pending `start()` then starts polling and the job pump after shutdown has completed.

**Fix:** Have `stop()` cancel or await the pending start, and have `start()` check after `await recovery` whether a stop happened.

---

**🔴 B3 · 🐛 Bug · Contain recovery failures and allow startup to retry**
`src/runtime/serfs.ts:29,34` · **Confidence:** High · **Ledger:** F5 — carried from run 20261209T032225Z

Unchanged. `recovery ??= recoverAllFlows(config)` caches a rejected promise. One unreadable state file blocks every flow and the dashboard, and each later `start()` on the same instance rejects with the same error, even after the file is fixed.

**Fix:** Reset `recovery` when it rejects so a later `start()` retries. Better still, record a per-flow failure with its state path and keep only the affected flow from scheduling.

---

**🟡 W1 · 📚 Docs · Update the job-state example to the session and turn shape**
`API_DESIGN.md:162-193` · **Confidence:** High · **Ledger:** F7 — carried from run 20261209T032225Z

The log route and replay instructions are fixed. The `GET …/jobs/:jobId` example still shows a step with an `agent` object and `{ input, output }` tokens, and runs without `status`. A client built from it reads `step.agent` and gets `undefined`. The actual shape uses `kind`, `sessions[].turns[]` and `{ totalInput, cachedInput, totalOutput }`.

**Fix:** Replace the example with one agent step that has `kind: "agent"` and a `sessions` array with turns, one code step, run `status`, and the current token fields.

---

**🟡 W2 · 📚 Docs · Document the import convention the repository supports**
`.agents/coding.rules.md:42` · **Confidence:** High · **Ledger:** F8 — carried from run 20261209T032225Z

Unchanged. The rule still says to "use the project path alias across module boundaries". Neither `tsconfig.json` nor `package.json` defines one, and the delta moves imports to relative `../jobs/index.ts` module entry points. An agent following the rule writes imports that do not resolve.

**Fix:** State the convention the repository uses: relative imports through each module's `index.ts` across module boundaries, and direct relative paths inside a module.

---

**🔵 S1 · 🧹 Quality · Collapse the duplicated stepId validation**
`src/steps/step-record.ts:42-48` · **Confidence:** High · **Ledger:** F10 — new

`appendAgentStep` has two consecutive `if` blocks that throw the same message. The repository rules ask for named conditions and one idea per statement. As written, a reader has to check that the two branches really are the same.

**Fix:** Compute a single named condition, for example `isUsableStepId`, covering non-string, blank, dot-segment and malformed-Unicode cases, and throw once.

---
