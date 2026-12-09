import { createWriteStream, type WriteStream } from "node:fs"
import { mkdir } from "node:fs/promises"
import { dirname } from "node:path"
import type { AgentLogEntry } from "./agent-log.types.ts"

export type AgentLog = WriteStream

export async function createAgentLog(filePath: string): Promise<AgentLog> {
  await mkdir(dirname(filePath), { recursive: true })
  return createWriteStream(filePath, { flags: "a" })
}

export async function writeAgentLog(log: AgentLog, entry: AgentLogEntry): Promise<void> {
  if (log.writableEnded) return
  const line = serializeLogEntry(entry)
  if (line === null) return
  await new Promise<void>((resolve) => {
    log.write(`${line}\n`, (err) => {
      if (err) console.error("[serfs] agent log write failed:", err)
      resolve()
    })
  })
}

export async function closeAgentLog(log: AgentLog): Promise<void> {
  if (log.writableEnded) return
  await new Promise<void>((resolve) => {
    log.end(resolve)
  })
}

function serializeLogEntry(entry: AgentLogEntry): string | null {
  try {
    return JSON.stringify(entry, convertBigIntToDecimal)
  } catch (err) {
    console.error("[serfs] agent log entry could not be serialized:", err)
    return null
  }
}

function convertBigIntToDecimal(_key: string, value: unknown): unknown {
  if (typeof value === "bigint") return value.toString()
  return value
}
