import { z } from 'zod'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { canWork } from '@crawlfoundry/contracts/organization'
import {
  type Agent,
  AgentEnvironment,
  AgentId,
  AgentResult,
  AgentsView,
  ConfigureAgent,
  RemoveAgent,
  SetEnvironment,
  SetSiteCap,
  SiteCap,
  AgentReadiness,
  type SetAgentSchedule,
  SetAgentSource,
  type InstallationChannel,
} from '@crawlfoundry/contracts/agents'
import {
  agentModels,
  agents,
  computers,
  organizations,
  type Database,
  type Principal,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { lastStart, nextStart } from './agent-schedule.ts'
import * as starts from './agent-starts.ts'
import { moduleCommand } from './modules.ts'
import { organizationReach } from './organizations.ts'
import { computerBlock, computerState } from './computer-state.ts'
import { deskModels } from './agent-model-catalog.ts'
import { connectModels, platformAvailability } from './providers/agent-models.ts'
import type { AiProfile, ProviderHub } from './provider-settings.ts'

// Agents of an organization (ADR 0012, decisions 11 to 14). SQL checks the role again
// on every call. A connection sets up agents of its own websites, never more money,
// another model or a start (actions_opening.sql). The place and source of the work,
// the schedule and the limits belong to signed-in people.

// Next planned start of an active agent in the time zone of its organization.
// The worker runs the latest slot that has no run yet on its next tick, so such
// an agent starts now. Slots follow agent-schedule.ts, the worker's own plan.
export function nextStartAt(
  agent: Pick<Agent, 'pace' | 'state'>,
  lastRunAt: number | null,
  now: number,
  timeZone: string,
): number | null {
  if (agent.state !== 'active') return null
  const slot = lastStart(agent.pace, now, timeZone)
  if (slot !== null && (lastRunAt === null || lastRunAt < slot)) return now
  return nextStart(agent.pace, agent.state, now, timeZone)
}

// A cadence is not a promise to start an external or manually funded job.
export function scheduledStart(
  team: Pick<agents.SiteAgents, 'automaticStarts' | 'timeZone'>,
  agent: Pick<agents.SiteAgents['agents'][number], 'pace' | 'state' | 'lastRunAt'>,
  now: number,
) {
  return team.automaticStarts ? nextStartAt(agent, agent.lastRunAt, now, team.timeZone) : null
}

function session(actor: Principal) {
  if (actor.kind !== 'session' || !actor.expectedAccess) throw new Fault('forbidden')
  return actor
}
// The organization view the browser holds must still be current. Clients and
// billing-only members never see agents, their budgets or model prices.
export async function team(tx: Tx, actor: Principal, raw: OrganizationId) {
  const id = OrganizationId.parse(raw)
  const org = await organizations.info(tx, id)
  if (!org) throw new Fault('not_found')
  if (org.accessRevision !== session(actor).expectedAccess || !canWork(org)) throw new Fault('forbidden')
  return id
}

// The same for what a connection may do too.
async function reached(tx: Tx, actor: Principal, raw: OrganizationId) {
  if (actor.kind === 'session') return team(tx, actor, raw)
  const id = OrganizationId.parse(raw)
  await organizationReach(tx, actor, id)
  return id
}
// The team as programs read it, without the offers of the installation.
export function agentTeam(db: Database, actor: Principal, id: OrganizationId) {
  return db.read(actor, async (tx) => {
    const org = await reached(tx, actor, id)
    const records = await agents.overview(tx, org)
    const schedule = await starts.agentSchedule(tx, org)
    const desk = await agentModels.view(tx, org)
    const chosen = desk?.selection.policy === 'chosen' ? desk.selection.models : null
    const offered = desk
      ? desk.catalog.models.filter(
          ({ model }) => !desk.rules.blocked.includes(model) && (!chosen || chosen.includes(model)),
        )
      : platformAvailability().map(({ model, label }) => ({ model, name: label }))
    return { ...records, schedule, models: offered.map(({ model, name }) => ({ model, name })) }
  })
}

export function agentRows(
  records: agents.AgentRecords,
  now: number,
  channel: InstallationChannel,
  entry?: AiProfile,
  // The earliest planned start per agent, once a person confirmed a schedule.
  planned?: ReadonlyMap<AgentId, number>,
  models = platformAvailability(records.environment.kind === 'crawlfoundry' ? entry : undefined),
): AgentsView {
  return AgentsView.parse({
    organizationId: records.organizationId,
    channel,
    canManage: records.canManage,
    environment: records.environment,
    agents: records.agents.map((a) => ({
      ...a,
      nextStartAt: planned ? (planned.get(a.agentId) ?? null) : scheduledStart(records, a, now),
    })),
    models,
  })
}

export async function agentsView(
  db: Database,
  actor: Principal,
  id: OrganizationId,
  hub: Pick<ProviderHub, 'refresh' | 'profile'>,
) {
  session(actor)
  const mode = db.serviceMode ?? 'selfhost'
  const channel = mode === 'connect-local' || mode === 'connect-cloud' ? 'connect' : mode
  await hub.refresh()
  const entry = hub.profile().ai.openrouter
  return db.read(actor, async (tx) => {
    const org = await team(tx, actor, id)
    const records = await agents.overview(tx, org)
    const now = Date.now()
    const schedule = await starts.agentSchedule(tx, org)
    const planned = new Map<AgentId, number>()
    for (const { agentId, nextStartAt } of schedule.starts)
      if (nextStartAt) planned.set(agentId, Math.min(nextStartAt, planned.get(agentId) ?? Infinity))
    const next = schedule.active ? planned : undefined
    // Models follow the selected source, never a silent fallback to another one.
    const { source } = await agents.readiness(tx, org)
    if (source.kind === 'connect') {
      const open = source.options.some((o) => o.kind === 'connect' && !o.blockedBy.length)
      return {
        ...agentRows(records, now, 'connect', undefined, next),
        ...(open && records.environment.kind === 'crawlfoundry' && { models: connectModels }),
      }
    }
    const ready = entry?.agentReady && (await agents.modelsReady(tx, org, entry.grantId, entry.version))
    const desk = entry && (await agentModels.view(tx, org))
    if (!desk) return agentRows(records, now, channel, ready ? entry : undefined, next)
    const listed = deskModels(desk, { eurPerUsd: entry.settings.eurPerUsd, channel })
    const own = ready && records.environment.kind === 'crawlfoundry'
    return agentRows(
      records,
      now,
      channel,
      undefined,
      next,
      listed.map((m) => ({ ...m, available: !!own })),
    )
  })
}

// Whether an agent can work right now, with the first thing to fix. A block of
// an option that is not selected never blocks the organization.
async function readiness(tx: Tx, org: OrganizationId, subscription: boolean): Promise<AgentReadiness> {
  const facts = await agents.readiness(tx, org)
  // An own external client is known there. The connected computer reports itself.
  if (facts.place.kind !== 'own_computer' || facts.place.state === 'running') return ready(facts)
  const { computer } = await computers.view(tx, org)
  if (!computer) return ready(facts)
  const block = computerBlock(computerState(computer, subscription, Date.now()))
  const state = block === 'device_lost' ? ('silent' as const) : ('running' as const)
  return ready({ ...facts, place: { ...facts.place, lastSeenAt: computer.lastSeenAt, state } }, block)
}
function ready(
  facts: agents.Readiness,
  device: AgentReadiness['place']['blockedBy'][number] | null = null,
): AgentReadiness {
  const { state, keyReady, ...place } = facts.place
  const options = facts.source.options.map((o) => ({ ...o, ready: !o.blockedBy.length }))
  const selected = options.find((o) => o.kind === facts.source.kind)
  const own = place.kind === 'crawlfoundry'
  const waiting = own
    ? ({ never: 'service_never', silent: 'service_silent' } as const)
    : ({ never: 'device_never', silent: 'device_silent' } as const)
  const blockedBy: AgentReadiness['place']['blockedBy'] = device
    ? [device]
    : state !== 'running'
      ? [waiting[state]]
      : own && selected?.kind === 'own_key' && !selected.blockedBy.includes('key_missing') && !keyReady
        ? ['service_key']
        : []
  const placed = !blockedBy.length
  return AgentReadiness.parse({
    ...facts,
    source: { ...facts.source, options },
    place: { ...place, state, ready: placed, blockedBy },
    ready: placed && (!own || !!selected?.ready),
  })
}
export function agentReadiness(
  db: Database,
  actor: Principal,
  id: OrganizationId,
  subscription = false,
) {
  session(actor)
  return db.read(actor, async (tx) => readiness(tx, await team(tx, actor, id), subscription))
}
// Only the operator changes it, for the whole installation. Nothing else does.
export function setAgentSource(
  db: Database,
  actor: Principal,
  id: OrganizationId,
  raw: SetAgentSource,
  subscription = false,
) {
  session(actor)
  const input = SetAgentSource.parse(raw)
  return db.write(actor, async (tx) => {
    const org = await team(tx, actor, id)
    const status = await agents.setSource(tx, input.kind, input.revision)
    if (status === 'conflict') throw new Fault('conflict')
    if (status === 'invalid') throw new Fault('invalid_request')
    return readiness(tx, org, subscription)
  })
}

// Pace and monthly limit, confirmed once for all agents of the organization.
export function agentSchedule(db: Database, actor: Principal, id: OrganizationId) {
  session(actor)
  return db.read(actor, async (tx) => starts.agentSchedule(tx, await team(tx, actor, id)))
}
export function setAgentSchedule(
  db: Database,
  actor: Principal,
  id: OrganizationId,
  input: SetAgentSchedule,
) {
  session(actor)
  return db.write(actor, async (tx) => starts.setAgentSchedule(tx, await team(tx, actor, id), input))
}

export { AgentResult }
function settled(change: agents.AgentChange): AgentResult {
  if (change.status === 'conflict' || change.status === 'strategist_exists') throw new Fault('conflict')
  if (change.status === 'not_found') throw new Fault('not_found')
  if (change.status === 'invalid') throw new Fault('invalid_request')
  return AgentResult.parse(change)
}

export function configureAgent(db: Database, actor: Principal, id: OrganizationId, raw: ConfigureAgent) {
  const input = ConfigureAgent.parse(raw)
  return db.write(actor, async (tx) =>
    settled(await agents.configureAgent(tx, await reached(tx, actor, id), input)),
  )
}

// Pause or resume keeps every other setting of the current revision.
export const AgentState = z.strictObject({
  state: z.enum(['active', 'paused']),
  revision: z.int().positive(),
})
export type AgentState = z.infer<typeof AgentState>
export function setAgentState(
  db: Database,
  actor: Principal,
  id: OrganizationId,
  agentId: AgentId,
  raw: AgentState,
) {
  session(actor)
  const input = AgentState.parse(raw)
  const target = AgentId.parse(agentId)
  return db.write(actor, async (tx) => {
    const org = await team(tx, actor, id)
    const agent = (await agents.overview(tx, org)).agents.find((a) => a.agentId === target)
    if (!agent) throw new Fault('not_found')
    if (agent.revision !== input.revision) throw new Fault('conflict')
    return settled(
      await agents.configureAgent(tx, org, {
        agentId: agent.agentId,
        type: agent.type,
        workspaceId: agent.workspaceId,
        name: agent.name,
        instructions: agent.instructions,
        workTypes: agent.workTypes,
        pace: agent.pace,
        state: input.state,
        budgetCents: agent.budgetCents,
        model: agent.model,
        revision: agent.revision,
      }),
    )
  })
}

export function removeAgent(
  db: Database,
  actor: Principal,
  id: OrganizationId,
  agentId: AgentId,
  raw: RemoveAgent,
) {
  session(actor)
  const input = RemoveAgent.parse(raw)
  return db.write(actor, async (tx) =>
    settled(
      await agents.removeAgent(tx, await team(tx, actor, id), AgentId.parse(agentId), input.revision),
    ),
  )
}

export function setEnvironment(db: Database, actor: Principal, id: OrganizationId, raw: SetEnvironment) {
  session(actor)
  const input = SetEnvironment.parse(raw)
  return db.write(actor, async (tx) => {
    const result = await agents.setEnvironment(tx, await team(tx, actor, id), input.kind, input.revision)
    if (result.status === 'invalid') throw new Fault('invalid_request')
    if (result.status === 'conflict') throw new Fault('conflict')
    return AgentEnvironment.parse(result.environment)
  })
}

// Monthly cap of one website. Null removes the cap.
export function setSiteCap(db: Database, actor: Principal, site: WorkspaceId, raw: SetSiteCap) {
  const input = SetSiteCap.parse(raw)
  return moduleCommand('agents', db, actor, WorkspaceId.parse(site), async (tx, s) => {
    const result = await agents.setSiteCap(tx, s, input.monthlyCents)
    if (result.status === 'invalid') throw new Fault('invalid_request')
    return SiteCap.parse(result.cap)
  })
}
