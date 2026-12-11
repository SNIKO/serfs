import { afterEach, beforeEach, expect, spyOn, test } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { closeAgentLog, createAgentLog, writeAgentLog } from "./agent-log.ts"
import type { AgentLogEntry } from "./agent-log.types.ts"

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "serfs-log-"))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const entry: AgentLogEntry = {
  type: "turn.event",
  turn: 1,
  event: { type: "message.delta", timestamp: 1, data: { messageId: "m1", delta: "hi" } },
}

test("writes one JSON object per entry, separated by newlines", async () => {
  const log = await createAgentLog(join(dir, "logs", "step-p-m.log"))
  await writeAgentLog(log, entry)
  await writeAgentLog(log, { ...entry, turn: 2 })
  await closeAgentLog(log)

  const contents = await readFile(join(dir, "logs", "step-p-m.log"), "utf8")
  const lines = contents.trim().split("\n")
  const entries = lines.map((line) => JSON.parse(line))
  expect(entries).toEqual([entry, { ...entry, turn: 2 }])
})

test("creates the parent directory if missing", async () => {
  const log = await createAgentLog(join(dir, "deep", "nested", "f.log"))
  await writeAgentLog(log, entry)
  await closeAgentLog(log)

  const exists = await readFile(join(dir, "deep", "nested", "f.log"), "utf8")
  expect(exists.trim().length).toBeGreaterThan(0)
})

test("a serialization failure leaves the log writable", async () => {
  const path = join(dir, "output.log")
  const log = await createAgentLog(path)
  const output: { self?: unknown } = {}
  output.self = output
  const reportError = spyOn(console, "error").mockImplementation(() => {})
  try {
    await writeAgentLog(log, { type: "turn.output", turn: 1, timestamp: 1, output })
    expect(reportError).toHaveBeenCalledTimes(1)
    await writeAgentLog(log, entry)
  } finally {
    reportError.mockRestore()
    await closeAgentLog(log)
  }
  expect(await readFile(path, "utf8")).toBe(`${JSON.stringify(entry)}\n`)
})

test("write does not throw after close (no-op)", async () => {
  const log = await createAgentLog(join(dir, "f.log"))
  await closeAgentLog(log)
  await writeAgentLog(log, entry)
  // no exception = pass
})
