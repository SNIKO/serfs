#!/usr/bin/env bash
# Prints the SDK declarations cited in ../report.md, with file:line.
# Run from the repository root after `bun install`. Read-only; no network, no credentials.
# Versions at capture: @openai/codex-sdk 0.174.0, @github/copilot-sdk 1.0.34, @anthropic-ai/claude-agent-sdk 0.3.337
N=node_modules
show() { # file fixed-string [context] [max-lines]
  echo "== $1 : $2"
  out=$(grep -nF -A"${3:-0}" -- "$2" "$N/$1" | head -"${4:-20}")
  if [ -n "$out" ]; then echo "$out"; else echo "NO MATCH"; fi
  echo
}
show @openai/codex-sdk/package.json '"version"'
show @openai/codex-sdk/dist/index.d.ts 'startThread(options'
show @openai/codex-sdk/dist/index.d.ts 'resumeThread(id'
show @openai/codex-sdk/dist/index.d.ts 'get id()'
show @openai/codex-sdk/dist/index.d.ts 'runStreamed(input' 0
show @openai/codex-sdk/dist/index.d.ts 'type StreamedTurn' 2
show @openai/codex-sdk/dist/index.d.ts 'type Usage = ' 10 12
show @openai/codex-sdk/dist/index.d.ts 'type ThreadStartedEvent' 3
show @github/copilot-sdk/package.json '"version": "1.0.34"'
show @github/copilot-sdk/dist/client.d.ts 'createSession(config'
show @github/copilot-sdk/dist/session.d.ts 'on(handler'
show @github/copilot-sdk/dist/session.d.ts 'get sessionId'
show @github/copilot-sdk/dist/session.d.ts 'sendAndWait<TResult>(options: MessageOptions | string' 0 2
show @github/copilot-sdk/dist/session.d.ts '    abort(): Promise<void>'
show @github/copilot-sdk/dist/session.d.ts '    disconnect(): Promise<void>'
show @github/copilot-sdk/dist/generated/session-events.d.ts 'Session event "assistant.usage"'
show @github/copilot-sdk/dist/generated/session-events.d.ts 'Session event "session.usage_info"'
show @github/copilot-sdk/dist/generated/session-events.d.ts 'Session event "session.shutdown"'
show @github/copilot-sdk/dist/types.d.ts 'export interface ResumeSessionConfig'
show @anthropic-ai/claude-agent-sdk/sdk.d.ts '    resume?: string;'
show @anthropic-ai/claude-agent-sdk/sdk.d.ts '    sessionId?: string;'
show @anthropic-ai/claude-agent-sdk/sdk.d.ts '    forkSession?: boolean;'
show @anthropic-ai/claude-agent-sdk/sdk.d.ts '    persistSession?: boolean;'
show @anthropic-ai/claude-agent-sdk/sdk.d.ts 'export declare type ModelUsage' 0 14
show @anthropic-ai/claude-agent-sdk/sdk.d.ts 'export declare type SDKResultSuccess' 0 3
show @anthropic-ai/claude-agent-sdk/sdk.d.ts 'Cumulative estimated cost in USD for this query() call' 0 1
show @anthropic-ai/claude-agent-sdk/sdk.d.ts 'MAIN AGENT LOOP ONLY' 0
show @anthropic-ai/claude-agent-sdk/sdk.d.ts 'Crash/startup-error results may carry zeroed' 0 1
