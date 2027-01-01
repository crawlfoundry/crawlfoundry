import type { AgentStartReason } from '@crawlfoundry/contracts/reasons'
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
  bind,
  agentModels,
  listScopes,
  agents,
  computers,
  organizations,
  type Database,
  type Principal,
  type Tx,
} from '@crawlfoundry/database'
import { aiPayer } from './ai-payer.ts'
import { Fault } from './access.ts'
import { lastStart, nextStart } from './agent-schedule.ts'
import * as starts from './agent-starts.ts'
import { moduleCommand } from './modules.ts'
import { organizationReach } from './organizations.ts'
import { computerBlock, computerState, computerSubscriptions } from './computer-state.ts'
import { acceptedBy, modelOptions, modelBlock, orderModel } from './agent-model-catalog.ts'
import type { ReadPlatformCatalog } from '@crawlfoundry/contracts/agent-model-catalog'
import { grantOf, platformDesk, publishCatalog, readOffer } from './platform-catalog.ts'
import { fallbackConnectModels, platformAvailability } from './providers/agent-models.ts'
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
// Capabilities use the same installation as the browser.
const readers = new WeakMap<Database, ReadPlatformCatalog>()
export function offerAgentCatalog(db: Database, read: ReadPlatformCatalog) {
  readers.set(db, read)
}

// The team as programs read it, without the offers of the installation.
export function agentTeam(db: Database, actor: Principal, id: OrganizationId) {
  return db.read(actor, async (tx) => {
    const org = await reached(tx, actor, id)
    return {
      ...(await agents.overview(tx, org)),
      schedule: await starts.agentSchedule(tx, org),
    }
  })
}
// The models it may use. Only this question reaches the relay.
export async function teamModels(db: Database, actor: Principal, id: OrganizationId) {
  return (await teamModelList(db, actor, id)).items
}
export async function teamModelList(db: Database, actor: Principal, id: OrganizationId) {
  const desk = await db.read(actor, async (tx) => agentModels.source(tx, await reached(tx, actor, id)))
  if (desk && 'connectGrant' in desk) {
    const { models, checkedAt } = await relayModelsFor(desk, readers.get(db), true)
    return { checkedAt, items: models.map(({ model, label }) => ({ model, name: label })) }
  }
  const chosen = desk?.selection.policy === 'chosen' ? desk.selection.models : null
  if (desk)
    return {
      checkedAt: desk.catalog.fetchedAt,
      items: desk.catalog.models
        .filter(
          ({ model }) => !desk.rules.blocked.includes(model) && (!chosen || chosen.includes(model)),
        )
        .map(({ model, name }) => ({ model, name })),
    }
  const available = (db.serviceMode ?? 'selfhost') === 'selfhost' ? [] : platformAvailability()
  return { checkedAt: null, items: available.map(({ model, label }) => ({ model, name: label })) }
}

export function agentRows(
  records: agents.AgentRecords,
  now: number,
  channel: InstallationChannel,
  entry?: AiProfile,
  // The earliest planned start per agent, once a person confirmed a schedule.
  planned?: ReadonlyMap<AgentId, number>,
  models: AgentsView['models'] = channel === 'selfhost'
    ? []
    : platformAvailability(records.environment.kind === 'crawlfoundry' ? entry : undefined),
): AgentsView {
  return AgentsView.parse({
    organizationId: records.organizationId,
    ...(records.siteCaps.length > 0 && { siteCaps: records.siteCaps }),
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

function listedModels(
  desk: NonNullable<Awaited<ReturnType<typeof agentModels.view>>>,
  eurPerUsd: string,
  channel: InstallationChannel,
  available: boolean | null,
  preferred: string | null,
) {
  const sale = { rules: desk.rules, eurPerUsd, channel }
  const stored = acceptedBy(desk.selection)
  return modelOptions(desk.catalog, sale, desk.used, desk.selection)
    .filter(
      (o) =>
        o.state === 'offered' &&
        (channel === 'selfhost' ||
          desk.selection.policy === 'auto' ||
          desk.selection.models.includes(o.model)) &&
        (channel === 'selfhost' || o.storage.kind === 'none' || stored.includes(o.model)),
    )
    .sort((a, b) => Number(b.model === preferred) - Number(a.model === preferred))
    .map(({ model, name }) => ({ provider: 'crawlfoundry' as const, model, label: name, available }))
}

type Source = Awaited<ReturnType<typeof agentModels.source>>
type Remote = Extract<Source, { connectGrant: unknown }>
// Nothing is offered without a connection. An older relay sells the built-in models.
async function relayModelsFor(
  desk: Remote,
  read: ReadPlatformCatalog | undefined,
  available: boolean | null,
  waitMs?: number,
) {
  if (!grantOf(desk)) return { checkedAt: null, models: [] }
  const offer = await readOffer(read, grantOf(desk), waitMs)
  if (!offer) return { checkedAt: null, models: fallbackConnectModels.map((m) => ({ ...m, available })) }
  const { eurPerUsd, defaultModel } = offer
  return {
    checkedAt: offer.fetchedAt,
    models: listedModels(platformDesk(desk, offer), eurPerUsd, 'connect', available, defaultModel),
  }
}

// The team stays on screen when the relay is slow or silent, only without its models.
const viewWaitMs = 3000
export async function agentsView(
  db: Database,
  actor: Principal,
  id: OrganizationId,
  hub: Pick<ProviderHub, 'refresh' | 'profile'>,
  read?: ReadPlatformCatalog,
) {
  session(actor)
  const mode = db.serviceMode ?? 'selfhost'
  const channel = mode === 'connect-local' || mode === 'connect-cloud' ? 'connect' : mode
  await hub.refresh()
  const entry = hub.profile().ai.openrouter
  type Page = { view: AgentsView; desk?: Source; available?: boolean | null }
  const page = await db.read(actor, async (tx): Promise<Page> => {
    const org = await team(tx, actor, id)
    const records = await agents.overview(tx, org)
    const now = Date.now()
    const schedule = await starts.agentSchedule(tx, org)
    const planned = new Map<AgentId, number>()
    for (const { agentId, nextStartAt } of schedule.starts)
      if (nextStartAt) planned.set(agentId, Math.min(nextStartAt, planned.get(agentId) ?? Infinity))
    const next = schedule.active ? planned : undefined
    // Models follow the selected source, never a silent fallback to another one.
    const { source, place } = await agents.readiness(tx, org)
    if (source.kind === 'connect') {
      const open = source.options.some((o) => o.kind === 'connect' && !o.blockedBy.length)
      const available = open && records.environment.kind === 'crawlfoundry' && place.keyReady
      const view = agentRows(records, now, 'connect', undefined, next, [])
      return { view, available, desk: await agentModels.source(tx, org) }
    }
    const ready = entry?.agentReady && (await agents.modelsReady(tx, org, entry.grantId, entry.version))
    const desk = entry && (await agentModels.view(tx, org))
    if (!entry || !desk)
      return { view: agentRows(records, now, channel, ready ? entry : undefined, next) }
    const rate = entry.settings.eurPerUsd
    const available = !!ready && records.environment.kind === 'crawlfoundry'
    const preferred =
      channel === 'cloud' ? publishCatalog(desk.catalog, rate, channel, desk.rules).defaultModel : null
    const listed = listedModels(desk, rate, channel, available, preferred)
    return { view: agentRows(records, now, channel, undefined, next, listed) }
  })
  const { view, desk, available = false } = page
  if (!desk || !('connectGrant' in desk)) return view
  const { models } = await relayModelsFor(desk, read, available, viewWaitMs).catch((error: unknown) => {
    if (error instanceof Fault) return { models: [] }
    throw error
  })
  return { ...view, models }
}

// Whether an agent can work right now, with the first thing to fix. A block of
// an option that is not selected never blocks the organization.
async function readiness(tx: Tx, org: OrganizationId, subscription: boolean): Promise<AgentReadiness> {
  const denied = await agents.accessReason(tx, org)
  if (denied && ['installation_disabled', 'installation_paused', 'module_disabled'].includes(denied))
    throw new Fault('forbidden', { reason: denied })
  const { modelRate, ...facts } = await agents.readiness(tx, org)
  if (
    facts.place.kind === 'crawlfoundry' &&
    modelRate &&
    facts.checks?.length &&
    !facts.source.options.find((item) => item.kind === 'own_key')?.blockedBy.length
  ) {
    const desk = await agentModels.view(tx, org)
    const { agents: team } = await agents.overview(tx, org)
    const sale = { channel: 'selfhost' as const, eurPerUsd: modelRate }
    for (const check of facts.checks) {
      if (check.reason) continue
      const member = team.find((agent) => agent.agentId === check.agentId)
      if (!member || !desk) {
        check.reason = member ? 'catalog_missing' : 'no_match'
        continue
      }
      const { role, agentId, model: policy } = member
      const picked = orderModel({ desk, sale, role, agentId, policy, assignment: null })
      if (typeof picked === 'string') check.reason = modelBlock(desk, sale, policy, role, picked)
    }
  }
  // An own external client is known there. The connected computer reports itself.
  if (facts.place.kind !== 'own_computer') return ready(facts)
  const { computer } = await computers.view(tx, org)
  if (!computer) return ready(facts)
  const status = computerState(computer, subscription, Date.now())
  const block = computerBlock(status)
  const state = block === 'device_lost' ? ('silent' as const) : ('running' as const)
  return ready(
    {
      ...facts,
      reason: facts.reason ?? (status === 'loading' ? 'device_loading' : null),
      place: { ...facts.place, lastSeenAt: computer.lastSeenAt, state },
    },
    block,
  )
}
export function sourceReason(
  kind: agents.Readiness['source']['kind'],
  block?: agents.Readiness['source']['options'][number]['blockedBy'][number],
): AgentStartReason | null {
  if (block === 'not_released') return kind === 'cloud' ? 'cloud_unreleased' : 'connect_unreleased'
  return block ?? null
}
export async function programReadiness(db: Database, actor: Principal, id: OrganizationId) {
  return db.read(actor, async (tx) => {
    const org = await reached(tx, actor, id)
    const facts = await agents.readiness(tx, org)
    delete facts.modelRate
    const { ready: available, reason, checks, place, source } = ready(facts)
    const payers = { cloud: 'wallet', connect: 'connect', own_key: 'supplier' } as const
    const payer = place.kind === 'crawlfoundry' ? payers[source.kind] : null
    const manual = db.serviceMode === 'cloud' && payer === 'wallet'
    return {
      payer,
      ready: available && !manual,
      reason: manual ? ('start_forbidden' as const) : (reason ?? null),
      checks: checks ?? [],
      environment: place.kind,
      state: place.state,
    }
  })
}
export async function pauseSchedule(
  db: Database,
  actor: Principal,
  id: OrganizationId,
  revision: number,
) {
  return db.write(actor, async (tx) => {
    const state = await agents.setSchedule(tx, id, { active: false, revision })
    if (state === 'conflict') throw new Fault('conflict')
    if (state === 'spending') throw new Fault('spending_limit')
    return { active: false as const }
  })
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
      : own &&
          keyReady === false &&
          ((selected?.kind === 'own_key' && !selected.blockedBy.includes('key_missing')) ||
            (selected?.kind === 'connect' && selected.ready))
        ? ['service_key']
        : []
  const placed = !blockedBy.length
  const teamBlock = facts.checks?.every((check) => check.reason) ? facts.checks[0]?.reason : null
  const reason =
    facts.reason ??
    (own ? sourceReason(facts.source.kind, selected?.blockedBy[0]) : null) ??
    (blockedBy[0] === 'device_lost' ? 'device_silent' : (blockedBy[0] ?? teamBlock ?? null))
  return AgentReadiness.parse({
    ...facts,
    source: { ...facts.source, options },
    place: { ...place, state, ready: placed, blockedBy },
    reason,
    ready: !reason && placed && (!own || !!selected?.ready),
  })
}
export function agentReadiness(
  db: Database,
  actor: Principal,
  id: OrganizationId,
  subscription = computerSubscriptions(process.env),
) {
  session(actor)
  return db.read(actor, async (tx) => {
    const view = await readiness(tx, await team(tx, actor, id), subscription)
    const scope = (await listScopes(tx)).find((site) => site.org === id)
    if (!scope) return view
    await bind(tx, scope, 'read')
    const personalPayer = await aiPayer(tx, scope, 'agent', {
      ownKey: view.source.options.some((o) => o.kind === 'own_key' && o.ready),
      connect: view.source.kind === 'connect',
      cloud: db.serviceMode === 'cloud',
    })
    return { ...view, personalPayer }
  })
}
// Only the operator changes it, for the whole installation. Nothing else does.
export function setAgentSource(
  db: Database,
  actor: Principal,
  id: OrganizationId,
  raw: SetAgentSource,
  subscription = computerSubscriptions(process.env),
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

export function configureAgent(
  db: Database,
  actor: Principal,
  id: OrganizationId,
  raw: ConfigureAgent,
  pause = false,
) {
  const input = ConfigureAgent.parse(raw)
  return db.write(actor, async (tx) =>
    settled(await agents.configureAgent(tx, await reached(tx, actor, id), input, pause)),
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
      await agents.configureAgent(
        tx,
        org,
        {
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
        },
        input.state === 'paused',
      ),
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
