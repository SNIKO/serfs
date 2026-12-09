## 🤖 Code Review — Uncommitted changes on `master`

**Verdict:** 🔴 Request changes  
**Tier:** Comprehensive  
**Agents:** Scout, Bugs and Regression, Spec Compliance, Design, Code Quality, Documentation, Release  
**Record:** [`.swe/code-review/master/`](C:/git/serfs/.swe/code-review/master/20261209T032225Z/review.md) · run 1 — first run

### Summary

Reviewed the working tree against `6ad18f0`, including untracked files. TypeScript and 60 focused tests passed. The full Windows suite reported 132 passes and seven failures, all reproduced on `HEAD`.

### Findings

**🔴 B1 · 🐛 Bug · Do not recover jobs that still have an active owner**  
[src/state/state-recovery.ts:23](C:/git/serfs/src/state/state-recovery.ts:23) · **Confidence:** High · **Ledger:** F1 — new

Starting a second Serfs instance against the same flow’s state marked a running job and its open step as failed while the original instance was still executing them. The second scheduler can then see a false failure and enqueue the job again.

**Fix:** Establish exclusive ownership of the flow’s state before recovery, or verify that the recorded owner has exited before marking a job interrupted.

---

**🔴 B2 · 🐛 Bug · Keep output logging from failing a successful turn**  
[src/steps/step-session.ts:110](C:/git/serfs/src/steps/step-session.ts:110) · **Confidence:** High · **Ledger:** F2 — new

A Zod `.overwrite()` can retain a valid provider JSON Schema and attach a `bigint` to the parsed result. The provider response validates, then the new log write throws during `JSON.stringify`. The turn and step are marked failed and the caller loses the valid result.

**Fix:** Define a JSON-safe log representation and return the original typed result even when its log representation cannot be produced.

---

**🔴 B3 · 🐛 Bug · Give each step occurrence a distinct log identity**  
[src/steps/step-session.ts:47](C:/git/serfs/src/steps/step-session.ts:47) · **Confidence:** High · **Ledger:** F3 — new

Two `ctx.agent()` calls without a `stepId` create separate steps named `agent`, both with role `agent` and turn `1`. Calls to different models now append to the same log, and the dashboard selects only the first matching step. Replay mixes the two conversations.

**Fix:** Use a stable per-run step identifier in log paths, dashboard lookup, and live events. Encode role names without collisions.

---

**🔴 B4 · 🐛 Bug · Prevent a pending start from polling after stop**  
[src/runtime/serfs.ts:34](C:/git/serfs/src/runtime/serfs.ts:34) · **Confidence:** High · **Ledger:** F4 — new

Calling `stop()` while startup awaits recovery can return before the scheduler is installed. When recovery finishes, `start()` launches the scheduler and clears the stop flag. A flow polled after `stop()` had resolved in the lifecycle check.

**Fix:** Coordinate startup and shutdown so a pending start cannot install background work after the corresponding stop completes.

---

**🔴 B5 · 🐛 Bug · Contain recovery failures and allow startup to retry**  
[src/runtime/serfs.ts:33](C:/git/serfs/src/runtime/serfs.ts:33) · **Confidence:** High · **Ledger:** F5 — new

One malformed historical state file blocks startup for all flows and the dashboard. After the file is repaired, `start()` on the same instance still rejects with the original error because it reuses the rejected promise.

**Fix:** Keep flows with failed recovery from scheduling, report the affected state path, and let a later start retry once the failed recovery attempt has settled.

---

**🟡 W1 · 🐛 Bug · Clear stale interruption details on retry**  
[src/jobs/job-runner.ts:71](C:/git/serfs/src/jobs/job-runner.ts:71) · **Confidence:** High · **Ledger:** F6 — new

Recovery sets a job-level error and end time. When that job reruns, both fields remain visible while it is running. A successful retry still exposes the earlier interruption error alongside `status: "done"`.

**Fix:** Clear the job-level error and end time when starting a new run. Keep historical interruption details on the previous run.

---

**🟡 W2 · 📚 Docs · Update the dashboard state and replay contract**  
[API_DESIGN.md:202](C:/git/serfs/API_DESIGN.md:202) · **Confidence:** High · **Ledger:** F7 — new

The API guide directs clients to the deleted step-only log route and describes bare `AgentEvent` lines. Its job-state example still shows `step.agent`. Following the guide yields a 404 or an incompatible replay payload.

**Fix:** Update the job-state example, log route, and replay instructions to show sessions, roles, turns, and the `AgentLogEntry` envelope.

---

**🟡 W3 · 📚 Docs · Document the import convention the repository supports**  
[.agents/coding.rules.md:36](C:/git/serfs/.agents/coding.rules.md:36) · **Confidence:** High · **Ledger:** F8 — new

The rewritten rules require a project path alias for cross-module imports. The TypeScript and package configurations define no alias, so imports written to that instruction cannot resolve.

**Fix:** Describe the repository’s existing relative imports through module `index.ts` files.

---

**🔵 S1 · 🧹 Quality · Keep file-local helpers private**  
[src/state/index.ts:11](C:/git/serfs/src/state/index.ts:11) · **Confidence:** High · **Ledger:** F9 — new

`markInterrupted` and `renderStepPrompt` are exported even though each is called only within its defining file. The exports widen the module contracts without a caller. [renderStepPrompt](C:/git/serfs/src/steps/agent-step.ts:40)

**Fix:** Remove the `markInterrupted` re-export and keep both helpers private to their files.

---
