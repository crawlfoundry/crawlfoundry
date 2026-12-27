import type {
  AgentModelCatalog,
  AgentModelPrice,
  CatalogModel,
  ModelOption,
  ModelPriceProof,
  ModelRates,
  ModelRules,
  ModelSelection,
  ModelState,
  ModelTier,
} from '@crawlfoundry/contracts/agent-model-catalog'
import { familiarModel, orderable } from '@crawlfoundry/contracts/agent-model-catalog'
import type {
  AgentId,
  AgentRole,
  Assignment,
  AvailableModel,
  ChosenBy,
  ModelPolicy,
} from '@crawlfoundry/contracts/agents'
import { decimal, scale, units } from './amount.ts'
import { digest } from './digest.ts'

// Prices, choice and view of the agent models. Pure functions over one stored
// list. agent-model-catalog-source.ts builds that list from the public data.

const million = 1_000_000n
// An average run of our agents. Only for estimates and for ordering models.
export const typicalRun = { inputTokens: 100_000, outputTokens: 8_000, requestTokens: 15_000 }

const highest = (a: string, b: string) => (units(a) >= units(b) ? a : b)
export const highestRates = (a: ModelRates, b: ModelRates): ModelRates => ({
  inputUsdPer1M: highest(a.inputUsdPer1M, b.inputUsdPer1M),
  outputUsdPer1M: highest(a.outputUsdPer1M, b.outputUsdPer1M),
  cacheReadUsdPer1M: highest(a.cacheReadUsdPer1M, b.cacheReadUsdPer1M),
  cacheWriteUsdPer1M: highest(a.cacheWriteUsdPer1M, b.cacheWriteUsdPer1M),
})
// The step that applies to a whole request with this much input.
export const ratesAt = (price: AgentModelPrice, inputTokens: number): ModelRates =>
  price.steps.findLast((step) => step.fromTokens <= inputTokens) ?? price

type Tokens = {
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number | undefined
  cacheWriteTokens?: number | undefined
}
function requestUsd(rates: ModelRates, tokens: Tokens) {
  const read = BigInt(tokens.cacheReadTokens ?? 0)
  const write = BigInt(tokens.cacheWriteTokens ?? 0)
  const rest = BigInt(tokens.inputTokens) - read - write
  if (rest < 0n) throw new Error('Cached tokens exceed the input')
  const total =
    rest * units(rates.inputUsdPer1M) +
    read * units(rates.cacheReadUsdPer1M) +
    write * units(rates.cacheWriteUsdPer1M) +
    BigInt(tokens.outputTokens) * units(rates.outputUsdPer1M)
  return decimal((total + million - 1n) / million, scale)
}
// Most a single request can cost. Assumes that all input is written to a cache
// when that is dearer than plain input.
export function maximumRequestUsd(price: AgentModelPrice, inputTokens: number, outputTokens: number) {
  const rates = ratesAt(price, inputTokens)
  return requestUsd(
    { ...rates, inputUsdPer1M: highest(rates.inputUsdPer1M, rates.cacheWriteUsdPer1M) },
    { inputTokens, outputTokens },
  )
}
// Cost of a finished request when the supplier did not report an amount.
export const usedRequestUsd = (price: AgentModelPrice, tokens: Tokens) =>
  requestUsd(ratesAt(price, tokens.inputTokens), tokens)
export const typicalRunUsd = (price: AgentModelPrice) =>
  requestUsd(ratesAt(price, typicalRun.requestTokens), typicalRun)

// The proof is stored with the order. A changed price has another hash.
export function priceProof(price: AgentModelPrice): ModelPriceProof {
  const rates = (r: ModelRates) => [
    r.inputUsdPer1M,
    r.outputUsdPer1M,
    r.cacheReadUsdPer1M,
    r.cacheWriteUsdPer1M,
  ]
  const { route } = price
  const steps = price.steps.map((step) => [step.fromTokens, ...rates(step)])
  return {
    price,
    hash: digest(
      JSON.stringify([
        price.version,
        price.model,
        price.release,
        ...rates(price),
        steps,
        route && [route.storage, route.operators],
      ]),
    ),
  }
}

// What new orders may use, before any rule of the operator.
export function orderablePrices(catalog: Pick<AgentModelCatalog, 'models' | 'retired' | 'held'>) {
  const held = new Set(catalog.held.map((h) => h.model))
  return [
    ...catalog.models,
    ...catalog.retired.filter((r) => r.state === 'superseded').map((r) => r.entry),
  ].flatMap(({ price }) => (held.has(price.model) ? [] : [price]))
}
// For a seller that receives only the model and the hash of an order. It also
// knows the prices of the previous list, because buyers refresh later. Null
// means the order must be refused before any model call.
export function orderedPrice(
  catalog: AgentModelCatalog,
  order: { model: string; hash: string },
  now: number,
): ModelPriceProof | null {
  const earlier = catalog.earlier.filter((e) => e.until > now).map((e) => e.price)
  for (const price of [...orderablePrices(catalog), ...earlier]) {
    const proof = priceProof(price)
    if (price.model === order.model && proof.hash === order.hash) return proof
  }
  return null
}

export type ModelChannel = 'cloud' | 'connect' | 'selfhost'
const factor: Record<ModelChannel, bigint> = { cloud: 150n, connect: 140n, selfhost: 100n }
// Customer price of a typical run in thousandths of a cent, rounded up.
export function typicalRunMilliCents(price: AgentModelPrice, eurPerUsd: string, channel: ModelChannel) {
  const exact = units(typicalRunUsd(price)) * units(eurPerUsd) * factor[channel] * 1000n
  const divisor = scale * scale
  return Number((exact + divisor - 1n) / divisor)
}

export type ModelSale = { rules: ModelRules; eurPerUsd: string; channel: ModelChannel }
function lookup(catalog: AgentModelCatalog, model: string) {
  const entry = catalog.models.find((m) => m.model === model)
  if (entry) return { entry, retired: undefined }
  const retired = catalog.retired.find((m) => m.model === model)
  return retired && { entry: retired.entry, retired }
}
const stores = (entry: CatalogModel) => entry.storage.kind !== 'none'
// Models with storage somebody chose knowingly. They count for a fixed model only.
export const acceptedBy = (selection: ModelSelection): readonly string[] => selection.stored ?? []
// With `accepted` the state says whether a run may start, not only the offer.
export function modelState(
  catalog: AgentModelCatalog,
  model: string,
  sale: ModelSale,
  accepted?: readonly string[],
): ModelState {
  const found = lookup(catalog, model)
  if (!found || found.retired?.state === 'withdrawn') return 'withdrawn'
  if (sale.rules.blocked.includes(model)) return 'blocked'
  const storing = stores(found.entry)
  if (storing && !sale.rules.allowStorage) return 'blocked'
  if (storing && accepted && !accepted.includes(model)) return 'storage_changed'
  if (catalog.held.some((h) => h.model === model)) return 'price_changed'
  const { maximumRunCents } = sale.rules
  const estimate = typicalRunMilliCents(found.entry.price, sale.eurPerUsd, sale.channel)
  if (maximumRunCents !== null && estimate > maximumRunCents * 1000) return 'too_expensive'
  return found.retired ? 'superseded' : 'offered'
}

export function catalogAge(checkedAt: number | null, now = Date.now()) {
  return { checkedAt, stale: checkedAt !== null && now - checkedAt >= 3 * 86_400_000 }
}

const tierOrder: Record<ModelTier, number> = { strong: 0, balanced: 1, cheap: 2 }
const makerOrder = ['Anthropic', 'OpenAI', 'Google', 'DeepSeek', 'Mistral']
const makerRank = (maker: string) => makerOrder.indexOf(maker) + 1 || makerOrder.length + 1

function placeOf({ hosts }: CatalogModel): ModelOption['place'] {
  const named = hosts.every((h) => h.sites.length)
  const countries = hosts.flatMap((h) => (named ? h.sites : (h.country ?? [])))
  return {
    kind: named ? 'processing' : 'seat',
    countries: [...new Set(countries)].sort(),
    complete: named || hosts.every((h) => h.country),
  }
}
// What a person sees: everything on offer plus whatever is still in use. With the selection
// of an organization the state of its own models says whether they may start.
export function modelOptions(
  catalog: AgentModelCatalog,
  sale: ModelSale,
  used: readonly string[] = [],
  selection?: ModelSelection,
): ModelOption[] {
  const chosen = selection?.policy === 'chosen' ? selection.models : []
  const own = selection?.policy === 'auto' ? used : chosen
  const listed = catalog.models
    .map((m) => m.model)
    .filter(
      (m) =>
        chosen.includes(m) ||
        used.includes(m) ||
        ['offered', 'price_changed'].includes(modelState(catalog, m, sale)),
    )
  return [...new Set([...listed, ...chosen, ...used])]
    .flatMap((model): ModelOption[] => {
      const found = lookup(catalog, model)
      if (!found) return []
      const { entry, retired } = found
      const successor = retired?.successor ?? null
      return [
        {
          model,
          name: entry.name,
          maker: entry.maker,
          tier: entry.tier,
          state: modelState(
            catalog,
            model,
            sale,
            selection && own.includes(model) ? acceptedBy(selection) : undefined,
          ),
          successor: successor && orderable(modelState(catalog, successor, sale)) ? successor : null,
          storage: entry.storage,
          ...(stores(entry) && { operators: entry.hosts.map((host) => host.name) }),
          typicalRunMilliCents: typicalRunMilliCents(entry.price, sale.eurPerUsd, sale.channel),
          place: placeOf(entry),
        },
      ]
    })
    .sort(
      (a, b) =>
        Number(a.state === 'superseded') - Number(b.state === 'superseded') ||
        tierOrder[a.tier] - tierOrder[b.tier] ||
        makerRank(a.maker) - makerRank(b.maker) ||
        b.typicalRunMilliCents - a.typicalRunMilliCents ||
        a.name.localeCompare(b.name),
    )
}

const preference: Record<AgentRole, readonly ModelTier[]> = {
  strategist: ['strong', 'balanced', 'cheap'],
  maker: ['balanced', 'strong', 'cheap'],
  reviewer: ['balanced', 'cheap', 'strong'],
  watcher: ['cheap', 'balanced', 'strong'],
}
export type PickedModel = { entry: CatalogModel; chosenBy: ChosenBy } & ModelPriceProof
export type ModelRefusal = 'model_missing' | 'model_blocked' | 'model_price_changed'

// Preserve the legacy picker result while explaining the exact rejected rule.
export function modelBlock(
  { catalog, rules, selection }: ModelDesk,
  sale: Omit<ModelSale, 'rules'>,
  policy: ModelPolicy,
  role: AgentRole,
  refusal: ModelRefusal,
) {
  const fixed = policy.policy === 'fixed' ? policy.fixedModel.model : undefined
  const allowed = fixed && (selection.policy === 'auto' || selection.models.includes(fixed))
  const pinned = allowed ? fixed : sale.channel === 'selfhost' && rules.byRole?.[role]
  if (!pinned) return refusal === 'model_missing' ? 'no_model' : refusal
  if (refusal !== 'model_blocked') return refusal
  const state = modelState(catalog, pinned, { ...sale, rules }, allowed ? acceptedBy(selection) : [])
  return state === 'too_expensive' || state === 'storage_changed' ? state : refusal
}

// The model and price of a new run. A fixed model is never replaced silently.
// Automatic stays inside the selection and uses familiar makers only.
// A model that stores input runs only when a person fixed it after choosing it.
export function pickModel(input: {
  catalog: AgentModelCatalog
  sale: ModelSale
  selection: ModelSelection
  role: AgentRole
  // A model fixed for this agent, if any, and the model assigned to its task. Only an
  // assignment of the strategist moves on to a newer version.
  fixed?: string | undefined
  assigned?: string | undefined
  byUser?: boolean | undefined
}): PickedModel | ModelRefusal {
  const { catalog, sale, selection, role, fixed, assigned, byUser } = input
  const accepted = acceptedBy(selection)
  const pool = selection.policy === 'chosen' ? selection.models : catalog.models.map((m) => m.model)
  const allowed = (model: string) => selection.policy === 'auto' || pool.includes(model)
  const picked = (model: string, chosenBy: ChosenBy): PickedModel => {
    const { entry } = lookup(catalog, model)!
    return { entry, chosenBy, ...priceProof(entry.price) }
  }
  // Taking a fixed model out of the selection returns the agent to automatic.
  const configured = sale.channel === 'selfhost' && sale.rules.byRole?.[role]
  const pinned = fixed && allowed(fixed) ? fixed : configured
  if (pinned && allowed(pinned)) {
    const state = modelState(catalog, pinned, sale, pinned === fixed ? accepted : [])
    if (orderable(state)) return picked(pinned, 'fixed')
    if (state === 'price_changed') return 'model_price_changed'
    return state === 'withdrawn' ? 'model_missing' : 'model_blocked'
  }
  if (assigned && allowed(assigned) && (byUser || familiarModel(assigned))) {
    const old = byUser ? undefined : lookup(catalog, assigned)?.entry
    const newer =
      old &&
      catalog.models
        .filter(
          (m) =>
            m.series === old.series &&
            m.createdAt > old.createdAt &&
            allowed(m.model) &&
            modelState(catalog, m.model, sale, []) === 'offered',
        )
        .sort((a, b) => b.createdAt - a.createdAt)[0]
    if (newer) return picked(newer.model, 'strategist')
    const state = modelState(catalog, assigned, sale, [])
    if (state === 'offered' || (byUser && orderable(state))) return picked(assigned, 'strategist')
  }
  const open = pool.filter(
    (model) => familiarModel(model) && modelState(catalog, model, sale, []) === 'offered',
  )
  for (const tier of preference[role]) {
    const [best] = open
      .map((model) => lookup(catalog, model)!.entry)
      .filter((entry) => entry.tier === tier)
      // Cheapest of the group, since all of them do this kind of work well.
      .sort(
        (a, b) =>
          Number(units(typicalRunUsd(a.price)) - units(typicalRunUsd(b.price))) ||
          b.score - a.score ||
          a.model.localeCompare(b.model),
      )
    if (best) return picked(best.model, 'strategist')
  }
  return 'model_missing'
}

export type ModelDesk = { catalog: AgentModelCatalog; rules: ModelRules; selection: ModelSelection }
// The models agents of this organization can start with without a person's
// choice. So none of them stores input.
export function deskModels({ catalog, selection, rules }: ModelDesk, sale: Omit<ModelSale, 'rules'>) {
  const names = selection.policy === 'chosen' ? selection.models : catalog.models.map((m) => m.model)
  return names.flatMap((model): AvailableModel[] => {
    if (!familiarModel(model) || modelState(catalog, model, { ...sale, rules }, []) !== 'offered')
      return []
    return [
      { provider: 'crawlfoundry', model, label: lookup(catalog, model)!.entry.name, available: true },
    ]
  })
}
// The order of one run: model, reason and the price that is kept with it.
export function orderModel(input: {
  desk: ModelDesk
  sale: Omit<ModelSale, 'rules'>
  role: AgentRole
  agentId: AgentId
  policy: ModelPolicy
  assignment: Assignment | null
}): PickedModel | ModelRefusal {
  const { desk, sale, role, agentId, policy, assignment } = input
  const { catalog, rules, selection } = desk
  const fixed = policy.policy === 'fixed' ? policy.fixedModel : undefined
  // Another provider or an own connection never turns into a platform model.
  if (fixed && (fixed.provider !== 'crawlfoundry' || fixed.connectionId)) return 'model_missing'
  const assigned =
    assignment?.agent === agentId && assignment.provider === 'crawlfoundry' ? assignment : undefined
  const byUser = assigned?.chosenBy === 'user'
  const picked = pickModel({
    ...{ catalog, selection, role },
    sale: { ...sale, rules },
    fixed: fixed?.model,
    assigned: assigned?.model,
    byUser,
  })
  if (typeof picked === 'string' || picked.chosenBy === 'fixed') return picked
  return byUser && assigned.model === picked.entry.model ? { ...picked, chosenBy: 'user' } : picked
}
