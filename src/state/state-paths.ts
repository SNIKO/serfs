import { homedir } from "node:os"
import { join } from "node:path"

interface AgentLogPathOptions {
  flowId: string
  jobId: string
  runId: number
  stepId: string
  role: string
  homeDir?: string
}

const WINDOWS_DEVICE_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/

let testHomeDir: string | undefined

export function defaultHomeDir(): string {
  if (testHomeDir !== undefined) return testHomeDir
  return join(homedir(), ".serfs")
}

export function setHomeDirForTest(homeDir?: string): void {
  testHomeDir = homeDir
}

export function flowJobsDir(flowId: string, homeDir = defaultHomeDir()): string {
  return join(homeDir, "flows", pathSegment(flowId))
}

export function jobDir(flowId: string, jobId: string, homeDir = defaultHomeDir()): string {
  return join(homeDir, "flows", pathSegment(flowId), pathSegment(jobId))
}

export function jobStatePath(flowId: string, jobId: string, homeDir = defaultHomeDir()): string {
  return join(jobDir(flowId, jobId, homeDir), "state.json")
}

export function runDir(
  flowId: string,
  jobId: string,
  runId: number,
  homeDir = defaultHomeDir(),
): string {
  return join(jobDir(flowId, jobId, homeDir), "runs", String(runId))
}

export function runLogsDir(
  flowId: string,
  jobId: string,
  runId: number,
  homeDir = defaultHomeDir(),
): string {
  return join(runDir(flowId, jobId, runId, homeDir), "logs")
}

export function agentLogPath(options: AgentLogPathOptions): string {
  const { flowId, jobId, runId, stepId, role, homeDir } = options
  const logsDirectory = runLogsDir(flowId, jobId, runId, homeDir)
  const stepDirectory = encodeLogPathSegment(stepId)
  const fileName = `${encodeLogPathSegment(role)}.log`
  return join(logsDirectory, stepDirectory, fileName)
}

function pathSegment(part: string): string {
  return encodeURIComponent(part)
}

function encodeLogPathSegment(segment: string): string {
  // Escape uppercase letters so Windows preserves case-sensitive step and role identities.
  const encodedSegment = segment.replace(/[^a-z0-9_-]/g, escapeLogPathCharacter)
  const isReservedName = WINDOWS_DEVICE_NAME.test(encodedSegment)
  if (encodedSegment === "" || isReservedName) return `%${encodedSegment}`
  return encodedSegment
}

function escapeLogPathCharacter(character: string): string {
  const characterCode = character.charCodeAt(0)
  const hexCode = characterCode.toString(16)
  return `%${hexCode.padStart(4, "0")}`
}
