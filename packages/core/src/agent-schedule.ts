import type { ModelPriceProof } from '@crawlfoundry/contracts/agent-model-catalog'
import {
  paceTimes,
  type AgentId,
  type AgentRole,
  type AgentRunId,
  type AgentState,
  type Assignment,
  type ModelPolicy,
  type Pace,
  type Wake,
} from '@crawlfoundry/contracts/agents'
import type { OrganizationId, PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { addDaysYmd, isoWeekday, zonedParts, zonedWallClockToUtcMs } from './automation-schedule.ts'
import { digest } from './digest.ts'
import { uuidFrom } from './agent-tools.ts'

// When agents start (earlier product: agentWebhooks/wake.support.ts). Twice a
// day and daily run on weekdays, every two days on every second calendar day,
// weekly on Mondays. Hours come from the contract and are local to the
// organization. A paused or removed agent has no next start. Wakes go first:
// a wake run in a slot counts as that slot's run.

// Organizations carry no time zone yet. The earlier product ran in CET.
export const agentTimeZone = 'Europe/Berlin'
type Ymd = { year: number; month: number; day: number }
const dayNumber = (d: Ymd) => Date.UTC(d.year, d.month - 1, d.day) / 86_400_000
function onDay(pace: Pace, d: Ymd) {
  if (pace === 'weekly') return isoWeekday(d) === 1
  if (pace === 'every_2_days') return dayNumber(d) % 2 === 0
  return isoWeekday(d) <= 5
}
function slots(pace: Pace, d: Ymd, timeZone: string) {
  return onDay(pace, d)
    ? paceTimes[pace].hours.map((hour) => zonedWallClockToUtcMs(d, { hour, minute: 0 }, timeZone))
    : []
}
function localDay(at: number, timeZone: string): Ymd {
  const p = zonedParts(at, timeZone)
  return { year: p.year, month: p.month, day: p.day }
}

// The first start strictly after the given time.
export function nextStart(pace: Pace, state: AgentState, after: number, timeZone = agentTimeZone) {
  if (state !== 'active') return null
  const today = localDay(after, timeZone)
  for (let offset = 0; offset <= 8; offset++) {
    const found = slots(pace, addDaysYmd(today, offset), timeZone).find((slot) => slot > after)
    if (found !== undefined) return found
  }
  return null
}
// The latest start at or before the given time.
export function lastStart(pace: Pace, at: number, timeZone = agentTimeZone) {
  const today = localDay(at, timeZone)
  for (let offset = 0; offset <= 8; offset++) {
    const found = slots(pace, addDaysYmd(today, -offset), timeZone)
      .filter((slot) => slot <= at)
      .at(-1)
    if (found !== undefined) return found
  }
  return null
}

export type ScheduledAgent = {
  agentId: AgentId
  organizationId: OrganizationId
  workspaceId: WorkspaceId
  role: AgentRole
  pace: Pace
  // Scheduled platform runs only. A wake does not use up a slot.
  lastRunAt: number | null
  // Any run, wakes included.
  lastAnyRunAt?: number | null | undefined
  model?: ModelPolicy | undefined
  // The organization's time zone. Missing means Europe/Berlin.
  timeZone?: string | undefined
}
export type OpenWake = Wake & {
  expiresAt?: number | null | undefined
  legacyModel?: string | undefined
  approved?: ModelPriceProof | undefined
  workspaceId: WorkspaceId
  model?: ModelPolicy | null | undefined
  assignment?: Assignment | null | undefined
  briefVersion?: number | null | undefined
}
export type PlannedRun = {
  runId: AgentRunId
  request: string
  agentId: AgentId
  workspaceId: WorkspaceId
  packageId: PackageId | null
  wake: OpenWake | null
  slot: number | null
  model: ModelPolicy
  assignment: Assignment | null
  briefVersion: number | null
}
// A run admitted this recently may still hold its lease (10 minutes). The
// slot waits for it instead of running the same agent twice at once.
export const busyMs = 15 * 60_000
const key = (parts: unknown[]) => uuidFrom(digest(JSON.stringify(['cf/agent-run/v1', ...parts])))
// Stable identities: a second worker or a retried tick admits the same run.
export function runIdentity(parts: unknown[]) {
  const request = key(parts)
  return { request, runId: key(['run', request]) as AgentRunId }
}

// Wakes first in the order they were requested, then the agents whose latest
// slot has no scheduled run yet. An agent woken in this tick or busy with a
// recent run takes its slot in a later tick.
export function planTick(input: {
  wakes: readonly OpenWake[]
  schedule: readonly ScheduledAgent[]
  now: number
}): PlannedRun[] {
  const policies = new Map(input.schedule.map((a) => [a.agentId, a.model]))
  const runs: PlannedRun[] = []
  const woken = new Set<string>()
  for (const wake of [...input.wakes].sort((a, b) => a.requestedAt - b.requestedAt)) {
    woken.add(wake.targetAgent + ':' + wake.workspaceId)
    runs.push({
      ...runIdentity(['wake', wake.wakeId]),
      agentId: wake.targetAgent,
      workspaceId: wake.workspaceId,
      packageId: wake.packageId,
      wake,
      slot: null,
      model: wake.model ?? policies.get(wake.targetAgent) ?? { policy: 'auto' },
      assignment: wake.assignment ?? null,
      briefVersion: wake.briefVersion ?? null,
    })
  }
  for (const agent of input.schedule) {
    if (woken.has(agent.agentId + ':' + agent.workspaceId)) continue
    if (agent.lastAnyRunAt != null && input.now - agent.lastAnyRunAt < busyMs) continue
    const slot = lastStart(agent.pace, input.now, agent.timeZone ?? agentTimeZone)
    if (slot === null || (agent.lastRunAt !== null && agent.lastRunAt >= slot)) continue
    runs.push({
      ...runIdentity(['schedule', agent.agentId, agent.workspaceId, slot]),
      agentId: agent.agentId,
      workspaceId: agent.workspaceId,
      packageId: null,
      wake: null,
      slot,
      model: agent.model ?? { policy: 'auto' },
      assignment: null,
      briefVersion: null,
    })
  }
  return runs
}
