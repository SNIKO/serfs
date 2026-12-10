import { expect, test } from "bun:test"

import type { ClaudeAgentConfig } from "../types.ts"
import { buildClaudeOptions, type ClaudeRunSettings } from "./claude-config.ts"

function runSettings(overrides: Partial<ClaudeRunSettings> = {}): ClaudeRunSettings {
  return { includePartialMessages: false, abortController: new AbortController(), ...overrides }
}

function agentConfig(overrides: Partial<ClaudeAgentConfig> = {}): ClaudeAgentConfig {
  return { provider: "claude", model: "claude-sonnet-5", ...overrides }
}

test("follow-up turns use the adapter's session ID and clear competing options", () => {
  const claudeOptions = {
    resume: "caller-resume",
    continue: true,
    forkSession: true,
    sessionId: "caller-id",
  }
  const config = agentConfig({ claudeOptions })
  expect(buildClaudeOptions(config, runSettings())).toMatchObject(claudeOptions)
  const followUp = buildClaudeOptions(config, { ...runSettings(), resume: "session-id" })
  expect(followUp.resume).toBe("session-id")
  expect(followUp.continue).toBeUndefined()
  expect(followUp.forkSession).toBeUndefined()
  expect(followUp.sessionId).toBeUndefined()
})

test("base fields override claudeOptions and other options pass through", () => {
  const options = buildClaudeOptions(
    agentConfig({
      effort: "high",
      cwd: "/repo",
      claudeOptions: { model: "other", effort: "low", cwd: "/elsewhere", maxTurns: 7 },
    }),
    runSettings(),
  )

  expect(options.model).toBe("claude-sonnet-5")
  expect(options.effort).toBe("high")
  expect(options.cwd).toBe("/repo")
  expect(options.maxTurns).toBe(7)
  expect(options.settingSources).toBeUndefined()
})

test("claudeOptions fill in effort and cwd when base fields are unset", () => {
  const options = buildClaudeOptions(
    agentConfig({ claudeOptions: { effort: "max", cwd: "/elsewhere" } }),
    runSettings(),
  )

  expect(options.effort).toBe("max")
  expect(options.cwd).toBe("/elsewhere")
})

test("env disables background tasks by default and lets callers opt back in", () => {
  const defaults = buildClaudeOptions(agentConfig(), runSettings())
  expect(defaults.env?.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS).toBe("1")
  expect(defaults.env?.PATH).toBe(process.env.PATH)

  const optedIn = buildClaudeOptions(
    agentConfig({ claudeOptions: { env: { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "" } } }),
    runSettings(),
  )
  expect(optedIn.env?.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS).toBe("")
})

test("env always keeps process.env when merged", () => {
  const options = buildClaudeOptions(
    agentConfig({
      env: { SHARED: "agent", AGENT_ONLY: "1" },
      claudeOptions: { env: { SHARED: "claude", CLAUDE_ONLY: "1" } },
    }),
    runSettings(),
  )

  expect(options.env?.PATH).toBe(process.env.PATH)
  expect(options.env?.SHARED).toBe("agent")
  expect(options.env?.AGENT_ONLY).toBe("1")
  expect(options.env?.CLAUDE_ONLY).toBe("1")
})

test("permissions are bypassed by default and left alone when a mode is given", () => {
  const defaults = buildClaudeOptions(agentConfig(), runSettings())
  expect(defaults.permissionMode).toBe("bypassPermissions")
  expect(defaults.allowDangerouslySkipPermissions).toBe(true)

  const explicit = buildClaudeOptions(
    agentConfig({ claudeOptions: { permissionMode: "acceptEdits" } }),
    runSettings(),
  )
  expect(explicit.permissionMode).toBe("acceptEdits")
  expect(explicit.allowDangerouslySkipPermissions).toBeUndefined()
})

test("mcpServers are translated, disabled servers dropped, and config made strict", () => {
  const options = buildClaudeOptions(
    agentConfig({
      mcpServers: {
        local: { enabled: true, command: "docs-mcp", args: ["--x"], tools: ["one"] },
        remote: { enabled: true, type: "http", url: "https://mcp.test", tools: [] },
        off: { enabled: false, command: "unused", tools: [] },
      },
      claudeOptions: { mcpServers: { replaced: { command: "old" } } },
    }),
    runSettings(),
  )

  expect(options.strictMcpConfig).toBe(true)
  expect(options.mcpServers).toEqual({
    local: { type: "stdio", command: "docs-mcp", args: ["--x"], env: undefined },
    remote: { type: "http", url: "https://mcp.test", headers: undefined },
  })
})

test("claudeOptions mcpServers pass through when no base mcpServers are set", () => {
  const mcpServers = { docs: { command: "docs-mcp" } }
  const options = buildClaudeOptions(agentConfig({ claudeOptions: { mcpServers } }), runSettings())

  expect(options.mcpServers).toEqual(mcpServers)
  expect(options.strictMcpConfig).toBeUndefined()
})

test("per-run fields overwrite claudeOptions and the schema drops its $schema URI", () => {
  const abortController = new AbortController()
  const schema = { type: "object" }
  const zodSchema = { $schema: "https://json-schema.org/draft/2020-12/schema", ...schema }
  const options = buildClaudeOptions(
    agentConfig({
      claudeOptions: {
        abortController: new AbortController(),
        includePartialMessages: true,
        outputFormat: { type: "json_schema", schema: { type: "string" } },
      },
    }),
    runSettings({ abortController, outputSchema: zodSchema }),
  )

  expect(options.abortController).toBe(abortController)
  expect(options.includePartialMessages).toBe(false)
  expect(options.outputFormat).toEqual({ type: "json_schema", schema })

  const withoutSchema = buildClaudeOptions(
    agentConfig({ claudeOptions: { outputFormat: { type: "json_schema", schema } } }),
    runSettings(),
  )
  expect(withoutSchema.outputFormat).toBeUndefined()
})
