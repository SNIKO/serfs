import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { JobState } from "../jobs/job.types.ts"
import { loadState, saveState } from "./state-store.ts"

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "serfs-state-"))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const sample: JobState = {
  jobId: "INC-1",
  flowId: "incidents",
  status: "running",
  startedAt: 1,
  totals: { tokens: { totalInput: 0, cachedInput: 0, totalOutput: 0 } },
  runs: [],
}

test("loadState returns null when state.json does not exist", async () => {
  expect(await loadState(dir)).toBeNull()
})

test("saveState writes state.json that loadState can read", async () => {
  await saveState(dir, sample)
  const loaded = await loadState(dir)
  expect(loaded).toEqual(sample)
})

test("loadState normalizes legacy token names in totals and nested step agents", async () => {
  const legacyState = {
    ...sample,
    totals: { tokens: { input: 120, output: 30 } },
    runs: [
      {
        runId: 0,
        startedAt: 1,
        steps: [
          {
            name: "analyze",
            status: "done",
            agent: {
              provider: "copilot",
              model: "gpt-5",
              tokens: { input: 80, output: 20 },
              toolCalls: 0,
              logPath: "/log",
            },
          },
        ],
      },
    ],
  }
  await writeFile(join(dir, "state.json"), JSON.stringify(legacyState), "utf8")

  const loaded = await loadState(dir)

  expect(loaded?.totals.tokens).toEqual({
    totalInput: 120,
    cachedInput: 0,
    totalOutput: 30,
  })
  expect(loaded?.runs[0].steps[0].agent?.tokens).toEqual({
    totalInput: 80,
    cachedInput: 0,
    totalOutput: 20,
  })
})

test("loadState defaults missing cache data without changing other state properties", async () => {
  const canonicalWithoutCache = {
    ...sample,
    error: "preserve me",
    totals: { tokens: { totalInput: 12, totalOutput: 4 } },
  }
  await writeFile(join(dir, "state.json"), JSON.stringify(canonicalWithoutCache), "utf8")

  const loaded = await loadState(dir)

  expect(loaded?.totals.tokens).toEqual({
    totalInput: 12,
    cachedInput: 0,
    totalOutput: 4,
  })
  expect(loaded?.error).toBe("preserve me")
})

test("loadState propagates malformed JSON errors", async () => {
  await writeFile(join(dir, "state.json"), "{", "utf8")

  await expect(loadState(dir)).rejects.toThrow()
})

test("saveState creates the parent directory if missing", async () => {
  const nested = join(dir, "a", "b")
  await saveState(nested, sample)
  const loaded = await loadState(nested)
  expect(loaded).toEqual(sample)
})

test("saveState does not leave a .tmp file behind on success", async () => {
  await saveState(dir, sample)
  const tmp = join(dir, "state.json.tmp")
  let exists = true
  try {
    await readFile(tmp)
  } catch {
    exists = false
  }
  expect(exists).toBe(false)
})

test("concurrent saveState calls for the same directory all persist without error, ending on the last write", async () => {
  const writes = Array.from({ length: 20 }, (_, i) => ({
    ...sample,
    startedAt: i,
  }))

  await Promise.all(writes.map((state) => saveState(dir, state)))

  const loaded = await loadState(dir)
  expect(loaded).toEqual(writes[writes.length - 1])
})

test("concurrent saveState calls for different directories run independently", async () => {
  const dirA = join(dir, "a")
  const dirB = join(dir, "b")

  await Promise.all([
    saveState(dirA, { ...sample, jobId: "A" }),
    saveState(dirB, { ...sample, jobId: "B" }),
  ])

  expect(await loadState(dirA)).toEqual({ ...sample, jobId: "A" })
  expect(await loadState(dirB)).toEqual({ ...sample, jobId: "B" })
})

test("a failed write does not block subsequent queued writes for the same directory", async () => {
  const badDir = join(dir, "unwritable\0path")

  await expect(saveState(badDir, sample)).rejects.toThrow()
  await saveState(dir, sample)

  expect(await loadState(dir)).toEqual(sample)
})
