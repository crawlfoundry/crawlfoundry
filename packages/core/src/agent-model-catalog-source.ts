import { z } from 'zod'
import {
  AgentModelCatalog,
  type AgentModelPrice,
  type CatalogModel,
  type EarlierPrice,
  type HeldPrice,
  familiarModel,
  type ModelRates,
  type ModelStorage,
  type RetiredModel,
} from '@crawlfoundry/contracts/agent-model-catalog'
import { ModelName } from '@crawlfoundry/contracts/agents'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import { decimal, scale, units } from './amount.ts'
import {
  highestRates,
  orderablePrices,
  priceProof,
  ratesAt,
  typicalRunUsd,
} from './agent-model-catalog.ts'
import { reviewedEndpoints } from './agent-model-catalog-reviewed.ts'
import type { Transport } from './providers/provider-http.ts'

// The public model list of OpenRouter, reduced to models our agents can use.
// Requests without a key and without any customer data:
//   models         names, prices, abilities, end dates, an independent index
//   endpoints/zdr  operators that do not train and store nothing, or only to
//                  prevent abuse (`safety_retention`), with their prices
//   providers      the country each operator is based in
//   models/<id>/endpoints  only for the models in agent-model-catalog-reviewed.ts

const origin = 'https://openrouter.ai/api/v1'
export const catalogSources = {
  models: `${origin}/models`,
  endpoints: `${origin}/endpoints/zdr`,
  providers: `${origin}/providers`,
}
export const reviewedSource = (model: string) => `${origin}/models/${model}/endpoints`

const list = (least: number) => z.object({ data: z.array(z.unknown()).min(least).max(20_000) })
const amount = z.string().pipe(DecimalAmount)
const Pricing = z.object({
  // Endpoint rates already include any temporary discount.
  discount: z
    .union([z.number().min(0).max(1), z.string().regex(/^(?:0(?:\.\d+)?|1(?:\.0+)?)$/)])
    .nullish(),
  prompt: amount,
  completion: amount,
  input_cache_read: amount.optional(),
  input_cache_write: amount.optional(),
  request: amount.optional(),
  overrides: z
    .array(
      z.object({
        min_prompt_tokens: z.int().positive().optional(),
        prompt: amount.optional(),
        completion: amount.optional(),
        input_cache_read: amount.optional(),
        input_cache_write: amount.optional(),
      }),
    )
    .max(50)
    .optional(),
})
type Pricing = z.infer<typeof Pricing>
const Model = z.object({
  id: ModelName,
  canonical_slug: ModelName,
  name: z.string().min(1).max(200),
  created: z.int().positive(),
  context_length: z.int().positive(),
  architecture: z.object({ output_modalities: z.array(z.string()) }),
  pricing: Pricing,
  supported_parameters: z.array(z.string()),
  expiration_date: z.unknown().optional(),
  alias_target: z.unknown().optional(),
  benchmarks: z.object({
    artificial_analysis: z.object({ intelligence_index: z.number().min(0).max(100) }),
  }),
})
type Model = z.infer<typeof Model>
const Endpoint = z.object({
  model_id: ModelName,
  provider_name: z.string().min(1).max(80),
  tag: z.string().min(1).max(100),
  safety_retention: z.boolean().optional(),
  context_length: z.int().positive(),
  pricing: Pricing,
  supported_parameters: z.array(z.string()),
  status: z.number().optional(),
})
type Endpoint = z.infer<typeof Endpoint>
const country = /^[A-Z]{2}$/
const Provider = z.object({
  name: z.string(),
  headquarters: z.string().nullish(),
  datacenters: z.array(z.string()).nullish(),
})
type Provider = z.infer<typeof Provider>

const Reviewed = z.object({ data: z.object({ endpoints: z.array(z.unknown()).max(1000) }) })

export type CatalogData = {
  models: unknown
  endpoints: unknown
  providers: unknown
  // Endpoints of the reviewed models, in the shape of the other lists.
  reviewed: unknown
}

export const catalogRules = {
  contextTokens: 128_000,
  // Share of the best score. Below it a model fails our agents too often.
  minimumScore: 1 / 3,
  strongScore: 0.9,
  cheapRunUsd: '0.05',
  perMaker: 4,
  // Operators of one order, cheapest first.
  operators: 12,
  priceJump: 150n, // percent
  heldMs: 2 * 86_400_000,
  // How long an order at a price of the previous list is still accepted.
  earlierMs: 2 * 86_400_000,
}
// Some makers name a preview only in the release or in the title.
const unfinished = /(^|[^a-z])(alpha|beta|exp|experimental|preview)([^a-z]|$)/i

const makerOf = (id: string) => id.slice(0, id.indexOf('/'))
// The name without version numbers and dates: gpt-6.3-astra becomes gpt-astra.
export function seriesOf(id: string) {
  const [maker = '', name = ''] = id.split('/')
  const words = name
    .split('-')
    .map((word) => word.replace(/(?<!\d|\d\.)\d+(?:\.\d+)*$/, ''))
    .filter((word) => word && word !== 'v')
  return maker + '/' + words.join('-')
}

const perMillion = (value: string) => decimal(units(value) * 1_000_000n, scale)
const rates = (p: {
  prompt: string
  completion: string
  input_cache_read?: string | undefined
  input_cache_write?: string | undefined
}): ModelRates => ({
  inputUsdPer1M: perMillion(p.prompt),
  outputUsdPer1M: perMillion(p.completion),
  cacheReadUsdPer1M: perMillion(p.input_cache_read ?? p.prompt),
  cacheWriteUsdPer1M: perMillion(p.input_cache_write ?? p.prompt),
})
type Tariff = { base: ModelRates; steps: Map<number, ModelRates> }
// Any condition other than the input length, such as the time of day, counts
// at its dearest value. So a reservation holds at every hour.
function tariff(p: Pricing): Tariff {
  let base = rates(p)
  const steps = new Map<number, ModelRates>()
  const all = (p.overrides ?? []).map((o) => ({
    from: o.min_prompt_tokens,
    rates: rates({
      prompt: o.prompt ?? p.prompt,
      completion: o.completion ?? p.completion,
      input_cache_read: o.input_cache_read ?? p.input_cache_read,
      input_cache_write: o.input_cache_write ?? p.input_cache_write,
    }),
  }))
  for (const o of all) if (!o.from) base = highestRates(base, o.rates)
  for (const o of all) if (o.from) steps.set(o.from, highestRates(steps.get(o.from) ?? base, o.rates))
  return { base, steps }
}
export function toPrice(
  model: Pick<Model, 'id' | 'canonical_slug'>,
  route: AgentModelPrice['route'],
  offers: Tariff[],
): AgentModelPrice {
  const [first, ...rest] = offers
  const base = rest.reduce((a, b) => highestRates(a, b.base), first!.base)
  const from = [...new Set(offers.flatMap((o) => [...o.steps.keys()]))].sort((a, b) => a - b)
  let last = base
  return {
    version: 1,
    model: model.id,
    release: model.canonical_slug,
    route,
    ...base,
    steps: from.map((fromTokens) => {
      last = offers.reduce((a, o) => highestRates(a, o.steps.get(fromTokens) ?? a), last)
      return { fromTokens, ...last }
    }),
  }
}

export { Model, Endpoint, Reviewed, tariff, unfinished, covers }

const stores = (m: { storage: ModelStorage }) => m.storage.kind !== 'none'
const cost = (price: AgentModelPrice) => units(typicalRunUsd(price))
type Usable = Omit<CatalogModel, 'tier'> & { makerId: string }

const covers = (operator: string, tag: string) => tag === operator || tag.startsWith(operator + '/')
// The most private operators a model has. A missing statement counts as storage.
function privateEndpoints(model: string, listed: Endpoint[], reviewed: Endpoint[]) {
  const guarded = listed.filter((e) => e.safety_retention !== false)
  // A base name also reaches the regions below it.
  const none = listed.filter(
    (e) => e.safety_retention === false && !guarded.some((g) => covers(e.tag, g.tag)),
  )
  const known = reviewedEndpoints[model]
  const kept = known ? reviewed.filter((e) => known.operators.includes(e.tag)) : []
  const groups: [ModelStorage, Endpoint[]][] = [
    [{ kind: 'none' }, none],
    [{ kind: 'abuse' }, guarded],
    ...(known ? [[{ kind: 'kept', days: known.days }, kept] as [ModelStorage, Endpoint[]]] : []),
  ]
  return groups
}
// Price and operators of one kind of storage. The price covers two operators
// when there are two, so one outage does not stop the agents.
function offer(
  model: Model,
  storage: ModelStorage,
  endpoints: Endpoint[],
  operators: Map<string, Provider>,
) {
  const open = endpoints
    .filter(
      (e) =>
        e.supported_parameters.includes('tools') &&
        e.context_length >= catalogRules.contextTokens &&
        (e.status ?? 0) >= 0 &&
        !units(e.pricing.request ?? '0') &&
        units(e.pricing.prompt) > 0n &&
        units(e.pricing.completion) > 0n,
    )
    .map((e) => ({ host: e.provider_name, tag: e.tag, tariff: tariff(e.pricing) }))
    .map((e) => ({ ...e, cost: cost(toPrice(model, null, [e.tariff])) }))
    .sort((a, b) => (a.cost < b.cost ? -1 : a.cost > b.cost ? 1 : a.host.localeCompare(b.host)))
  const cheapest = open[0]
  if (!cheapest) return null
  const second = open.find((e) => e.host !== cheapest.host) ?? cheapest
  const cap = highestRates(cheapest.tariff.base, second.tariff.base)
  const within = open
    .filter(
      ({ tariff: { base } }) =>
        units(base.inputUsdPer1M) <= units(cap.inputUsdPer1M) &&
        units(base.outputUsdPer1M) <= units(cap.outputUsdPer1M),
    )
    .slice(0, catalogRules.operators)
  const tags = [...new Set(within.map((e) => e.tag))].sort()
  return {
    storage,
    price: toPrice(
      model,
      { storage: storage.kind, operators: tags },
      within.map((e) => e.tariff),
    ),
    hosts: [...new Set(within.map((e) => e.host))].sort().map((name) => {
      const operator = operators.get(name)
      const seat = operator?.headquarters
      return {
        name,
        country: seat && country.test(seat) ? seat : null,
        sites: (operator?.datacenters ?? []).filter((site) => country.test(site)).slice(0, 50),
      }
    }),
  }
}

function read<T extends z.ZodType>(schema: T, raw: unknown, least = 1): z.output<T>[] {
  return list(least)
    .parse(raw)
    .data.flatMap((row) => {
      const parsed = schema.safeParse(row)
      return parsed.success ? [parsed.data] : []
    })
}
export function usableModels(data: CatalogData): Usable[] {
  const operators = new Map(read(Provider, data.providers).map((p) => [p.name, p]))
  const endpoints = Map.groupBy(read(Endpoint, data.endpoints), (e) => e.model_id)
  const reviewed = Map.groupBy(read(Endpoint, data.reviewed, 0), (e) => e.model_id)
  return read(Model, data.models).flatMap((m) => {
    if (
      !/^[a-z0-9][^:]*\/[^:]+$/i.test(m.id) ||
      m.alias_target ||
      m.expiration_date ||
      [m.id, m.canonical_slug, '/' + m.name].some((name) => unfinished.test(name.split('/')[1]!)) ||
      m.architecture.output_modalities.join() !== 'text' ||
      !m.supported_parameters.includes('tools') ||
      m.context_length < catalogRules.contextTokens
    )
      return []
    const offered = privateEndpoints(m.id, endpoints.get(m.id) ?? [], reviewed.get(m.id) ?? [])
      .map(([storage, group]) => offer(m, storage, group, operators))
      .find((o) => o !== null)
    if (!offered) return []
    const colon = m.name.indexOf(': ')
    const makerId = makerOf(m.id)
    return [
      {
        model: m.id,
        release: m.canonical_slug,
        // A release date such as 1214 means nothing to a reader.
        name: m.name
          .slice(colon < 0 ? 0 : colon + 2)
          .replace(/ \d{4}$/, '')
          .slice(0, 100),
        maker: (colon < 0 ? makerId : m.name.slice(0, colon)).slice(0, 60),
        makerId,
        series: seriesOf(m.id),
        score: m.benchmarks.artificial_analysis.intelligence_index,
        contextTokens: m.context_length,
        createdAt: m.created * 1000,
        ...offered,
      },
    ]
  })
}

// Preserve a place for the newest release in these families.
const familyOf = (m: Usable) =>
  /^(anthropic\/claude-(?:opus|sonnet|haiku)|openai\/gpt|google\/gemini)(?:-|$)/.exec(m.series)?.[1]
function replaces(next: Usable, old: Usable) {
  if (next.makerId !== old.makerId || next.model === old.model) return false
  if (stores(next) && !stores(old)) return false
  if (cost(next.price) > cost(old.price)) return false
  if (old.series === next.series + '-pro' && next.createdAt >= old.createdAt) return true
  return next.createdAt > old.createdAt && next.score >= old.score
}
const byScore = (a: Usable, b: Usable) => b.score - a.score || b.createdAt - a.createdAt

const bestScore = (all: readonly Usable[]) => Math.max(0, ...all.map((m) => m.score))
const tierOf = (m: Usable, best: number): CatalogModel['tier'] =>
  m.score >= best * catalogRules.strongScore
    ? 'strong'
    : cost(m.price) <= units(catalogRules.cheapRunUsd)
      ? 'cheap'
      : 'balanced'
export function reduceModels(all: readonly Usable[]) {
  const best = bestScore(all)
  // Compare releases before splitting by storage. A newer release needs its own consent.
  const eligible = all.filter((m) => m.score >= best * catalogRules.minimumScore)
  const latest = [...Map.groupBy(eligible, (m) => m.series).values()].map(
    (series) =>
      series.sort(
        (a, b) => b.createdAt - a.createdAt || b.model.localeCompare(a.model, 'en', { numeric: true }),
      )[0]!,
  )
  const free = rank(
    latest.filter((m) => !stores(m)),
    best,
  )
  const storing = rank(latest, best).filter(stores)
  const makers = new Set([...free, ...storing].map((m) => m.makerId))
  // Models with storage only take the room the others leave. One is always shown.
  return [...makers].flatMap((maker) => {
    const kept = free.filter((m) => m.makerId === maker).slice(0, catalogRules.perMaker)
    const room = Math.max(1, catalogRules.perMaker - kept.length)
    return [...kept, ...storing.filter((m) => m.makerId === maker).slice(0, room)]
  })
}
// The best of every group of a maker first, then its next best.
function rank(all: readonly Usable[], best: number) {
  const current = all.filter((m) => !all.some((other) => replaces(other, m)))
  const earned = current.filter(
    (m) =>
      familiarModel(m.model) ||
      !current.some((o) => o !== m && cost(o.price) <= cost(m.price) && o.score >= m.score),
  )
  const tiered = earned.sort(byScore).map((m) => ({ ...m, tier: tierOf(m, best) }))
  return [...Map.groupBy(tiered, (m) => m.makerId).values()].flatMap((models) => {
    const lead = models.filter((m, i) => models.findIndex((o) => o.tier === m.tier) === i)
    const ranked = [...lead, ...models.filter((m) => !lead.includes(m))]
    if (ranked.length <= catalogRules.perMaker) return ranked
    // Keep room for the newest release even when its score trails an older variant.
    const latest = ranked.filter((m) => {
      const family = familyOf(m)
      return family && !ranked.some((o) => familyOf(o) === family && o.createdAt > m.createdAt)
    })
    return [...latest, ...ranked.filter((m) => !latest.includes(m))]
  })
}

function entry(model: Usable & { tier: CatalogModel['tier'] }): CatalogModel {
  const { makerId, ...rest } = model
  void makerId
  return rest
}
const samePrice = (a: AgentModelPrice, b: AgentModelPrice) =>
  priceProof({ ...a, route: null }).hash === priceProof({ ...b, route: null }).hash

export type CatalogUpdate = { catalog: AgentModelCatalog }
// Null keeps the last good list: the answer was unusable or lost half the models.
export function buildCatalog(
  data: CatalogData,
  excluded: readonly string[],
  previous: AgentModelCatalog | null,
  now: number,
  // Models fixed or selected somewhere. They stay known when superseded.
  inUse: readonly string[] = [],
): CatalogUpdate | null {
  let usable: Usable[]
  try {
    usable = usableModels(data).filter((m) => !excluded.includes(m.release))
  } catch {
    return null
  }
  const models = reduceModels(usable).map(entry)
  if (!models.length || (previous && models.length * 2 < previous.models.length)) return null

  const best = bestScore(usable)
  const before = new Map([
    ...usable
      .filter((m) => inUse.includes(m.model))
      .map((m) => [m.model, entry({ ...m, tier: tierOf(m, best) })] as const),
    ...(previous?.retired ?? []).map((r) => [r.model, r.entry] as const),
    ...(previous?.models ?? []).map((m) => [m.model, m] as const),
  ])
  const successorOf = (old: CatalogModel) => {
    const same = models.filter((m) => m.maker === old.maker)
    const successor = same.find((m) => m.series === old.series)
    if (successor) return successor.model
    const alternatives = same.filter((m) => stores(old) || !stores(m))
    return (alternatives.find((m) => m.tier === old.tier) ?? alternatives[0])?.model
  }
  const retired = [...before.values()]
    .filter((old) => !models.some((m) => m.model === old.model))
    .map((old): RetiredModel => {
      const live = usable.find((m) => m.model === old.model)
      return {
        model: old.model,
        name: old.name,
        maker: old.maker,
        state: live ? 'superseded' : 'withdrawn',
        successor: successorOf(old) ?? null,
        entry: live ? entry({ ...live, tier: old.tier }) : old,
      }
    })
    .sort((a, b) => b.entry.createdAt - a.entry.createdAt)
    .slice(0, 300)

  const held = [...models, ...retired.map((r) => r.entry)].flatMap((m): HeldPrice[] => {
    const old =
      before.get(m.model) ??
      previous?.models.find((o) => o.series === m.series && o.createdAt < m.createdAt)
    if (!old) return []
    const waiting = previous?.held.find((h) => h.model === m.model)
    const accepted = waiting?.price ?? old.price
    const jumped = [{ fromTokens: 0, ...m.price }, ...m.price.steps].some((next) => {
      const was = ratesAt(accepted, next.fromTokens)
      return (['inputUsdPer1M', 'outputUsdPer1M'] as const).some(
        (rate) => units(next[rate]) * 100n > units(was[rate]) * catalogRules.priceJump,
      )
    })
    if (!jumped) return []
    const since = waiting && samePrice(old.price, m.price) ? waiting.since : now
    return now - since >= catalogRules.heldMs ? [] : [{ model: m.model, price: accepted, since }]
  })
  const earlier = earlierPrices(previous, { models, retired, held }, now).filter(
    ({ price }) => !excluded.includes(price.release),
  )
  const result = AgentModelCatalog.safeParse({
    version: 1,
    fetchedAt: now,
    models,
    retired,
    held,
    earlier,
  })
  return result.success ? { catalog: result.data } : null
}

// Prices a run may have been ordered at shortly before this list. An order
// without storage ends at once when the model starts to store.
function earlierPrices(
  previous: AgentModelCatalog | null,
  next: Pick<AgentModelCatalog, 'models' | 'retired' | 'held'>,
  now: number,
): EarlierPrice[] {
  if (!previous) return []
  const open = new Set(orderablePrices(next).map((p) => priceProof(p).hash))
  const storing = new Set(
    [...next.models, ...next.retired.map((r) => r.entry)].filter(stores).map((m) => m.model),
  )
  const until = now + catalogRules.earlierMs
  const ended = orderablePrices(previous).map((price) => ({ price, until }))
  const known = new Set<string>()
  return [...ended, ...previous.earlier.filter((e) => e.until > now)]
    .filter(({ price }) => {
      const { hash } = priceProof(price)
      if (price.route?.storage === 'none' && storing.has(price.model)) return false
      return !open.has(hash) && !known.has(hash) && known.add(hash)
    })
    .slice(0, 1000)
}

export async function fetchCatalogData(send: Transport): Promise<CatalogData> {
  const get = async (url: string): Promise<unknown> =>
    JSON.parse(await send({ url, method: 'GET', headers: { accept: 'application/json' } }))
  const [models, endpoints, providers] = await Promise.all([
    get(catalogSources.models),
    get(catalogSources.endpoints),
    get(catalogSources.providers),
  ])
  // Only reviewed models that still exist. A failure keeps the last good list.
  const listed = new Set(read(z.object({ id: z.string() }), models, 0).map((m) => m.id))
  const reviewed = await Promise.all(
    Object.keys(reviewedEndpoints)
      .filter((model) => listed.has(model))
      .map(async (model) => Reviewed.parse(await get(reviewedSource(model))).data.endpoints),
  )
  return { models, endpoints, providers, reviewed: { data: reviewed.flat() } }
}

export type CatalogStore = {
  // `used` names the models of agents and selections of any organization.
  state(): Promise<{ catalog: AgentModelCatalog | null; excluded: string[]; used: string[] }>
  // False when another worker stored a newer list meanwhile.
  save(catalog: AgentModelCatalog, expected: number | null): Promise<boolean>
}
export const catalogEvery = 86_400_000
// Once a day. A failure keeps the last good list and says so.
export async function refreshCatalog(deps: {
  store: CatalogStore
  send: Transport
  now: number
  afterRefusal?: boolean
}): Promise<
  { status: 'unavailable' | 'invalid' | 'outrun' } | ({ status: 'updated' | 'current' } & CatalogUpdate)
> {
  const { store, send, now } = deps
  const { catalog: previous, excluded, used } = await store.state()
  if (!deps.afterRefusal && previous?.models.length && now - previous.fetchedAt < catalogEvery)
    return { status: 'current', catalog: previous }
  let data: CatalogData
  try {
    data = await fetchCatalogData(send)
  } catch {
    return { status: 'unavailable' }
  }
  const update = buildCatalog(data, excluded, previous, now, used)
  if (!update) return { status: 'invalid' }
  if (!(await store.save(update.catalog, previous?.fetchedAt ?? null))) return { status: 'outrun' }
  return { status: 'updated', ...update }
}
