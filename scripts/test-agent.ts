#!/usr/bin/env bun

import { appendFile } from "node:fs/promises"

import { z } from "zod"

import type { Agent, AgentEvent, McpServerConfig, RunHandle } from "../src/agents/index.ts"
import { createAgent } from "../src/agents/index.ts"

type TestProvider = "codex" | "copilot" | "claude"

const LOG_PATH = "agent-events.jsonl"

const QUOTE_SCHEMA = z.object({
  ticker: z.string(),
  price: z.number(),
  currency: z.string(),
  usedMcpTool: z.boolean(),
  note: z.string().nullable(),
})

const MCP_SERVERS: Record<string, McpServerConfig> = {
  yfinance: {
    enabled: true,
    command: "uvx",
    tools: [],
    args: ["--from", "git+https://github.com/Alex2Yang97/yahoo-finance-mcp", "yahoo-finance-mcp"],
  },
}

const AGENT_FACTORIES: Record<TestProvider, () => Agent> = {
  codex: createCodexAgent,
  copilot: createCopilotAgent,
  claude: createClaudeAgent,
}

async function main(): Promise<void> {
  const provider = parseProvider(process.argv[2])
  const agent = AGENT_FACTORIES[provider]()
  await prepareJsonlLog(LOG_PATH)

  try {
    await runProbe(agent)
    await runOutputSchemaTest(agent)
  } finally {
    await agent.close()
  }
}

function parseProvider(value: string | undefined): TestProvider {
  if (value === undefined || value === "codex" || value === "copilot" || value === "claude") {
    return value ?? "codex"
  }
  throw new Error(`Unknown provider "${value}". Use "codex", "copilot" or "claude".`)
}

function createCodexAgent(): Agent {
  return createAgent({
    provider: "codex",
    model: "gpt-5.6-luna",
    mcpServers: MCP_SERVERS,
    codexOptions: {
      sandboxMode: "workspace-write",
      networkAccessEnabled: true,
      modelReasoningEffort: "low",
    },
  })
}

function createCopilotAgent(): Agent {
  return createAgent({
    provider: "copilot",
    model: "gpt-5.6-luna",
    effort: "low",
    mcpServers: MCP_SERVERS,
  })
}

function createClaudeAgent(): Agent {
  return createAgent({
    provider: "claude",
    model: "claude-sonnet-5-5",
    effort: "low",
    mcpServers: MCP_SERVERS,
  })
}

async function runProbe(agent: Agent): Promise<void> {
  printSection(`PROBE (${agent.provider} / ${agent.model})`)
  const handle = agent.run({
    messages: [{ role: "user", content: "What MCP tools and skills do you have?" }],
  })

  const output = await consumeRun(handle)
  printSection("PROBE OUTPUT")
  console.log(output)
}

async function runOutputSchemaTest(agent: Agent): Promise<void> {
  printSection(`OUTPUT SCHEMA (${agent.provider} / ${agent.model})`)
  const handle = agent.run({
    messages: [
      {
        role: "user",
        content:
          "Use the yfinance MCP server to get the latest stock price of MSFT. Set usedMcpTool to true only if you called an MCP tool.",
      },
    ],
    outputSchema: QUOTE_SCHEMA,
  })

  const output = await consumeRun(handle)
  printSection("OUTPUT SCHEMA RESULT")
  console.log(JSON.stringify(output, null, 2))
  console.log(`typeof price: ${typeof output.price}, usedMcpTool: ${output.usedMcpTool}`)
}

async function consumeRun<T>(handle: RunHandle<T>): Promise<T> {
  for await (const event of handle) {
    await logJsonlEvent(LOG_PATH, event)
    printEvent(event)
  }
  return handle.output
}

async function prepareJsonlLog(path: string): Promise<void> {
  await Bun.write(path, "")
}

async function logJsonlEvent(path: string, event: AgentEvent): Promise<void> {
  await appendFile(path, `${JSON.stringify(event)}\n`)
}

function printEvent(event: AgentEvent): void {
  switch (event.type) {
    case "message.delta":
      process.stdout.write(event.data.delta)
      return
    case "message.completed":
      console.log("\n[message.completed]")
      return
    case "reasoning.delta":
      process.stderr.write(event.data.delta)
      return
    case "tool.started":
      console.log(`\n[tool.started] ${event.data.toolType} ${JSON.stringify(event.data.details)}`)
      return
    case "tool.progress":
      process.stdout.write(event.data.message)
      return
    case "tool.completed":
      console.log(`\n[tool.completed] ${event.data.toolType} success=${event.data.success}`)
      return
    case "stats.updated":
      console.log(`\n[stats.updated] ${JSON.stringify(event.data)}`)
      return
    case "error":
      console.error(`\n[error] ${event.data.code}: ${event.data.message}`)
      return
    case "raw":
      console.log(`\n[raw] ${JSON.stringify(event.data)}`)
      return
    default:
      console.log(`\n[event] ${event.type}`)
  }
}

function printSection(title: string): void {
  console.log(`\n=== ${title} ===`)
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`Agent test failed: ${message}`)
  process.exit(1)
})
