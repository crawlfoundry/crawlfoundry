import type { OrganizationId } from '@crawlfoundry/contracts/access'
import {
  AgentModelsControl,
  AgentModelsView,
  SetModelRules,
  SetModelSelection,
  type AgentModelCatalog,
} from '@crawlfoundry/contracts/agent-model-catalog'
import { AgentRole } from '@crawlfoundry/contracts/agents'
import { agentModels, agents, type Database, type Principal, type Tx } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { team } from './agents.ts'
import {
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

const storing = (selection: Desk['selection']) =>
  selection.policy === 'chosen' ? (selection.stored ?? []) : []

function present(id: OrganizationId, desk: Desk, sale: ModelSale) {
  return AgentModelsView.parse({
    organizationId: id,
    canManage: desk.canManage,
    revision: desk.revision,
    selection: desk.selection,
    checkedAt: desk.catalog.fetchedAt,
    options: modelOptions(desk.catalog, sale, desk.used, desk.selection),
  })
}
async function open(tx: Tx, id: OrganizationId, eurPerUsd: string | null, channel: ModelChannel) {
  const desk = eurPerUsd && (await agentModels.view(tx, id))
  if (!desk) throw new Fault('not_found')
  return { desk, sale: saleOf(desk, eurPerUsd, channel) }
}

export async function agentModelsView(db: Database, actor: Principal, id: OrganizationId, hub: Hub) {
  session(actor)
  const rate = await modelRate(hub)
  return db.read(actor, async (tx) => {
    const org = await team(tx, actor, id)
    const { desk, sale } = await open(tx, org, rate, channelOf(db))
    return present(org, desk, sale)
  })
}

// The selection and the agents that depend on it change together or not at all.
export async function setAgentModels(
  db: Database,
  actor: Principal,
  id: OrganizationId,
  hub: Hub,
  raw: SetModelSelection,
) {
  session(actor)
  const input = SetModelSelection.parse(raw)
  const rate = await modelRate(hub)
  return db.write(actor, async (tx) => {
    const org = await team(tx, actor, id)
    const { desk, sale } = await open(tx, org, rate, channelOf(db))
    const wanted = input.selection.policy === 'chosen' ? input.selection.models : []
    const before = new Set([...chosen(desk), ...desk.used])
    const accepted = storing(input.selection)
    // A model that cannot start may stay selected, but nobody can add it. One
    // that stores input needs the consent, and nobody consents in advance.
    for (const model of wanted)
      if (!before.has(model) && modelState(desk.catalog, model, sale, accepted) !== 'offered')
        throw new Fault('conflict')
    for (const model of accepted)
      if (
        !storing(desk.selection).includes(model) &&
        modelState(desk.catalog, model, sale, []) !== 'storage_changed'
      )
        throw new Fault('conflict')
    const { status } = await agentModels.select(tx, org, input.selection, input.revision)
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
            (model.fixedModel.provider !== 'crawlfoundry' || !wanted.includes(model.fixedModel.model)))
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
    const saved = await open(tx, org, rate, channelOf(db))
    return present(org, saved.desk, saved.sale)
  })
}

// Operator ----------------------------------------------------------------------

async function control(tx: Tx, eurPerUsd: string | null, channel: ModelChannel) {
  const { rules, catalog, probes } = await agentModels.control(tx)
  // The operator sees every model, blocked and too expensive ones included.
  const all = catalog?.models.map((m) => m.model) ?? []
  return AgentModelsControl.parse({
    rules,
    selfhost: channel === 'selfhost',
    checkedAt: catalog?.fetchedAt ?? null,
    failed: probes.flatMap((p) => (p.passed ? [] : [{ release: p.release, failure: p.failure }])),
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

// Worker ------------------------------------------------------------------------

export function catalogStore(db: Database): CatalogStore {
  return {
    state: () => db.process((tx) => agentModels.state(tx)),
    save: (catalog: AgentModelCatalog, expected) =>
      db.process((tx) => agentModels.save(tx, catalog, expected)),
  }
}
// Call it as often as you like. It asks the public list at most once a day.
export const refreshModels = (db: Database, send: Transport, now = Date.now()) =>
  refreshCatalog({ store: catalogStore(db), send, now })
