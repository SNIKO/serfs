import { readdir, readFile } from "node:fs/promises"
import type { FlowRegistry } from "../flows/index.ts"
import { type JobQueue, type JobState, summarizeJobUsage } from "../jobs/index.ts"
import { agentLogPath, jobDir as buildJobDir, flowJobsDir, loadState } from "../state/index.ts"

export interface DashboardDeps {
  registry: FlowRegistry
  queue: JobQueue<unknown>
}

export interface DashboardRequest {
  method: string
  path: string
  query: Record<string, string>
}

export async function handleApi(
  req: DashboardRequest,
  deps: DashboardDeps,
): Promise<Response | null> {
  const { method, path } = req

  if (method === "GET" && path === "/api/flows") {
    return json(deps.registry.list().map((f) => ({ id: f.id, config: f.config })))
  }

  const flowsList = path.match(/^\/api\/flows\/([^/]+)\/jobs$/)
  if (method === "GET" && flowsList) {
    const flowId = flowsList[1]
    if (flowId === undefined) return notFound()
    const statuses = (req.query.status ?? "queued,running").split(",").map((s) => s.trim())
    const limit = Math.min(Number(req.query.limit ?? 50), 200)
    const offset = Number(req.query.offset ?? 0)

    let jobIds: string[]
    try {
      jobIds = await readdir(flowJobsDir(flowId))
    } catch {
      return json([])
    }

    const states = (
      await Promise.all(jobIds.map((jobId) => loadState(buildJobDir(flowId, jobId))))
    ).filter((s): s is JobState => s !== null)

    const page = states
      .filter((s) => statuses.includes(s.status))
      .sort((a, b) => (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt))
      .slice(offset, offset + limit)
      .map((s) => ({
        jobId: s.jobId,
        flowId: s.flowId,
        status: s.status,
        startedAt: s.startedAt,
        totals: summarizeJobUsage(s),
      }))

    return json(page)
  }

  const detail = path.match(/^\/api\/flows\/([^/]+)\/jobs\/([^/]+)$/)
  if (method === "GET" && detail) {
    const [, flowId, jobId] = detail
    if (flowId === undefined || jobId === undefined) return notFound()
    const state = await loadState(buildJobDir(flowId, jobId))
    if (!state) return notFound()
    return json({ ...state, totals: summarizeJobUsage(state) })
  }

  const stop = path.match(/^\/api\/flows\/([^/]+)\/jobs\/([^/]+)\/stop$/)
  if (method === "POST" && stop) {
    const [, flowId, jobId] = stop
    if (flowId === undefined || jobId === undefined) return notFound()
    deps.queue.stop(flowId, jobId)
    return new Response(null, { status: 204 })
  }

  const logRoute = path.match(
    /^\/api\/flows\/([^/]+)\/jobs\/([^/]+)\/runs\/(\d+)\/steps\/([^/]+)\/sessions\/([^/]+)\/log$/,
  )
  if (method === "GET" && logRoute) return readSessionLog(logRoute)
  return null
}

async function readSessionLog(route: RegExpMatchArray): Promise<Response> {
  const [, flowId, jobId, runIdSegment, stepSegment, roleSegment] = route
  if (flowId === undefined || jobId === undefined) return notFound()
  const stepId = decodeLogSegment(stepSegment)
  const role = decodeLogSegment(roleSegment)
  if (stepId === null || role === null) return notFound()
  const state = await loadState(buildJobDir(flowId, jobId))
  if (state === null) return notFound()
  const runId = Number(runIdSegment)
  const run = state.runs[runId]
  const step = run?.steps.find((candidate) => candidate.name === stepId)
  if (step?.kind !== "agent") return notFound()
  const hasSession = step.sessions.some((session) => session.role === role)
  if (!hasSession) return notFound()
  const logPath = agentLogPath({ flowId, jobId, runId, stepId, role })
  try {
    const contents = await readFile(logPath, "utf8")
    return new Response(contents, { headers: { "content-type": "application/x-ndjson" } })
  } catch {
    return notFound()
  }
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } })
}

function notFound(): Response {
  return new Response("not found", { status: 404 })
}

function decodeLogSegment(segment: string | undefined): string | null {
  if (segment === undefined) return null
  try {
    return decodeURIComponent(segment)
  } catch (err) {
    if (err instanceof URIError) return null
    throw err
  }
}
