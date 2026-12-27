import { z } from 'zod'
import type { AiProviderKind } from '@crawlfoundry/contracts/provider-settings'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import { providerSettings as store } from '@crawlfoundry/database'
import {
  Model,
  Endpoint,
  Reviewed,
  catalogSources,
  reviewedSource,
  seriesOf,
  tariff,
  toPrice,
  unfinished,
  covers,
} from '../agent-model-catalog-source.ts'
import { usedRequestUsd } from '../agent-model-catalog.ts'
import { decimal, units } from '../amount.ts'
import { usdText } from './receipt.ts'
import { ProviderError } from '../fault.ts'
import type { Transport } from './provider-http.ts'
import {
  boundedGemini,
  VISIBILITY_MODEL_DEFAULTS,
  ModelId,
  hasTokenRates,
  routedModels,
  searchFeeUsd,
  openRouterTariff,
} from './visibility-models.ts'

type Kind = Exclude<AiProviderKind, 'perplexity'>
type Entry = NonNullable<store.ModelFetch['models']>[number]
const makers = new Set([
  'openai',
  'anthropic',
  'google',
  'perplexity',
  'x-ai',
  'deepseek',
  'mistralai',
  'meta-llama',
])
// Round long cache rates up to the precision of the ledger.
const cachePrice = z
  .string()
  .regex(/^(0|[1-9]\d{0,17})(?:\.\d{1,36})?$/)
  .transform((value) => {
    const [whole, fraction = ''] = value.split('.')
    if (fraction.length <= 18) return value
    const base = units(whole + '.' + fraction.slice(0, 18))
    return decimal(base + (/[1-9]/.test(fraction.slice(18)) ? 1n : 0n))
  })
const extra = {
  request: DecimalAmount.optional(),
  internal_reasoning: DecimalAmount.optional(),
  web_search: DecimalAmount.optional(),
  input_cache_write: cachePrice.optional(),
}
const pricing = Endpoint.shape.pricing.extend({
  ...extra,
  overrides: z
    .array(Endpoint.shape.pricing.shape.overrides.unwrap().element.extend(extra))
    .max(50)
    .optional(),
})
const endpoint = Endpoint.extend({
  pricing,
  max_completion_tokens: z.int().positive().max(100_000_000).nullish(),
})
const publicModel = Model.omit({ benchmarks: true }).extend({
  id: ModelId.regex(/^[a-z0-9-]+\/[a-z0-9][a-z0-9._-]*$/),
  canonical_slug: ModelId,
  pricing,
  created: z.int().positive().max(253402300799),
  supported_parameters: Model.shape.supported_parameters.optional(),
})
type PublicModel = z.infer<typeof publicModel>
const rows = z.object({
  error: z.never().optional(),
  data: z.array(z.looseObject({ id: z.string().min(1).max(256) })).max(4096),
})
const provider = { openai: 'openai', anthropic: 'anthropic', gemini: 'google' }
const directId = (kind: Kind, id: string) => (kind === 'anthropic' ? id.replaceAll('.', '-') : id)

function candidates(kind: Kind, raw: unknown, listed: Map<string, Entry>) {
  const metadata = new Set<string>()
  const found = rows.parse(raw).data.flatMap((item) => {
    const [source, slug] = item.id.split('/')
    if (
      slug &&
      (kind === 'openrouter' || source === provider[kind]) &&
      ('architecture' in item || 'expiration_date' in item || 'alias_target' in item)
    )
      metadata.add(kind === 'openrouter' ? item.id : directId(kind, slug))
    const row = publicModel.safeParse(item).data
    if (!row) return []
    const [makerId = '', id = ''] = row.id.split('/')
    const model = kind === 'openrouter' ? row.id : directId(kind, id)
    if (
      !makers.has(makerId) ||
      !listed.has(model) ||
      (kind !== 'openrouter' && makerId !== provider[kind])
    )
      return []
    return [{ row, makerId, model }]
  })
  const preferred = seriesOf(
    kind === 'openrouter'
      ? VISIBILITY_MODEL_DEFAULTS.openrouter.defaultModel
      : provider[kind] + '/' + VISIBILITY_MODEL_DEFAULTS[kind].defaultModel,
  )
  const rank = ({ id }: PublicModel) =>
    Number(
      seriesOf(id) === preferred ||
        Object.values(routedModels).includes(id) ||
        seriesOf(id) === 'google/gemini-flash',
    )
  const groups = Map.groupBy(found, (m) => m.model)
  const counts = new Map<string, number>()
  function take(key: string, limit: number) {
    const count = counts.get(key) ?? 0
    if (count >= limit) return false
    counts.set(key, count + 1)
    return true
  }
  return {
    metadata,
    selected: found
      .sort(
        (a, b) =>
          rank(b.row) - rank(a.row) ||
          b.row.created - a.row.created ||
          b.model.localeCompare(a.model, 'en', { numeric: true }),
      )
      .filter(
        ({ row, model, makerId }) =>
          groups.get(model)?.length === 1 &&
          supported(kind, model) &&
          !row.alias_target &&
          !row.expiration_date &&
          row.architecture.output_modalities.join() === 'text' &&
          take(seriesOf(row.id), 2) &&
          take(makerId, 5),
      ),
  }
}

function priced(raw: unknown, native: boolean) {
  const entry = endpoint.safeParse(raw).data
  if (!entry || (entry.status ?? 0) < 0 || !entry.supported_parameters.includes('max_tokens')) return
  const p = entry.pricing
  if (!units(p.prompt) || !units(p.completion)) return
  let reasoning = 0n
  let search = 0n
  for (const rate of [p, ...(p.overrides ?? [])]) {
    if (units(rate.request ?? '0')) return
    const thinking = units(rate.internal_reasoning ?? p.internal_reasoning ?? '0')
    if (thinking > units(rate.completion ?? p.completion)) return
    if (thinking > reasoning) reasoning = thinking
    const fee = units(rate.web_search ?? '0')
    if (native && fee > search) search = fee
  }
  // Exa replaces native search. Reserve a full extra window for unproven thinking limits.
  if (reasoning && !entry.max_completion_tokens) return
  if (native && p.web_search === undefined) return
  const reserve = reasoning * BigInt(entry.max_completion_tokens ?? 0)
  return { ...entry, rates: tariff(p), reserve, search }
}

type Offer = NonNullable<ReturnType<typeof priced>>
function availableRoutes(e: Offer, endpoints: (Offer | undefined)[], kind: Kind) {
  if (kind !== 'openrouter') return [e]
  // A base tag also reaches cheaper variants permitted by max_price.
  return endpoints.filter(
    (other): other is Offer =>
      !!other &&
      covers(e.tag, other.tag) &&
      units(other.rates.base.inputUsdPer1M) <= units(e.rates.base.inputUsdPer1M) &&
      units(other.rates.base.outputUsdPer1M) <= units(e.rates.base.outputUsdPer1M),
  )
}
function route(kind: Kind, row: PublicModel, raw: unknown, fetchedAt: number) {
  const native = row.id === 'perplexity/sonar'
  if (row.id.startsWith('perplexity/') && !native) return
  const endpoints = Reviewed.parse(raw).data.endpoints
  const tags = endpoints.map((x) => z.object({ tag: z.string() }).safeParse(x).data?.tag)
  const offers = endpoints.map((x) => priced(x, native))
  const maker = row.id.split('/')[0]!
  const manufacturer = (tag: string) =>
    tag === maker ||
    (maker === 'google' && ['google-ai-studio', 'google-vertex/global'].includes(tag)) ||
    (maker === 'x-ai' && tag === 'xai') ||
    (maker === 'mistralai' && tag === 'mistral')
  if (kind !== 'openrouter' && tags.filter((t) => t && manufacturer(t)).length !== 1) return
  const options = offers.flatMap((e) => {
    if (!e || e.model_id !== row.id || /\/(flex|fast|priority|spot)$/.test(e.tag)) return []
    if (tags.some((t, i) => t && covers(e.tag, t) && (!offers[i] || offers[i]?.model_id !== row.id)))
      return []
    const own = manufacturer(e.tag)
    if (!own && (kind !== 'openrouter' || native)) return []
    const routes = availableRoutes(e, offers, kind)
    const price = toPrice(
      row,
      null,
      routes.map((r) => r.rates),
    )
    if (kind === 'anthropic' || kind === 'openai') {
      // Direct cache writes cost at least 1.25 times ordinary input.
      for (const rate of [price, ...price.steps]) {
        const minimum = (units(rate.inputUsdPer1M) * 5n + 3n) / 4n
        if (units(rate.cacheWriteUsdPer1M) < minimum) rate.cacheWriteUsdPer1M = decimal(minimum)
      }
    }
    if ([price.inputUsdPer1M, price.outputUsdPer1M].some((value) => usdText(Number(value)) !== value))
      return []
    const worst = price.steps.at(-1) ?? price
    const input = units(worst.inputUsdPer1M)
    const write = units(worst.cacheWriteUsdPer1M)
    const writes = routes.some((r) =>
      [r.pricing, ...(r.pricing.overrides ?? [])].some((p) => p.input_cache_write !== undefined),
    )
    // Router cache writes can be additional. Direct APIs replace the input charge.
    const cached = kind === 'openrouter' && writes ? input + write : input
    const ceiling = [cached, write, units(worst.cacheReadUsdPer1M)].reduce((a, b) => (a > b ? a : b))
    const reserve = routes.reduce((max, r) => (r.reserve > max ? r.reserve : max), 0n)
    const search = routes.reduce((max, r) => (r.search > max ? r.search : max), 0n)
    if (reserve && kind !== 'openrouter') return []
    const result = store.MeasurementTariff.safeParse({
      price,
      context: Math.max(row.context_length, ...routes.map((r) => r.context_length)),
      endpoint: e.tag,
      retention: routes.some((r) => r.safety_retention === undefined)
        ? 'unknown'
        : routes.some((r) => r.safety_retention)
          ? 'safety'
          : 'none',
      host: e.provider_name,
      worstInput: decimal(ceiling),
      worstOutput: worst.outputUsdPer1M,
      ...(reserve && { reasoningUsd: decimal(reserve) }),
      searchUsd: native ? decimal(search) : searchFeeUsd(kind, row.id),
      fetchedAt,
    }).data
    if (!result) return []
    const cost = units(usedRequestUsd(price, { inputTokens: 1000, outputTokens: 500 }))
    return [{ result, own, cost }]
  })
  return options.sort(
    (a, b) =>
      Number(b.own) - Number(a.own) ||
      Number(a.cost - b.cost) ||
      a.result.endpoint.localeCompare(b.result.endpoint),
  )[0]?.result
}

// Public text without control characters or a character cut in half.
const label = (text: string, limit: number) =>
  text
    .slice(0, limit)
    .replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, '')
    .trim()

async function get(send: Transport, url: string, maxBytes: number) {
  const raw = await send({ method: 'GET', url })
  if (Buffer.byteLength(raw) > maxBytes) throw new ProviderError('invalid')
  return JSON.parse(raw) as unknown
}

export function supported(kind: Kind, model: string) {
  if (
    !ModelId.safeParse(model).success ||
    /[:~]/.test(model) ||
    unfinished.test(model.split('/').at(-1)!) ||
    /(?:^|[-/])(rc\d*|pre|early-access|experimental|preview\d*)(?:-|$)/.test(model) ||
    /(?:^|[-/])(batch|free|audio|voxtral|image|video|realtime|transcribe|tts|codex|codestral|devstral|coder|code|guard|safeguard|cyber)(?:-|$)/i.test(
      model,
    )
  )
    return false
  if (kind === 'gemini') return boundedGemini(model)
  if (kind === 'openai')
    return /^gpt-\d/.test(model) && !/(audio|image|realtime|search|transcribe)/.test(model)
  if (kind === 'anthropic') return /^claude-(sonnet|haiku|opus)-\d/.test(model)
  if (model.startsWith('perplexity/')) return model === routedModels.perplexity
  return makers.has(model.split('/')[0]!) && model.includes('/')
}
export async function collectPrices(
  kind: Kind,
  entries: Entry[],
  send: Transport,
  publicList?: unknown,
) {
  const listed = new Map(entries.map((row) => [row.model, row]))
  const raw = publicList ?? (await get(send, catalogSources.models, 8 * 1024 * 1024))
  const { selected, metadata } = candidates(kind, raw, listed)
  const fetchedAt = Date.now()
  const models: Entry[] = []
  for (const { model, row } of selected) {
    const colon = row.name.indexOf(': ')
    if (colon < 1) continue
    const name = label(row.name.slice(colon + 2), 120)
    const maker = label(row.name.slice(0, colon), 64)
    if (!name || !maker) continue
    const entry = { model, name, maker, createdAt: row.created * 1000 }
    if (kind !== 'openrouter' && hasTokenRates(model) && model !== 'claude-haiku-5-5') {
      models.push(entry)
      continue
    }
    const detail = await get(send, reviewedSource(row.id), 512 * 1024)
    const tariff = route(kind, row, detail, fetchedAt)
    if (tariff) models.push({ ...entry, tariff })
  }
  // Older lists can lack public metadata. Only maintained rates survive that case.
  for (const entry of entries) {
    if (models.some((m) => m.model === entry.model)) continue
    if (kind === 'openrouter' ? openRouterTariff(entry.model) : hasTokenRates(entry.model)) {
      if (metadata.has(entry.model) || !supported(kind, entry.model)) continue
      const maker = kind === 'openrouter' ? entry.model.split('/')[0] + '/' : ''
      if (models.filter((m) => m.model.startsWith(maker)).length >= 5) continue
      const series = (id: string) => seriesOf(maker ? id : 'direct/' + id)
      if (models.filter((m) => series(m.model) === series(entry.model)).length >= 2) continue
      models.push(entry)
    }
  }
  return models
}
