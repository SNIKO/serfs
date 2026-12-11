import { expect, test } from "bun:test"
import { homedir } from "node:os"
import { join } from "node:path"
import {
  agentLogPath,
  defaultHomeDir,
  jobDir,
  jobStatePath,
  runDir,
  runLogsDir,
} from "./state-paths.ts"

test("defaultHomeDir returns ~/.serfs", () => {
  expect(defaultHomeDir()).toBe(join(homedir(), ".serfs"))
})

test("jobDir builds {homeDir}/flows/{flowId}/{jobId}", () => {
  expect(jobDir("incidents", "INC-1", "/var/serfs")).toBe(
    join("/var/serfs", "flows", "incidents", "INC-1"),
  )
})

test("jobStatePath ends in state.json", () => {
  expect(jobStatePath("incidents", "INC-1", "/var/serfs")).toBe(
    join("/var/serfs", "flows", "incidents", "INC-1", "state.json"),
  )
})

test("runDir builds runs/{runId}", () => {
  expect(runDir("incidents", "INC-1", 0, "/var/serfs")).toBe(
    join("/var/serfs", "flows", "incidents", "INC-1", "runs", "0"),
  )
})

test("runLogsDir builds runs/{runId}/logs", () => {
  expect(runLogsDir("incidents", "INC-1", 2, "/var/serfs")).toBe(
    join("/var/serfs", "flows", "incidents", "INC-1", "runs", "2", "logs"),
  )
})

test("agentLogPath uses logs/{step}/{role}.log", () => {
  const path = agentLogPath({
    flowId: "incidents",
    jobId: "INC-1",
    runId: 0,
    stepId: "investigate",
    role: "worker",
    homeDir: "/var/serfs",
  })
  expect(path).toBe(
    join(runLogsDir("incidents", "INC-1", 0, "/var/serfs"), "investigate", "worker.log"),
  )
})

test("agentLogPath keeps distinct step and role names distinct on case-insensitive filesystems", () => {
  const logIds = [
    { stepId: "review/1", role: "review:qa" },
    { stepId: "review/1", role: "review_qa" },
    { stepId: "review_1", role: "review_qa" },
    { stepId: "Review_1", role: "review_qa" },
  ]
  const caseInsensitivePaths = new Set<string>()
  for (const logId of logIds) {
    const path = agentLogPath({ ...logId, flowId: "f", jobId: "j", runId: 0, homeDir: "/s" })
    caseInsensitivePaths.add(path.toLowerCase())
  }
  expect(caseInsensitivePaths.size).toBe(logIds.length)
})

test("jobDir encodes filesystem-unsafe id segments", () => {
  expect(jobDir("flow/a", "job:b", "/s")).toBe(join("/s", "flows", "flow%2Fa", "job%3Ab"))
})
