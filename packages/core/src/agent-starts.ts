import type { OrganizationId, PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  AgentSchedule,
  SetAgentSchedule,
  type AgentId,
  type StartOutcome,
  type WakeId,
} from '@crawlfoundry/contracts/agents'
import { StopResult } from '@crawlfoundry/contracts/task-work'
import { agentModels, agents, type Database, type Principal, type Tx } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { orderModel, type ModelDesk } from './agent-model-catalog.ts'
import { lastStart, nextStart } from './agent-schedule.ts'
import { roleSpecs } from './agent-roles.ts'
import { digest } from './digest.ts'
import { moduleCommand } from './modules.ts'
import { platformPrice, resolveModel, type ModelGateway } from './providers/agent-models.ts'

// Confirmed schedules (agent_schedule.sql). A person confirms pace and monthly
// limit once. From then on every planned time becomes one approved start with
// its own maximum, through the same admission as a click.

// Agents of many websites share the same hours. Each keeps its own fixed
// minute within this window, so they do not all start at once.
export const spreadMs = 45 * 60_000
const offset = (agent: AgentId, site: WorkspaceId) =>
  Number.parseInt(digest(agent + ':' + site).slice(0, 8), 16) % spreadMs
// A blocked start is checked again while its time is the latest one.
export const retryMs = 30 * 60_000
const closed = new Set<StartOutcome>(['started', 'waiting', 'nothing_to_do', 'stopped'])
// Starts one pass approves. The next pass takes the rest.
const passStarts = 20

export type DueStart = agents.PlannedAgent & { slot: number }
// Only the latest planned time counts. Whatever was missed before it is gone.
export function dueStarts(rows: readonly agents.PlannedAgent[], now: number): DueStart[] {
  return rows
    .flatMap((row) => {
      const shift = offset(row.agentId, row.workspaceId)
      const planned = lastStart(row.pace, now - shift, row.timeZone)
      if (planned === null) return []
      const slot = planned + shift
      if (row.slot !== null && row.slot >= slot && row.outcome && row.checkedAt)
        if (closed.has(row.outcome) || now - row.checkedAt < retryMs) return []
      return [{ ...row, slot }]
    })
    .sort((a, b) => a.slot - b.slot)
}

export type StartStore = {
  planned(own: boolean): Promise<agents.PlannedAgent[]>
  // Decides and records one start in a single transaction.
  start(due: DueStart, at: number, choose: Choose): Promise<StartOutcome>
}
type Candidate = Exclude<agents.StartCandidate, { blocked: StartOutcome }>
type Choice = Pick<agents.BeginStart, 'model' | 'rates' | 'maximumCents'>
// The list of models applies to the operator's own key only.
type Choose = (candidate: Candidate, desk: ModelDesk | null) => Choice | null

export async function decideStart(tx: Tx, due: DueStart, at: number, choose: Choose) {
  const { agentId, workspaceId, slot } = due
  const found = await agents.nextStart(tx, agentId, workspaceId, at)
  const blocked = async (reason: StartOutcome) => {
    await agents.noteStart(tx, { agentId, workspaceId, slot, at }, reason)
    return reason
  }
  if ('blocked' in found) return blocked(found.blocked)
  const listed = !found.own && found.source === 'own_key'
  const choice = choose(found, listed ? await agentModels.runDesk(tx, workspaceId, null) : null)
  if (!choice) return blocked('no_model')
  const { packageId, own } = found
  const reason = await agents.beginStart(tx, { ...due, ...choice, packageId, at })
  return reason ? blocked(reason) : own ? 'waiting' : 'started'
}

// own: agents on the customer's computer. Their start waits there and costs
// nothing here. Otherwise the source decides which models are on offer.
export async function startPass(deps: {
  store: StartStore
  own: boolean
  models?: (source: 'connect' | 'other') => ReturnType<ModelGateway['available']>
  eurPerUsd?: ModelGateway['eurPerUsd']
  clock: () => number
}) {
  const now = deps.clock()
  const outcomes: StartOutcome[] = []
  let started = 0
  for (const due of dueStarts(await deps.store.planned(deps.own), now)) {
    if (started >= passStarts) break
    const outcome = await deps.store.start(due, now, (task, desk) => {
      if (task.own) return { model: null, rates: null, maximumCents: 0 }
      const maximumCents = roleSpecs[due.role].runCents
      const eurPerUsd = deps.eurPerUsd?.()
      if (desk && eurPerUsd) {
        const { agentId, role } = due
        const { model: policy, assignment } = task
        const sale = { eurPerUsd, channel: 'selfhost' as const }
        const picked = orderModel({ desk, sale, role, agentId, policy, assignment })
        if (typeof picked === 'string') return null
        const { price, hash } = picked
        const { model, inputUsdPer1M, outputUsdPer1M } = price
        return { model, rates: { inputUsdPer1M, outputUsdPer1M, price: { price, hash } }, maximumCents }
      }
      const offered = deps.models?.(task.source === 'connect' ? 'connect' : 'other') ?? []
      const available = offered.map((m) => ({
        ...m,
        available: m.available && (task.models?.includes(m.model) ?? true),
      }))
      const choice = resolveModel({
        agentId: due.agentId,
        policy: task.model,
        assignment: task.assignment,
        available,
      })
      // A fixed model that is gone waits for a person instead of a substitute.
      if (!choice || (task.model.policy === 'fixed' && choice.chosenBy === 'fallback')) return null
      const price = platformPrice(choice.model)
      if (!price) return null
      const { inputUsdPer1M, outputUsdPer1M } = price
      return {
        model: choice.model,
        rates: { inputUsdPer1M, outputUsdPer1M },
        maximumCents,
      }
    })
    if (outcome === 'started' || outcome === 'waiting') started++
    outcomes.push(outcome)
  }
  return outcomes
}

// What admission answered for a planned start, in the words of the schedule.
export function refusal(outcome: string): StartOutcome {
  if (outcome === 'paused') return 'off'
  if (
    outcome === 'agent_budget' ||
    outcome === 'site_cap' ||
    outcome === 'limit' ||
    outcome === 'balance' ||
    outcome === 'no_model'
  )
    return outcome
  return 'refused'
}
export type RefuseStart = (wake: WakeId, outcome: StartOutcome, at: number) => Promise<void>

// People ------------------------------------------------------------------------

export function scheduleOf(record: agents.ScheduleRecord, now: number): AgentSchedule {
  const { timeZone, starts, ...rest } = record
  return AgentSchedule.parse({
    ...rest,
    starts: starts.map(({ pace, slot, outcome, checkedAt, packageId, runId, ...s }) => {
      const shift = offset(s.agentId, s.workspaceId)
      const due = dueStarts(
        [{ ...s, role: 'maker', pace, timeZone, slot, outcome, checkedAt }],
        now,
      ).length
      const planned = nextStart(pace, 'active', now - shift, timeZone)
      return {
        ...s,
        nextStartAt: s.blockedBy ? null : due ? now : planned && planned + shift,
        last: slot && outcome && checkedAt && { plannedAt: slot, checkedAt, outcome, packageId, runId },
      }
    }),
  })
}
export async function agentSchedule(tx: Tx, org: OrganizationId) {
  return scheduleOf(await agents.scheduleView(tx, org), Date.now())
}
export async function setAgentSchedule(tx: Tx, org: OrganizationId, raw: SetAgentSchedule) {
  const status = await agents.setSchedule(tx, org, SetAgentSchedule.parse(raw))
  if (status === 'conflict') throw new Fault('conflict')
  if (status === 'spending') throw new Fault('spending_limit')
  return agentSchedule(tx, org)
}

export function stopTask(db: Database, actor: Principal, site: WorkspaceId, task: PackageId) {
  return moduleCommand('agents', db, actor, site, async (tx, s) => {
    const status = await agents.stopTask(tx, s, task)
    if (status === 'not_found') throw new Fault('not_found')
    return StopResult.parse({ workspaceId: s.site, packageId: task, status })
  })
}
