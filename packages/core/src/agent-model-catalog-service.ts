import type { OrganizationId } from '@crawlfoundry/contracts/access'
import {
  AgentModelsControl,
  AgentModelsView,
  orderable,
  SetModelRules,
  SetModelSelection,
  type AgentModelCatalog,
  type PlatformCatalog,
  type ReadPlatformCatalog,
} from '@crawlfoundry/contracts/agent-model-catalog'
import { AgentRole } from '@crawlfoundry/contracts/agents'
import { agentModels, agents, type Database, type Principal, type Tx } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import {
  grantOf,
  platformDesk,
  publishCatalog,
  readOffer,
  recommendedModel,
  strategistModel,
} from './platform-catalog.ts'
import { team } from './agents.ts'
import {
  acceptedBy,
  catalogAge,
  modelOptions,
  modelState,
  type ModelChannel,
  type ModelDesk,
  type ModelSale,
} from './agent-model-catalog.ts'
import { refreshCatalog, type CatalogStore } from './agent-model-catalog-source.ts'
import type { Transport } from './providers/provider-http.ts'

// Reads and changes the model selection of an organization and the rules of the
// operator. Signed-in sessions only. SQL checks the role again on every call.

type Hub = {
  refresh(): Promise<unknown>
  profile(): { ai: { openrouter?: { settings: { eurPerUsd: string } } | undefined } }
}
function session(actor: Principal) {
  if (actor.kind !== 'session' || !actor.expectedAccess) throw new Fault('forbidden')
  return actor
}
export function channelOf(db: Database): ModelChannel {
  const mode = db.serviceMode ?? 'selfhost'
  return mode === 'connect-local' || mode === 'connect-cloud' ? 'connect' : mode
}
// Estimates need the exchange rate of the account that pays the supplier.
export async function modelRate(hub: Hub) {
  await hub.refresh()
  return hub.profile().ai.openrouter?.settings.eurPerUsd ?? null
}

type Desk = NonNullable<Awaited<ReturnType<typeof agentModels.view>>>
export const saleOf = (desk: Pick<ModelDesk, 'rules'>, eurPerUsd: string, channel: ModelChannel) =>
  ({ rules: desk.rules, eurPerUsd, channel }) satisfies ModelSale
const chosen = (desk: Pick<Desk, 'selection'>) =>
  desk.selection.policy === 'chosen' ? desk.selection.models : []

function present(
  id: OrganizationId,
  { desk, sale, offer }: { desk: Desk; sale: ModelSale; offer: PlatformCatalog | null },
) {
  return AgentModelsView.parse({
    organizationId: id,
    canManage: desk.canManage,
    revision: desk.revision,
    selection: desk.selection,
    ...catalogAge(desk.catalog.fetchedAt),
    ...(sale.channel === 'selfhost' && !desk.rules.allowStorage && { storageBlocked: true }),
    // The rules of this installation may exclude what the relay recommends.
    ...(offer && {
      defaultModel: recommendedModel(platformDesk(desk, offer).catalog, sale),
      tariff: offer.tariff,
    }),
    strategistModel: strategistModel(desk, sale, offer),
    options: modelOptions(desk.catalog, sale, desk.used, desk.selection),
  })
}
type Source = Awaited<ReturnType<typeof agentModels.source>>
const relayList = async (source: Source, read?: ReadPlatformCatalog) =>
  grantOf(source) ? readOffer(read, grantOf(source)) : null
function open(
  source: Source,
  relay: PlatformCatalog | null,
  eurPerUsd: string | null,
  channel: ModelChannel,
) {
  if (source && 'connectGrant' in source && relay) {
    const desk = platformDesk(source, relay)
    return { desk, sale: saleOf(desk, relay.eurPerUsd, 'connect'), offer: relay }
  }
  if (!source || 'connectGrant' in source || !source.catalog.models.length || !eurPerUsd)
    throw new Fault('not_found', {
      reason:
        source && 'connectGrant' in source
          ? 'relay_unavailable'
          : !eurPerUsd
            ? 'rate_missing'
            : 'catalog_missing',
    })
  const offer =
    channel === 'cloud' ? publishCatalog(source.catalog, eurPerUsd, channel, source.rules) : null
  return { desk: source, sale: saleOf(source, eurPerUsd, channel), offer }
}

export async function agentModelsView(
  db: Database,
  actor: Principal,
  id: OrganizationId,
  hub: Hub,
  read?: ReadPlatformCatalog,
) {
  session(actor)
  const rate = await modelRate(hub)
  const { org, source } = await db.read(actor, async (tx) => {
    const org = await team(tx, actor, id)
    return { org, source: await agentModels.source(tx, org) }
  })
  return present(org, open(source, await relayList(source, read), rate, channelOf(db)))
}

// The selection and the agents that depend on it change together or not at all.
export async function setAgentModels(
  db: Database,
  actor: Principal,
  id: OrganizationId,
  hub: Hub,
  raw: SetModelSelection,
  read?: ReadPlatformCatalog,
) {
  session(actor)
  const input = SetModelSelection.parse(raw)
  const rate = await modelRate(hub)
  const asked = await db.read(actor, async (tx) => agentModels.source(tx, await team(tx, actor, id)))
  const relay = await relayList(asked, read)
  return db.write(actor, async (tx) => {
    const org = await team(tx, actor, id)
    const source = await agentModels.source(tx, org)
    if (grantOf(source) !== grantOf(asked)) throw new Fault('conflict')
    const { desk, sale } = open(source, relay, rate, channelOf(db))
    const { selection } = input
    const wanted = selection.policy === 'chosen' ? selection.models : null
    const before = new Set([...chosen(desk), ...desk.used])
    const accepted = acceptedBy(selection)
    const stateOf = (model: string) => modelState(desk.catalog, model, sale, accepted)
    const fixing = input.agents.flatMap(({ model }) =>
      model.policy === 'fixed' ? [model.fixedModel.model] : [],
    )
    // A model that cannot start may stay selected, but nobody can add it. One
    // that stores input needs the consent, and nobody consents in advance.
    for (const model of wanted ?? [])
      if (!before.has(model) && stateOf(model) !== 'offered') throw new Fault('conflict')
    // On automatic a consent belongs to an agent that works with exactly this model.
    for (const model of accepted)
      if (
        !acceptedBy(desk.selection).includes(model) &&
        (modelState(desk.catalog, model, sale, []) !== 'storage_changed' ||
          (!wanted && ![...fixing, ...desk.used].includes(model)))
      )
        throw new Fault('conflict')
    // On automatic a superseded model stays open only while the team still uses it.
    const mayFix = (model: string) =>
      wanted
        ? wanted.includes(model)
        : stateOf(model) === 'offered' || (before.has(model) && orderable(stateOf(model)))
    const { status } = await agentModels.select(tx, org, selection, input.revision)
    if (status === 'invalid') throw new Fault('invalid_request')
    if (status === 'conflict') throw new Fault('conflict')
    if (input.agents.length) {
      const records = await agents.overview(tx, org)
      for (const next of input.agents) {
        const agent = records.agents.find((a) => a.agentId === next.agentId)
        if (!agent) throw new Fault('not_found')
        const { model } = next
        if (
          agent.revision !== next.revision ||
          agent.state === 'removed' ||
          (model.policy === 'fixed' &&
            (model.fixedModel.provider !== 'crawlfoundry' || !mayFix(model.fixedModel.model)))
        )
          throw new Fault('conflict')
        const { type, workspaceId, name, instructions, workTypes, pace, state, budgetCents } = agent
        const change = await agents.configureAgent(tx, org, {
          agentId: agent.agentId,
          revision: agent.revision,
          ...{ type, workspaceId, name, instructions, workTypes, pace, state, budgetCents, model },
        })
        if (change.status !== 'changed' && change.status !== 'same') throw new Fault('conflict')
      }
    }
    const saved = await agentModels.source(tx, org)
    // Somebody else may have given an agent this model meanwhile. The consent stays with it.
    const dropped = acceptedBy(desk.selection).filter((model) => !accepted.includes(model))
    if (!wanted && dropped.some((model) => saved?.used.includes(model))) throw new Fault('conflict')
    return present(org, open(saved, relay, rate, channelOf(db)))
  })
}

// Operator ----------------------------------------------------------------------

async function control(tx: Tx, eurPerUsd: string | null, channel: ModelChannel) {
  const { rules, catalog } = await agentModels.control(tx)
  // The operator sees every model, blocked and too expensive ones included.
  const all = catalog?.models.map((m) => m.model) ?? []
  return AgentModelsControl.parse({
    rules,
    selfhost: channel === 'selfhost',
    ...catalogAge(catalog?.models.length ? catalog.fetchedAt : null),
    options:
      catalog && eurPerUsd
        ? modelOptions(catalog, { rules, eurPerUsd, channel }, [
            ...all,
            ...rules.blocked,
            ...Object.values(rules.byRole ?? {}),
          ])
        : [],
  })
}
export async function agentModelsControl(db: Database, actor: Principal, hub: Hub) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const rate = await modelRate(hub)
  return db.read(actor, (tx) => control(tx, rate, channelOf(db)))
}
export async function setModelRules(db: Database, actor: Principal, hub: Hub, raw: SetModelRules) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const input = SetModelRules.parse(raw)
  const rate = await modelRate(hub)
  return db.write(actor, async (tx) => {
    if (input.byRole) {
      if (channelOf(db) !== 'selfhost') throw new Fault('forbidden')
      const current = await control(tx, rate, 'selfhost')
      for (const role of AgentRole.options) {
        const model = input.byRole[role]
        if (!model || current.rules.byRole?.[role] === model) continue
        const option = current.options.find((o) => o.model === model)
        if (!option || option.state !== 'offered' || option.storage.kind !== 'none')
          throw new Fault('conflict')
      }
    }
    const { status } = await agentModels.setRules(tx, input)
    if (status === 'conflict') throw new Fault('conflict')
    if (status === 'invalid') throw new Fault('invalid_request')
    return control(tx, rate, channelOf(db))
  })
}

export function catalogStore(db: Pick<Database, 'process'>): CatalogStore {
  return {
    state: () => db.process((tx) => agentModels.state(tx)),
    save: (catalog: AgentModelCatalog, expected) =>
      db.process((tx) => agentModels.save(tx, catalog, expected)),
  }
}
// Call it as often as you like. It asks the public list at most once a day.
export const refreshModels = (db: Pick<Database, 'process'>, send: Transport, now = Date.now()) =>
  refreshCatalog({ store: catalogStore(db), send, now })
