import {
  familiarModel,
  PlatformCatalog,
  type AgentModelCatalog,
  type CatalogModel,
  type ModelPriceProof,
  type ModelRules,
  type ModelSelection,
  type ReadPlatformCatalog,
} from '@crawlfoundry/contracts/agent-model-catalog'
import { agentModels, type Database } from '@crawlfoundry/database'
import type { ConnectAgents } from './agent-connect.ts'
import {
  deskModels,
  modelState,
  orderModel,
  pickModel,
  priceProof,
  type ModelDesk,
  type ModelSale,
} from './agent-model-catalog.ts'
import { units } from './amount.ts'
import { digest } from './digest.ts'
import { Fault } from './fault.ts'

// Keep history, other organizations' choices and the operator's rules private.
const priced = ({ model, release, price, storage }: CatalogModel) =>
  price.model === model &&
  price.release === release &&
  price.route?.storage === storage.kind &&
  [price, ...price.steps].every((r) => units(r.inputUsdPer1M) > 0n && units(r.outputUsdPer1M) > 0n)

// The newest offered release of the recommended series. A newer model of the same maker can
// replace that series, and the operator can block it. Then it is what automatic would take.
export function recommendedModel(catalog: AgentModelCatalog, sale: ModelSale) {
  const offered = catalog.models.filter((m) => modelState(catalog, m.model, sale) === 'offered')
  const [latest] = offered
    .filter((m) => m.series === 'anthropic/claude-opus')
    .sort((a, b) => b.createdAt - a.createdAt)
  if (latest) return latest.model
  const picked = pickModel({ catalog, sale, selection: { policy: 'auto' }, role: 'strategist' })
  return typeof picked === 'string' ? (offered[0]?.model ?? null) : picked.entry.model
}

// The rules of a list that no operator restricts.
export const offeringRules: ModelRules = {
  revision: 0,
  allowStorage: true,
  blocked: [],
  maximumRunCents: null,
}
export function publishCatalog(
  catalog: AgentModelCatalog,
  eurPerUsd: string,
  channel: 'connect' | 'cloud',
  rules = offeringRules,
): PlatformCatalog {
  if (units(eurPerUsd) <= 0n) throw new Fault('unavailable')
  const sale = { rules, eurPerUsd, channel }
  const models = catalog.models.filter(
    (m) => priced(m) && modelState(catalog, m.model, sale) === 'offered',
  )
  const tariff = digest(
    JSON.stringify([channel, eurPerUsd, models.map((m) => priceProof(m.price).hash).sort()]),
  )
  return PlatformCatalog.parse({
    models,
    tariff,
    eurPerUsd,
    fetchedAt: catalog.fetchedAt,
    defaultModel: recommendedModel({ ...catalog, models }, sale),
  })
}

export async function relayModels(db: Database) {
  const sale = await db.entry(agentModels.relayCatalog)
  return sale && publishCatalog(sale.catalog, sale.eurPerUsd, 'connect', sale.rules)
}

// Never call it inside a transaction: a slow relay would hold the connection and its locks.
// The wait is limited, because the calls that buy may take much longer.
export async function readOffer(
  read: ReadPlatformCatalog | undefined,
  grant: string | null,
  waitMs = 8000,
) {
  if (!grant) throw new Fault('forbidden')
  if (!read) throw new Fault('unavailable')
  const late = Promise.withResolvers<never>()
  const timer = setTimeout(() => late.reject(new Fault('unavailable')), waitMs)
  try {
    return await Promise.race([read(grant), late.promise])
  } catch (error) {
    throw error instanceof Fault ? error : new Fault('unavailable')
  } finally {
    clearTimeout(timer)
  }
}

// What the relay offers for one connection. A transaction uses it only for the same one.
export type RelayOffer = { grant: string; catalog: PlatformCatalog | null }
export const grantOf = (source: ModelDesk | RemoteDesk | null) =>
  source && 'connectGrant' in source ? source.connectGrant : null

export function platformDesk<T extends Pick<ModelDesk, 'rules' | 'selection'>>(
  desk: T,
  offer: PlatformCatalog,
): Omit<T, 'catalog'> & ModelDesk {
  const { models, fetchedAt } = offer
  const catalog: AgentModelCatalog = {
    version: 1,
    fetchedAt,
    models,
    retired: [],
    held: [],
    earlier: [],
  }
  return { ...desk, catalog }
}

// A connection keeps the selection here and the list at the relay.
export type RemoteDesk = Pick<ModelDesk, 'rules' | 'selection'> & { connectGrant: string | null }
// What the strategist may assign during a run through Connect. A silent relay adds nothing.
export async function assignableModels(
  desk: RemoteDesk,
  relay: Pick<ConnectAgents, 'grantId' | 'catalog' | 'models'>,
) {
  if (desk.connectGrant !== relay.grantId) return []
  const offer = await readOffer(relay.catalog, relay.grantId).catch(() => undefined)
  if (offer === undefined) return []
  if (!offer) return relay.models.available()
  return deskModels(platformDesk(desk, offer), { eurPerUsd: offer.eurPerUsd, channel: 'connect' })
}

// Keep the full list digest for discovery and older peers only.
export function modelTariff(channel: 'connect' | 'cloud', eurPerUsd: string, hash: string) {
  return digest(JSON.stringify([channel, eurPerUsd, hash]))
}

type PlatformPrice = ModelPriceProof & { tariff: string; eurPerUsd: string }

// The recommended model, while automatic may use it.
function preferredModel(selection: ModelSelection, { defaultModel, models }: PlatformCatalog) {
  const open =
    defaultModel !== null &&
    familiarModel(defaultModel) &&
    (selection.policy === 'auto' || selection.models.includes(defaultModel)) &&
    models.some((m) => m.model === defaultModel && m.storage.kind === 'none')
  return open ? defaultModel : null
}
// What a strategist on automatic starts with, unless its task names a model.
export function strategistModel(desk: ModelDesk, sale: ModelSale, offer: PlatformCatalog | null) {
  const { catalog } = offer ? platformDesk(desk, offer) : desk
  const pick = (fixed?: string) => {
    const { selection } = desk
    const picked = pickModel({ catalog, sale, selection, role: 'strategist', fixed })
    return typeof picked === 'string' ? null : picked.entry.model
  }
  const preferred = offer && preferredModel(desk.selection, offer)
  return (preferred && pick(preferred)) ?? pick()
}

export function platformOrder(
  desk: Pick<ModelDesk, 'rules' | 'selection'>,
  offer: PlatformCatalog,
  channel: 'connect' | 'cloud',
  input: Omit<Parameters<typeof orderModel>[0], 'desk' | 'sale'>,
  confirmed?: (price: PlatformPrice) => boolean,
): PlatformPrice | null {
  const { eurPerUsd } = offer
  const chosen = desk.selection.policy === 'chosen' ? desk.selection.models : null
  const fixed = input.policy.policy === 'fixed' ? input.policy.fixedModel.model : null
  const assigned = input.assignment?.agent === input.agentId ? input.assignment : null
  const explicit = fixed ?? (assigned?.chosenBy === 'user' ? assigned.model : null)
  if (explicit && chosen && !chosen.includes(explicit)) return null
  const preferred = assigned ? null : preferredModel(desk.selection, offer)
  const policy =
    input.policy.policy === 'auto' && preferred
      ? {
          policy: 'fixed' as const,
          fixedModel: { provider: 'crawlfoundry' as const, model: preferred },
        }
      : input.policy
  const options = { ...input, desk: platformDesk(desk, offer), sale: { eurPerUsd, channel } }
  const proof = ({ price, hash }: ModelPriceProof) => ({
    price,
    hash,
    tariff: modelTariff(channel, eurPerUsd, hash),
    eurPerUsd,
  })
  // The confirmation carries only the proof. A cheaper alternative can change
  // the automatic ranking while the person is reading the preview.
  if (confirmed && !explicit) {
    const sale = { ...options.sale, rules: desk.rules }
    for (const { model, price } of offer.models) {
      if (!familiarModel(model) || (chosen && !chosen.includes(model))) continue
      const candidate = proof(priceProof(price))
      if (confirmed(candidate) && modelState(options.desk.catalog, model, sale, []) === 'offered')
        return candidate
    }
    return null
  }
  let picked = orderModel({ ...options, policy })
  if (typeof picked === 'string' && !explicit && preferred) picked = orderModel(options)
  if (typeof picked === 'string' || (explicit && picked.price.model !== explicit)) return null
  return proof(picked)
}
