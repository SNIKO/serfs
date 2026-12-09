---
"serfs-ai": minor
---

Add multi-turn agent sessions. `agent.createSession()` returns an `AgentSession` whose `send(options)` adds one turn to the same provider conversation (a Codex thread, a Copilot session, or a resumed Claude session) and returns the usual `RunHandle`. Each turn sends only its new messages. `session.stats` holds the session totals, and every `stats.updated` event reports the current turn only. `agent.run()` keeps its contract and now runs as a one-turn session.

Other changes:

- Copilot no longer reports `costUsd`. `assistant.usage.cost` is a premium-request multiplier, not USD.
- `run()` and `send()` reject an empty `messages` array with `CONFIG_ERROR`.
- Code that implements `Agent` itself must add `createSession()`.
