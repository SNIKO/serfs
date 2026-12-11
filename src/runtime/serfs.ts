import { type DashboardHandle, startDashboard } from "../dashboard/index.ts"
import { createEventBus, type EventBus, type SerfsEvent } from "../events/index.ts"
import { createFlowRegistry, type FlowRegistry, startFlowScheduler } from "../flows/index.ts"
import { createJobQueue, type JobQueue, runJob } from "../jobs/index.ts"
import { recoverInterruptedJobs } from "../state/index.ts"
import { type SerfsConfig, type SerfsConfigInput, validateConfig } from "./config.ts"

export interface Serfs {
  start(): Promise<void>
  stop(): Promise<void>
  on(type: SerfsEvent["type"] | "*", listener: (event: SerfsEvent) => void): () => void
  stopJob(flowId: string, jobId: string): void
}

export interface CreateSerfsArgs extends SerfsConfigInput {}

export function createSerfs(input: CreateSerfsArgs): Serfs {
  const config: SerfsConfig = validateConfig(input)
  const events = createEventBus()
  const registry = createFlowRegistry()
  for (const flow of config.flows) registry.register(flow)

  const queue = createJobQueue<unknown>({ globalLimit: config.maxConcurrentJobs })

  let stopFlows: (() => void)[] = []
  let pumpStopped = false
  let dashboard: DashboardHandle | undefined
  // Only the first start may recover: a later start would see this process's own running jobs.
  let recovery: Promise<void> | undefined

  return {
    async start() {
      recovery ??= recoverAllFlows(config)
      await recovery
      stopFlows = config.flows.map((flow) => startFlowScheduler({ flow, queue, events }))
      pumpStopped = false
      void runJobPump({
        config,
        queue,
        events,
        registry,
        isStopped: () => pumpStopped,
      })
      if (config.dashboard.enabled) {
        dashboard = startDashboard({
          port: config.dashboard.port,
          host: config.dashboard.host,
          registry,
          queue,
          events,
        })
      }
    },

    async stop() {
      pumpStopped = true
      for (const fn of stopFlows) fn()
      stopFlows = []
      if (dashboard) {
        await dashboard.stop()
        dashboard = undefined
      }
    },

    on(type, listener) {
      return events.on(type, listener)
    },

    stopJob(flowId, jobId) {
      queue.stop(flowId, jobId)
    },
  }
}

interface PumpArgs {
  config: SerfsConfig
  queue: JobQueue<unknown>
  events: EventBus
  registry: FlowRegistry
  isStopped: () => boolean
}

async function runJobPump(p: PumpArgs): Promise<void> {
  while (!p.isStopped()) {
    const next = p.queue.next()
    if (!next) {
      await sleep(50)
      continue
    }

    const flow = p.registry.get(next.entry.flowId)
    if (!flow) {
      p.queue.markFinished(next.handle)
      continue
    }

    void (async () => {
      try {
        await runJob({
          flowId: flow.id,
          jobId: next.entry.jobId,
          payload: next.entry.payload,
          workspaceDir: flow.config.workspaceDir ?? process.cwd(),
          events: p.events,
          signal: next.handle.signal,
          run: (payload, ctx) => flow.run(payload, ctx),
        })
      } finally {
        p.queue.markFinished(next.handle)
      }
    })()
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function recoverAllFlows(config: SerfsConfig): Promise<void> {
  await Promise.all(config.flows.map((flow) => recoverInterruptedJobs(flow.id)))
}
