import { expect, test } from "bun:test"
import type {
  ModelUsage,
  SDKAssistantMessage,
  SDKMessage,
  SDKPartialAssistantMessage,
  SDKResultMessage,
  SDKResultSuccess,
  SDKToolProgressMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk"

import type { AgentEvent } from "../types.ts"
import {
  createRunState,
  mapClaudeMessage,
  type RunState,
  selectOutputSource,
} from "./claude-events.ts"

type AssistantBlock = SDKAssistantMessage["message"]["content"][number]

type UserContent = SDKUserMessage["message"]["content"]

const UUID = "00000000-0000-0000-0000-000000000000"

function assistant(blocks: AssistantBlock[], parentToolUseId: string | null = null): SDKMessage {
  return {
    type: "assistant",
    uuid: UUID,
    session_id: "session",
    parent_tool_use_id: parentToolUseId,
    message: {
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "claude-sonnet-5",
      content: blocks,
      container: null,
      diagnostics: null,
      stop_details: null,
      stop_reason: null,
      stop_sequence: null,
      context_management: null,
      usage: {
        input_tokens: 0,
        output_tokens: 0,
        speed: null,
        iterations: null,
        service_tier: null,
        inference_geo: null,
        cache_creation: null,
        fallback_credit: null,
        server_tool_use: null,
        output_tokens_details: null,
        cache_read_input_tokens: null,
        cache_creation_input_tokens: null,
      },
    },
  }
}

function user(
  content: UserContent,
  toolUseResult?: unknown,
  parent: string | null = null,
): SDKMessage {
  return {
    type: "user",
    parent_tool_use_id: parent,
    tool_use_result: toolUseResult,
    message: { role: "user", content },
  }
}

function toolUse(id: string, name: string, input: unknown): AssistantBlock {
  return { type: "tool_use", id, name, input }
}

function toolResult(toolUseId: string, content: string, isError = false): UserContent {
  return [{ type: "tool_result", tool_use_id: toolUseId, content, is_error: isError }]
}

function streamEvent(event: SDKPartialAssistantMessage["event"]): SDKMessage {
  return {
    type: "stream_event",
    event,
    parent_tool_use_id: null,
    uuid: UUID,
    session_id: "session",
  }
}

function toolProgress(toolUseId: string, seconds: number): SDKToolProgressMessage {
  return {
    type: "tool_progress",
    tool_use_id: toolUseId,
    tool_name: "Bash",
    parent_tool_use_id: null,
    elapsed_time_seconds: seconds,
    uuid: UUID,
    session_id: "session",
  }
}

function modelUsage(overrides: Partial<ModelUsage> = {}): ModelUsage {
  return {
    inputTokens: 10,
    outputTokens: 20,
    cacheReadInputTokens: 30,
    cacheCreationInputTokens: 40,
    webSearchRequests: 0,
    costUSD: 0.01,
    contextWindow: 200000,
    maxOutputTokens: 32000,
    ...overrides,
  }
}

test("subtracts the prior turn's cumulative usage and reports raw counters after a reset", () => {
  const first = createRunState()
  mapClaudeMessage(successResult(), first)
  const second = createRunState([], first.cumulativeUsage)
  mapClaudeMessage(
    successResult({
      total_cost_usd: 0.75,
      modelUsage: { model: modelUsage({ inputTokens: 15, outputTokens: 24 }) },
    }),
    second,
  )
  expect(second.stats.tokens).toEqual({ totalInput: 5, cachedInput: 0, totalOutput: 4 })
  expect(second.stats.costUsd).toBe(0.25)
  expect(second.stats.context).toEqual({ contextSize: 200000 })

  const reset = createRunState([], second.cumulativeUsage)
  mapClaudeMessage(successResult({ total_cost_usd: 1 }), reset)
  expect(reset.stats.tokens).toEqual({ totalInput: 80, cachedInput: 30, totalOutput: 20 })
  expect(reset.stats.costUsd).toBe(1)
})

function successResult(overrides: Partial<SDKResultSuccess> = {}): SDKResultMessage {
  return {
    type: "result",
    subtype: "success",
    result: "final answer",
    is_error: false,
    duration_ms: 1,
    duration_api_ms: 1,
    num_turns: 1,
    stop_reason: null,
    total_cost_usd: 0.5,
    usage: {
      input_tokens: 0,
      output_tokens: 0,
      speed: "standard",
      iterations: [],
      service_tier: "standard",
      inference_geo: "",
      fallback_credit: null,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
      output_tokens_details: { thinking_tokens: 0 },
      server_tool_use: { web_fetch_requests: 0, web_search_requests: 0 },
      cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 },
    },
    modelUsage: { "claude-sonnet-5": modelUsage() },
    permission_denials: [],
    uuid: UUID,
    session_id: "session",
    ...overrides,
  }
}

function errorResult(errors: string[]): SDKResultMessage {
  const { usage, modelUsage: usageByModel } = successResult()
  return {
    type: "result",
    subtype: "error_max_turns",
    is_error: true,
    errors,
    usage,
    modelUsage: usageByModel,
    duration_ms: 1,
    duration_api_ms: 1,
    num_turns: 1,
    stop_reason: null,
    total_cost_usd: 0.5,
    permission_denials: [],
    uuid: UUID,
    session_id: "session",
  }
}

function mapAll(messages: SDKMessage[], state: RunState = createRunState()): AgentEvent[] {
  return messages.flatMap((message) => mapClaudeMessage(message, state))
}

function eventsOfType<K extends AgentEvent["type"]>(events: AgentEvent[], type: K) {
  return events.filter((event): event is Extract<AgentEvent, { type: K }> => event.type === type)
}

test("maps assistant text to message.completed and keeps the result as output", () => {
  const state = createRunState()
  const events = mapAll(
    [assistant([{ type: "text", text: "hi", citations: null }]), successResult()],
    state,
  )

  expect(eventsOfType(events, "message.completed")[0]?.data).toEqual({
    messageId: "msg_1",
    content: "hi",
  })
  expect(selectOutputSource(state, { hasOutputSchema: false })).toBe("final answer")
})

test("falls back to the last assistant text when the result text is empty", () => {
  const state = createRunState()
  mapAll(
    [
      assistant([{ type: "text", text: "fallback", citations: null }]),
      successResult({ result: "" }),
    ],
    state,
  )

  expect(selectOutputSource(state, { hasOutputSchema: false })).toBe("fallback")
})

test("maps streaming text and thinking deltas using the message_start id", () => {
  const { usage } = assistantMessageBody()
  const events = mapAll([
    streamEvent({
      type: "message_start",
      message: { ...assistantMessageBody(), id: "msg_stream", usage },
    }),
    streamEvent({
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: "He" },
    }),
    streamEvent({
      type: "content_block_delta",
      index: 1,
      delta: { type: "thinking_delta", thinking: "hmm", estimated_tokens: 1 },
    }),
  ])

  expect(eventsOfType(events, "message.delta")[0]?.data).toEqual({
    messageId: "msg_stream",
    delta: "He",
  })
  expect(eventsOfType(events, "reasoning.delta")[0]?.data).toEqual({ delta: "hmm" })
})

test("maps thinking blocks to reasoning.completed", () => {
  const events = mapAll([assistant([{ type: "thinking", thinking: "plan", signature: "sig" }])])

  expect(eventsOfType(events, "reasoning.completed")[0]?.data).toEqual({ content: "plan" })
})

test("maps a shell tool through start, progress and completion", () => {
  const events = mapAll([
    assistant([toolUse("t1", "Bash", { command: "ls" })]),
    toolProgress("t1", 3),
    user(toolResult("t1", "file.txt")),
  ])

  expect(events.map((event) => event.type)).toEqual([
    "tool.started",
    "stats.updated",
    "tool.progress",
    "tool.completed",
  ])
  expect(eventsOfType(events, "tool.started")[0]?.data).toEqual({
    toolId: "t1",
    toolType: "shell",
    details: { command: "ls" },
  })
  expect(eventsOfType(events, "tool.progress")[0]?.data.message).toBe("Bash running 3s")
  expect(eventsOfType(events, "tool.completed")[0]?.data).toEqual({
    toolId: "t1",
    toolType: "shell",
    success: true,
    details: { command: "ls", output: "file.txt", exitCode: null },
  })
})

test("maps file tools, marking a created Write as add", () => {
  const events = mapAll([
    assistant([
      toolUse("w1", "Write", { file_path: "/a.ts", content: "x" }),
      toolUse("r1", "Read", { file_path: "/b.ts" }),
    ]),
    user(toolResult("w1", "ok"), { type: "create", filePath: "/a.ts", content: "x" }),
    user(toolResult("r1", "contents")),
  ])

  const completed = eventsOfType(events, "tool.completed").map((event) => event.data)
  expect(completed[0]).toMatchObject({
    toolType: "file",
    details: { operations: [{ path: "/a.ts", kind: "add" }] },
  })
  expect(completed[1]).toMatchObject({
    toolType: "file",
    details: { operations: [{ path: "/b.ts", kind: "view" }] },
  })
})

test("maps web tools and falls back to other for unknown tools or missing fields", () => {
  const events = mapAll([
    assistant([
      toolUse("s1", "WebSearch", { query: "bun" }),
      toolUse("f1", "WebFetch", { url: "https://bun.sh" }),
      toolUse("g1", "Grep", { pattern: "x" }),
      toolUse("b1", "Bash", {}),
    ]),
  ])

  const started = eventsOfType(events, "tool.started").map((event) => event.data)
  expect(started[0]).toMatchObject({ toolType: "web", details: { action: "search", query: "bun" } })
  expect(started[1]).toMatchObject({
    toolType: "web",
    details: { action: "open", url: "https://bun.sh" },
  })
  expect(started[2]).toMatchObject({
    toolType: "other",
    details: { name: "Grep", input: { pattern: "x" } },
  })
  expect(started[3]).toMatchObject({ toolType: "other", details: { name: "Bash" } })
})

test("maps tool errors to unsuccessful completion", () => {
  const events = mapAll([
    assistant([toolUse("t1", "Bash", { command: "false" })]),
    user(toolResult("t1", "exit 1", true)),
  ])

  expect(eventsOfType(events, "tool.completed")[0]?.data.success).toBe(false)
})

test("splits MCP names using the longest configured server key", () => {
  const state = createRunState(["my.docs", "my"])
  const events = mapAll(
    [
      assistant([
        toolUse("m1", "mcp__my_docs__search__deep", { q: "x" }),
        toolUse("m2", "mcp__other__lookup", {}),
      ]),
      user(toolResult("m1", "failed", true)),
    ],
    state,
  )

  const started = eventsOfType(events, "tool.started").map((event) => event.data)
  expect(started[0]).toMatchObject({
    toolType: "mcp",
    details: { server: "my_docs", tool: "search__deep", arguments: { q: "x" } },
  })
  expect(started[1]).toMatchObject({
    toolType: "mcp",
    details: { server: "other", tool: "lookup" },
  })
  expect(eventsOfType(events, "tool.completed")[0]?.data).toMatchObject({
    success: false,
    details: { errorMessage: "failed", error: { message: "failed" } },
  })
})

test("subagent messages produce tool events only", () => {
  const state = createRunState()
  const events = mapAll(
    [
      assistant(
        [{ type: "text", text: "sub text", citations: null }, toolUse("s1", "Grep", {})],
        "parent",
      ),
      user(toolResult("s1", "found"), undefined, "parent"),
    ],
    state,
  )

  expect(events.map((event) => event.type)).toEqual([
    "tool.started",
    "stats.updated",
    "tool.completed",
  ])
  expect(state.lastAssistantText).toBe("")
})

test("ignores tool results for unknown or completed tools", () => {
  const events = mapAll([
    assistant([toolUse("t1", "Grep", {})]),
    user(toolResult("t1", "a")),
    user(toolResult("t1", "b")),
    user(toolResult("unknown", "c")),
  ])

  expect(eventsOfType(events, "tool.completed")).toHaveLength(1)
})

test("assigns cumulative result stats instead of adding them", () => {
  const state = createRunState()
  mapAll([successResult()], state)
  const events = mapAll(
    [
      successResult({
        total_cost_usd: 0.75,
        modelUsage: {
          main: modelUsage({ thinkingTokens: 5 }),
          helper: modelUsage({ contextWindow: 1000000 }),
        },
      }),
    ],
    state,
  )

  expect(eventsOfType(events, "stats.updated")[0]?.data).toEqual({
    tokens: { totalInput: 160, cachedInput: 60, totalOutput: 40, reasoningOutput: 5 },
    costUsd: 0.75,
    context: { contextSize: 1000000 },
  })
})

test("maps error results to stats then a provider error", () => {
  const state = createRunState()
  const events = mapAll([errorResult(["too many", "turns"])], state)

  expect(events.map((event) => event.type)).toEqual(["stats.updated", "error"])
  expect(eventsOfType(events, "error")[0]?.data).toEqual({
    code: "PROVIDER_ERROR",
    message: "too many; turns",
    recoverable: false,
  })
  expect(state.errorMessage).toBe("too many; turns")
  expect(mapAll([errorResult([])])).toContainEqual(
    expect.objectContaining({ data: expect.objectContaining({ message: "error_max_turns" }) }),
  )
})

test("maps a successful result flagged is_error to a provider error", () => {
  const state = createRunState()
  const events = mapAll([successResult({ is_error: true, result: "API Error: 401" })], state)

  expect(eventsOfType(events, "error")[0]?.data.message).toBe("API Error: 401")
  expect(state.errorMessage).toBe("API Error: 401")
})

test("prefers structured_output over the result text when a schema is set", () => {
  const state = createRunState()
  mapAll([successResult({ result: "text", structured_output: { ok: true } })], state)

  expect(selectOutputSource(state, { hasOutputSchema: true })).toBe('{"ok":true}')
  expect(selectOutputSource(state, { hasOutputSchema: false })).toBe("text")
})

function assistantMessageBody(): SDKAssistantMessage["message"] {
  const message = assistant([])
  if (message.type !== "assistant") {
    throw new Error("Expected an assistant message")
  }
  return message.message
}

test("skips empty streaming deltas, as sent when thinking display is omitted", () => {
  const events = mapAll([
    streamEvent({
      type: "content_block_delta",
      index: 0,
      delta: { type: "thinking_delta", thinking: "", estimated_tokens: 50 },
    }),
    streamEvent({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "" } }),
  ])

  expect(events).toEqual([])
})

test("maps the Windows PowerShell tool as a shell tool", () => {
  const events = mapAll([assistant([toolUse("p1", "PowerShell", { command: "echo hi" })])])

  expect(eventsOfType(events, "tool.started")[0]?.data).toEqual({
    toolId: "p1",
    toolType: "shell",
    details: { command: "echo hi" },
  })
})

test("uses the last result when a background subagent triggers a second turn", () => {
  const state = createRunState()
  mapAll(
    [
      successResult({ result: "still running", total_cost_usd: 0.1 }),
      successResult({ result: "subagent said hi", total_cost_usd: 0.2 }),
    ],
    state,
  )

  expect(selectOutputSource(state, { hasOutputSchema: false })).toBe("subagent said hi")
  expect(state.stats.costUsd).toBe(0.2)
})
