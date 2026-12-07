import { createClaudeAgent } from "./claude/index.ts"
import { createCodexAgent } from "./codex/index.ts"
import { createCopilotAgent } from "./copilot/index.ts"
import type { Agent, AgentConfig } from "./types.ts"

/**
 * Create an agent instance for the specified provider.
 *
 * @example
 * ```typescript
 * const agent = createAgent({
 *   provider: 'copilot',
 *   model: 'gpt-5.2',
 * });
 *
 * for await (const event of agent.run({ messages: [{ role: 'user', content: 'Hello' }] })) {
 *   console.log(event.type);
 * }
 * ```
 */
export function createAgent(config: AgentConfig): Agent {
  switch (config.provider) {
    case "copilot":
      return createCopilotAgent(config)

    case "codex":
      return createCodexAgent(config)

    case "opencode":
      throw new Error("OpenCode adapter not implemented yet")

    case "claude":
      return createClaudeAgent(config)
  }
}

export type * from "./types.ts"
