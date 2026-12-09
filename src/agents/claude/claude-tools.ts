import type { FileOperation, ToolCompletedData, ToolStartedData } from "../types.ts"

export interface ClaudeToolUse {
  id: string
  name: string
  input: unknown
}

export interface ClaudeToolOutcome {
  text: string
  isError: boolean
  structured: unknown
}

export interface StartedClaudeTool {
  name: string
  started: ToolStartedData
}

type ToolInput = Record<string, unknown>

type StartBuilder = (toolId: string, input: ToolInput) => ToolStartedData | undefined

const START_BUILDERS: Record<string, StartBuilder> = {
  Bash: buildShellStart,
  PowerShell: buildShellStart,
  Edit: (toolId, input) => buildFileStart(toolId, getString(input.file_path), "update"),
  Write: (toolId, input) => buildFileStart(toolId, getString(input.file_path), "update"),
  NotebookEdit: (toolId, input) => buildFileStart(toolId, getString(input.notebook_path), "update"),
  Read: (toolId, input) => buildFileStart(toolId, getString(input.file_path), "view"),
  WebSearch: buildWebSearchStart,
  WebFetch: buildWebFetchStart,
}

export function describeToolStart(
  toolUse: ClaudeToolUse,
  mcpServerKeys: string[],
): ToolStartedData {
  const { id: toolId, name, input } = toolUse
  const mcpName = splitMcpToolName(name, mcpServerKeys)
  if (mcpName) {
    return { toolId, toolType: "mcp", details: { ...mcpName, arguments: input } }
  }

  const builder = START_BUILDERS[name]
  return builder?.(toolId, toRecord(input)) ?? buildOtherStart(toolId, name, input)
}

export function describeToolCompletion(
  tool: StartedClaudeTool,
  outcome: ClaudeToolOutcome,
): ToolCompletedData {
  const { started } = tool
  const { toolId } = started
  const success = !outcome.isError
  const output = outcome.text || undefined
  const errorMessage = outcome.isError ? outcome.text : undefined

  switch (started.toolType) {
    case "shell":
      return {
        toolId,
        success,
        toolType: "shell",
        details: { command: started.details.command, output, exitCode: null },
      }
    case "file":
      return {
        toolId,
        success,
        toolType: "file",
        details: { output, errorMessage, operations: completeFileOperations(tool, outcome) },
      }
    case "mcp":
      return {
        toolId,
        success,
        toolType: "mcp",
        details: { ...started.details, ...buildMcpOutcome(outcome) },
      }
    case "web":
      return {
        toolId,
        success,
        toolType: "web",
        details: { ...started.details, output, errorMessage },
      }
    case "other":
      return { toolId, success, toolType: "other", details: { ...started.details, output } }
  }
}

export function splitMcpToolName(
  toolName: string,
  mcpServerKeys: string[],
): { server: string; tool: string } | undefined {
  if (!toolName.startsWith("mcp__")) {
    return undefined
  }

  const configuredServer = findConfiguredServer(toolName, mcpServerKeys)
  if (configuredServer) {
    return { server: configuredServer, tool: toolName.slice(`mcp__${configuredServer}__`.length) }
  }

  const qualifiedName = toolName.slice("mcp__".length)
  const separatorIndex = qualifiedName.indexOf("__")
  if (separatorIndex <= 0) {
    return undefined
  }
  return {
    server: qualifiedName.slice(0, separatorIndex),
    tool: qualifiedName.slice(separatorIndex + 2),
  }
}

export const normalizeMcpServerKey = (key: string) => key.replace(/[^a-zA-Z0-9_-]/g, "_")

function buildShellStart(toolId: string, input: ToolInput): ToolStartedData | undefined {
  const command = getString(input.command)
  if (command === undefined) {
    return undefined
  }
  return { toolId, toolType: "shell", details: { command } }
}

function buildFileStart(
  toolId: string,
  path: string | undefined,
  kind: FileOperation["kind"],
): ToolStartedData | undefined {
  if (path === undefined) {
    return undefined
  }
  return { toolId, toolType: "file", details: { operations: [{ path, kind }] } }
}

function buildWebSearchStart(toolId: string, input: ToolInput): ToolStartedData | undefined {
  const query = getString(input.query)
  if (query === undefined) {
    return undefined
  }
  return { toolId, toolType: "web", details: { action: "search", query } }
}

function buildWebFetchStart(toolId: string, input: ToolInput): ToolStartedData | undefined {
  const url = getString(input.url)
  if (url === undefined) {
    return undefined
  }
  return { toolId, toolType: "web", details: { action: "open", url } }
}

function buildOtherStart(toolId: string, name: string, input: unknown): ToolStartedData {
  return { toolId, toolType: "other", details: { name, input } }
}

function findConfiguredServer(toolName: string, mcpServerKeys: string[]): string | undefined {
  const normalizedKeys = mcpServerKeys.map(normalizeMcpServerKey)
  const matchingKeys = normalizedKeys.filter((key) => toolName.startsWith(`mcp__${key}__`))
  return matchingKeys.sort((left, right) => right.length - left.length)[0]
}

function completeFileOperations(
  tool: StartedClaudeTool,
  outcome: ClaudeToolOutcome,
): FileOperation[] {
  const { started } = tool
  if (started.toolType !== "file") {
    return []
  }

  const isCreated = tool.name === "Write" && isCreateResult(outcome.structured)
  if (!isCreated) {
    return started.details.operations
  }
  return started.details.operations.map((operation) => ({ ...operation, kind: "add" }))
}

function buildMcpOutcome(outcome: ClaudeToolOutcome) {
  const result = outcome.structured ?? (outcome.text || undefined)
  if (!outcome.isError) {
    return { result }
  }
  return { result, error: { message: outcome.text }, errorMessage: outcome.text }
}

function isCreateResult(structured: unknown): boolean {
  return toRecord(structured).type === "create"
}

function toRecord(value: unknown): ToolInput {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {}
  }
  return Object.fromEntries(Object.entries(value))
}

function getString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}
