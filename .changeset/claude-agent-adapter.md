---
"serfs-ai": minor
---

Add a `claude` provider backed by the Claude Agent SDK. `createAgent({ provider: "claude" })` now runs Claude through `@anthropic-ai/claude-agent-sdk`. It supports streaming, abort, structured output, MCP servers, and token, cost and context stats, and it accepts any SDK option through `claudeOptions`.
