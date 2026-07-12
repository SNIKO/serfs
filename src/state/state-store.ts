import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { JobState } from "../jobs/job.types.ts"

export async function loadState(jobDirPath: string): Promise<JobState | null> {
  const path = join(jobDirPath, "state.json")
  try {
    const raw = await readFile(path, "utf8")
    return normalizeState(JSON.parse(raw) as JobState)
  } catch (err) {
    if (isNotFound(err)) return null
    throw err
  }
}

const writeQueues = new Map<string, Promise<void>>()

export function saveState(jobDirPath: string, state: JobState): Promise<void> {
  const previous = writeQueues.get(jobDirPath) ?? Promise.resolve()
  const settled = previous.then(
    () => writeStateFile(jobDirPath, state),
    () => writeStateFile(jobDirPath, state),
  )
  const queued = settled.catch(() => undefined)
  writeQueues.set(jobDirPath, queued)
  queued.then(() => {
    if (writeQueues.get(jobDirPath) === queued) writeQueues.delete(jobDirPath)
  })
  return settled
}

async function writeStateFile(jobDirPath: string, state: JobState): Promise<void> {
  await mkdir(jobDirPath, { recursive: true })
  const path = join(jobDirPath, "state.json")
  const tmp = `${path}.tmp`
  await writeFile(tmp, JSON.stringify(state, null, 2), "utf8")
  await rename(tmp, path)
}

function isNotFound(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: string }).code === "ENOENT"
  )
}

interface TokenState {
  input?: number
  output?: number
  totalInput?: number
  cachedInput?: number
  totalOutput?: number
}

function normalizeState(state: JobState): JobState {
  state.totals.tokens = normalizeTokens(state.totals.tokens)

  for (const run of state.runs) {
    for (const step of run.steps) {
      if (step.agent) {
        step.agent.tokens = normalizeTokens(step.agent.tokens)
      }
    }
  }

  return state
}

function normalizeTokens(tokens: TokenState): JobState["totals"]["tokens"] {
  return {
    totalInput: tokens.totalInput ?? tokens.input ?? 0,
    cachedInput: tokens.cachedInput ?? 0,
    totalOutput: tokens.totalOutput ?? tokens.output ?? 0,
  }
}
