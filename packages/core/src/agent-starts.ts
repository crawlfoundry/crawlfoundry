import type { AgentStartReason } from '@crawlfoundry/contracts/reasons'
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
import type { PlatformCatalog } from '@crawlfoundry/contracts/agent-model-catalog'
import type { ConnectAgents } from './agent-connect.ts'
import { platformOrder, publishCatalog, readOffer } from './platform-catalog.ts'
import { modelBlock, orderModel, type ModelDesk } from './agent-model-catalog.ts'
import { lastStart, nextStart } from './agent-schedule.ts'
import { roleSpecs } from './agent-roles.ts'
import { digest } from './digest.ts'
import { logError, logEvent } from './log.ts'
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

export function cloudOrder(
  desk: ModelDesk,
  eurPerUsd: string,
  input: Parameters<typeof platformOrder>[3],
  confirmed?: Parameters<typeof platformOrder>[4],
) {
  const catalog = publishCatalog(desk.catalog, eurPerUsd, 'cloud', desk.rules)
  return platformOrder(desk, catalog, 'cloud', input, confirmed)
}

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
type Source = Awaited<ReturnType<typeof agentModels.runSource>>
type Choose = (
  candidate: Candidate,
  desk: Source,
) => Choice | 'payer' | { reason: AgentStartReason } | null

export function startReason(outcome: StartOutcome | null, connect = false): AgentStartReason | null {
  if (!outcome || outcome === 'started') return null
  if (outcome === 'limit') return 'key_limit'
  if (outcome === 'balance') return connect ? 'connect_balance' : 'wallet_balance'
  return outcome
}

export function admissionReason(result: string): AgentStartReason {
  switch (result) {
    case 'limit':
      return 'organization_limit'
    case 'paused':
      return 'paused'
    case 'not_found':
      return 'task_removed'
    case 'disabled':
      return 'payer'
    case 'conflict':
      return 'preview_outdated'
    default:
      return startReason(refusal(result)) ?? 'refused'
  }
}

export async function decideStart(tx: Tx, due: DueStart, at: number, choose: Choose) {
  const { agentId, workspaceId, slot } = due
  const found = await agents.nextStart(tx, agentId, workspaceId, at)
  const blocked = async (reason: StartOutcome, detail?: AgentStartReason) => {
    await agents.noteStart(tx, { agentId, workspaceId, slot, at }, reason, detail)
    return reason
  }
  if ('blocked' in found) return blocked(found.blocked)
  const desk = found.own ? null : await agentModels.runSource(tx, workspaceId, null)
  const choice = choose(found, desk)
  if (!choice || choice === 'payer') return blocked(choice ?? 'no_model')
  if ('reason' in choice)
    return blocked(choice.reason === 'relay_unavailable' ? 'refused' : 'no_model', choice.reason)
  const { packageId, own } = found
  const reason = await agents.beginStart(tx, { ...due, ...choice, packageId, at })
  return reason
    ? blocked(reason, startReason(reason, found.source === 'connect') ?? undefined)
    : own
      ? 'waiting'
      : 'started'
}

// own: agents on the customer's computer. Their start waits there and costs
// nothing here. Otherwise the source decides which models are on offer.
export async function startPass(deps: {
  store: StartStore
  own: boolean
  models?: (source: 'connect' | 'other') => ReturnType<ModelGateway['available']>
  eurPerUsd?: ModelGateway['eurPerUsd']
  connect?: Pick<ConnectAgents, 'grantId' | 'catalog'> | undefined
  clock: () => number
}) {
  const now = deps.clock()
  const outcomes: StartOutcome[] = []
  let started = 0
  let waiting = false
  const planned = dueStarts(await deps.store.planned(deps.own), now)
  // Ask the relay before the first start, because a start locks its agent and website.
  const { connect } = deps
  const relay =
    connect && planned.length
      ? await readOffer(connect.catalog, connect.grantId).catch((error: unknown) =>
          error instanceof Fault && error.code === 'forbidden' ? 'refused' : 'silent',
        )
      : null
  const start = (due: DueStart) =>
    deps.store.start(due, now, (task, desk) => {
      if (task.own) return { model: null, rates: null, maximumCents: 0 }
      const maximumCents = roleSpecs[due.role].runCents
      const eurPerUsd = deps.eurPerUsd?.()
      if (task.source === 'own_key') {
        if (!eurPerUsd) return { reason: 'rate_missing' }
        if (!desk || 'connectGrant' in desk) return { reason: 'catalog_missing' }
        const { agentId, role } = due
        const { model: policy, assignment } = task
        const sale = { eurPerUsd, channel: 'selfhost' as const }
        const picked = orderModel({ desk, sale, role, agentId, policy, assignment })
        if (typeof picked === 'string') return { reason: modelBlock(desk, sale, policy, role, picked) }
        const { price, hash } = picked
        const { model, inputUsdPer1M, outputUsdPer1M } = price
        return { model, rates: { inputUsdPer1M, outputUsdPer1M, price: { price, hash } }, maximumCents }
      }
      const channel = task.source
      if (channel !== 'connect' && channel !== 'cloud') return null
      let offer: PlatformCatalog | null = null
      if (desk && 'connectGrant' in desk) {
        if (channel !== 'connect' || !connect || desk.connectGrant !== connect.grantId) return null
        if (relay === 'silent') {
          waiting = true
          return { reason: 'relay_unavailable' }
        }
        if (relay === 'refused') return 'payer'
        offer = relay
      } else {
        if (channel !== 'cloud' || (desk && !eurPerUsd)) return null
      }
      if (desk && (offer || channel === 'cloud')) {
        const input = {
          agentId: due.agentId,
          role: due.role,
          policy: task.model,
          assignment: task.assignment,
        }
        const proof = offer
          ? platformOrder(desk, offer, channel, input)
          : !('connectGrant' in desk) && eurPerUsd && cloudOrder(desk, eurPerUsd, input)
        if (!proof || (task.models && !task.models.includes(proof.price.model))) return null
        const { model, inputUsdPer1M, outputUsdPer1M } = proof.price
        return { model, rates: { inputUsdPer1M, outputUsdPer1M, price: proof }, maximumCents }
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
  for (const due of planned) {
    if (started >= passStarts) break
    try {
      const outcome = await start(due)
      if (outcome === 'started' || outcome === 'waiting') started++
      outcomes.push(outcome)
    } catch (error) {
      logError('agents.schedule_failed', error, { workspaceId: due.workspaceId })
    }
  }
  if (waiting) logEvent('warn', 'agents.relay_silent')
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
export type RefuseStart = (
  wake: WakeId,
  outcome: StartOutcome,
  at: number,
  reason: AgentStartReason,
) => Promise<void>

// People ------------------------------------------------------------------------

export function scheduleOf(record: agents.ScheduleRecord, now: number): AgentSchedule {
  const { timeZone, starts, ...rest } = record
  return AgentSchedule.parse({
    ...rest,
    reason: rest.blockedBy ?? (rest.active ? null : 'off'),
    starts: starts.map(({ pace, slot, outcome, checkedAt, packageId, runId, lastReason, ...s }) => {
      const shift = offset(s.agentId, s.workspaceId)
      const due = dueStarts(
        [{ ...s, role: 'maker', pace, timeZone, slot, outcome, checkedAt }],
        now,
      ).length
      const planned = nextStart(pace, 'active', now - shift, timeZone)
      const reason = s.reason ?? startReason(s.blockedBy, rest.source === 'connect')
      const next = planned && planned + shift
      const retry = checkedAt && outcome && !closed.has(outcome) ? checkedAt + retryMs : null
      return {
        ...s,
        reason,
        nextStartAt: reason ? null : due ? now : next && retry ? Math.min(next, retry) : next,
        last: slot &&
          outcome &&
          checkedAt && {
            plannedAt: slot,
            checkedAt,
            outcome,
            packageId,
            runId,
            reason: lastReason ?? startReason(outcome, rest.source === 'connect'),
          },
      }
    }),
  })
}
export async function agentSchedule(tx: Tx, org: OrganizationId) {
  return scheduleOf(await agents.scheduleView(tx, org), Date.now())
}
export async function setAgentSchedule(tx: Tx, org: OrganizationId, raw: SetAgentSchedule) {
  const status = await agents.setSchedule(tx, org, SetAgentSchedule.parse(raw))
  if (status === 'conflict') {
    const current = await agents.scheduleView(tx, org)
    throw new Fault('conflict', { reason: current.blockedBy ?? 'changed' })
  }
  if (status === 'spending') throw new Fault('spending_limit', { reason: 'spending' })
  return agentSchedule(tx, org)
}

export function stopTask(db: Database, actor: Principal, site: WorkspaceId, task: PackageId) {
  return moduleCommand('agents', db, actor, site, async (tx, s) => {
    const status = await agents.stopTask(tx, s, task)
    if (status === 'not_found') throw new Fault('not_found', { reason: 'task_removed' })
    return StopResult.parse({ workspaceId: s.site, packageId: task, status })
  })
}
