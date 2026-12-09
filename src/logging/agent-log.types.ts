import type { AgentEvent, Message } from "../agents/index.ts"

/** The rendered messages sent to the agent at the start of a turn. */
export interface TurnInputEntry {
  type: "turn.input"
  turn: number
  timestamp: number
  messages: Message[]
}

/** One agent event produced during a turn. */
export interface TurnEventEntry {
  type: "turn.event"
  turn: number
  event: AgentEvent
}

/** The parsed turn output in JSON form. BigInt values are stored as decimal strings. */
export interface TurnOutputEntry {
  type: "turn.output"
  turn: number
  timestamp: number
  output: unknown
}

/** One NDJSON line in an agent session log. */
export type AgentLogEntry = TurnInputEntry | TurnEventEntry | TurnOutputEntry
