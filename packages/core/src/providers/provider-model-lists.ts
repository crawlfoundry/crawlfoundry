import { catalogSources, seriesOf } from '../agent-model-catalog-source.ts'
import { collectPrices, supported } from './measurement-tariffs.ts'
import { z } from 'zod'
import {
  AiSettings,
  ProviderModelList,
  type AiProviderKind,
  type ProviderModel,
} from '@crawlfoundry/contracts/provider-settings'
import {
  providerSettings as store,
  type Database,
  type Principal,
  type Tx,
} from '@crawlfoundry/database'
import { eurOfCents, eurOfUsd } from '../amount.ts'
import { fitsAnswerPrice } from '../visibility-terms.ts'
import { Fault, ProviderError } from '../fault.ts'
import { providerHttp, type ProviderRequest, type Transport } from './provider-http.ts'
import { visibilityMaximumUsd } from './visibility-limits.ts'
import {
  DEFAULT_EUR_PER_USD,
  VISIBILITY_MODEL_DEFAULTS,
  computeUsageUsd,
  hasTokenRates,
  openAiMaximumUsd,
  openRouterMaximumUsd,
  openRouterTariff,
  routedModels,
  visibilityModelIds,
  typicalPrice,
  usdToMaximumCents,
  tariffAge,
  currentTariff,
  type StoredTariff,
} from './visibility-models.ts'

type Kind = AiProviderKind
type Entry = NonNullable<store.ModelFetch['models']>[number] & { misses?: number | undefined }
function maximumUsd(kind: Kind, model: string, search: boolean, tariff?: StoredTariff) {
  const tokens = VISIBILITY_MODEL_DEFAULTS[kind].outputTokens
  if (kind === 'openrouter' || kind === 'perplexity')
    return openRouterMaximumUsd(model, tokens, search, tariff)
  if (kind === 'openai') return openAiMaximumUsd(model, tokens, search, tariff)
  return visibilityMaximumUsd(kind, model, tokens, search, {}, tariff)
}
function typicalUsd(kind: Kind, model: string, tariff?: StoredTariff, rate = DEFAULT_EUR_PER_USD) {
  if (kind === 'perplexity' && model !== routedModels.perplexity) return null
  const maximum = maximumUsd(kind, model, true, tariff)
  if (!maximum || (tariff && !fitsAnswerPrice(maximum, rate))) return null
  if (kind === 'openrouter' || kind === 'perplexity')
    return openRouterTariff(model, tariff)?.estimatedUsd
  if (!tariff && !hasTokenRates(model)) return null
  return tariff
    ? typicalPrice(tariff)
    : computeUsageUsd(kind, model, { inputTokens: 1000, outputTokens: 500, searchCalls: 1 })
}
// The planner has no provider key. Store both search policies with the public price.
function pricedModel(kind: Exclude<Kind, 'perplexity'>, row: Entry): Entry | undefined {
  const { model, tariff } = row
  const typical = typicalUsd(kind, model, tariff)
  if (!typical) return
  if (!tariff) return row
  const prices = (typical: string, rate?: StoredTariff) => ({
    typical,
    search: maximumUsd(kind, model, true, rate)!,
    plain: maximumUsd(kind, model, false, rate),
  })
  const fixed = kind === 'openrouter' && openRouterTariff(model)
  return {
    ...row,
    prices: prices(typical, tariff),
    ...(fixed && {
      fallback: prices(fixed.estimatedUsd ?? VISIBILITY_MODEL_DEFAULTS.openrouter.estimatedUsd),
    }),
  }
}

// Only public model names leave the planner. Share the list and any identical endpoint request.
export function measurementRefresh(given?: Transport) {
  const send = modelTransport(given)
  const pending = new Map<string, Promise<Entry | undefined>>()
  type Stale = Awaited<ReturnType<typeof store.staleMeasurements>>
  async function lookup({ kind, model }: Stale[number]) {
    try {
      const [row] = await collectPrices(kind, [{ model, createdAt: null }], send)
      return row?.tariff ? pricedModel(kind, row) : undefined
    } catch {
      return undefined
    }
  }
  return async (schedule: string, slot: number, stale: Stale) => {
    const prices = await Promise.all(
      stale.map((prior) => {
        const key = prior.kind + ':' + prior.model
        const result = pending.get(key) ?? lookup(prior)
        pending.set(key, result)
        return result
      }),
    )
    return async (tx: Tx) => {
      for (const [i, price] of prices.entries()) {
        if (price) await store.renewMeasurement(tx, schedule, slot, stale[i]!, price)
      }
    }
  }
}

function known(kind: Kind): Entry[] {
  return visibilityModelIds()
    .filter((model) => typicalUsd(kind, model))
    .map((model) => ({ model, createdAt: null }))
}

const fixedNames: Record<string, [string, string]> = {
  'gpt-6-luna': ['OpenAI', 'GPT-6 Luna'],
  'gpt-6.2-sol': ['OpenAI', 'GPT-6.2 Sol'],
  'gpt-6.3-astra': ['OpenAI', 'GPT-6.3 Astra'],
  'gemini-2.5-flash-lite': ['Google', 'Gemini 2.5 Flash-Lite'],
  'claude-sonnet-5-6': ['Anthropic', 'Claude Sonnet 5.6'],
  'claude-sonnet-5-5': ['Anthropic', 'Claude Sonnet 5.5'],
  'claude-opus-5-6': ['Anthropic', 'Claude Opus 5.6'],
  'claude-opus-5-5': ['Anthropic', 'Claude Opus 5.5'],
  'openai/gpt-6-luna': ['OpenAI', 'GPT-6 Luna'],
  'openai/gpt-5.2': ['OpenAI', 'GPT-5.2'],
  'openai/gpt-5-mini': ['OpenAI', 'GPT-5 Mini'],
  'openai/gpt-4o-mini': ['OpenAI', 'GPT-4o Mini'],
  'anthropic/claude-haiku-5.5': ['Anthropic', 'Claude Haiku 5.5'],
  'perplexity/sonar': ['Perplexity', 'Sonar'],
}
const id = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[!-~]+$/)
const seconds = z.int().positive().max(253402300799)
const token = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[A-Za-z0-9._~+/=-]+$/)
const data = z.object({
  error: z.never().optional(),
  data: z.array(z.object({ id, created: seconds.optional() })).max(4096),
  has_more: z.literal(false).optional(),
})
const claude = z.object({
  error: z.never().optional(),
  data: z.array(z.object({ id, created_at: z.iso.datetime({ offset: true }).optional() })).max(1000),
  has_more: z.boolean(),
  last_id: id.nullish(),
})
const google = z.object({
  error: z.never().optional(),
  models: z
    .array(
      z.object({
        name: id.startsWith('models/').min(8),
        supportedGenerationMethods: z.array(id).max(64).optional(),
      }),
    )
    .max(1000),
  nextPageToken: token.optional(),
})
export function listRequest(kind: Exclude<Kind, 'perplexity'>, key: string): ProviderRequest {
  switch (kind) {
    case 'openai':
      return {
        url: 'https://api.openai.com/v1/models',
        headers: { authorization: 'Bearer ' + key },
      }
    case 'gemini':
      return {
        url: 'https://generativelanguage.googleapis.com/v1beta/models',
        headers: { 'x-goog-api-key': key },
      }
    case 'anthropic':
      return {
        url: 'https://api.anthropic.com/v1/models',
        headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      }
    case 'openrouter':
      return { url: catalogSources.models }
  }
}
export function modelPage(kind: Kind, raw: unknown): { rows: Entry[]; next?: string | undefined } {
  if (kind === 'gemini') {
    const result = google.parse(raw)
    return {
      rows: result.models
        .filter(
          (m) =>
            !m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent'),
        )
        .map((m) => ({ model: m.name.slice(7), createdAt: null })),
      next: result.nextPageToken,
    }
  }
  if (kind === 'anthropic') {
    const result = claude.parse(raw)
    return {
      rows: result.data.map((m) => ({
        model: m.id,
        createdAt: m.created_at ? Date.parse(m.created_at) : null,
      })),
      next: result.has_more ? token.parse(result.last_id) : undefined,
    }
  }
  return {
    rows: data
      .parse(raw)
      .data.map((m) => ({ model: m.id, createdAt: m.created ? m.created * 1000 : null })),
  }
}

// One cache for one refresh cycle. Only public, keyless requests are shared.
export function modelTransport(given?: Transport): Transport {
  const publicData = new Map<string, Promise<string>>()
  const lists = given ?? providerHttp(undefined, 10000, true, undefined, 8 * 1024 * 1024)
  const details = given ?? providerHttp(undefined, 10000, true, undefined, 512 * 1024)
  return async (request) => {
    const { url } = request
    if (request.headers || !url.startsWith(catalogSources.models)) return lists(request)
    const hit = publicData.get(url)
    if (hit) return hit
    if (publicData.size >= 41) throw new ProviderError('unavailable')
    const response = Promise.resolve().then(() =>
      (url === catalogSources.models ? lists : details)(request),
    )
    publicData.set(url, response)
    return response
  }
}

// The direct list already proved access. A public outage cannot invalidate it.
async function enrich(
  kind: Exclude<Kind, 'perplexity'>,
  models: Entry[],
  send: Transport,
  raw: unknown,
) {
  try {
    const priced = await collectPrices(kind, models, send, kind === 'openrouter' ? raw : undefined)
    return priced.flatMap((row) => pricedModel(kind, row) ?? [])
  } catch (error) {
    if (kind === 'openrouter') throw error
    return models
      .filter(({ model }) => supported(kind, model))
      .sort((a, b) => Number(hasTokenRates(b.model)) - Number(hasTokenRates(a.model)) || newest(a, b))
      .slice(0, 100)
      .map((row) => (typicalUsd(kind, row.model) ? row : { ...row, unpriced: true }))
  }
}

// Only complete, bounded responses count towards a disappearance.
export async function fetchModels(
  kind: Kind,
  key: string,
  given?: Transport,
  refused?: (error: unknown) => void,
): Promise<store.ModelFetch> {
  if (kind === 'perplexity') return { models: known(kind), problem: null }
  const send = given ?? modelTransport()
  const request = listRequest(kind, key)
  const seen = new Set<string>()
  const cursors = new Set<string>()
  const models: Entry[] = []
  let url = request.url
  let bytes = 0
  for (let n = 0; n < 10; n++) {
    let raw: string
    try {
      raw = await send({ ...request, method: 'GET', url })
    } catch (error) {
      refused?.(error)
      const issue = error instanceof ProviderError ? error.issue : null
      return {
        models: null,
        problem: issue === 'access' ? 'auth' : issue === 'invalid' ? 'invalid' : 'unavailable',
      }
    }
    try {
      bytes += Buffer.byteLength(raw)
      if (bytes > 8 * 1024 * 1024) break
      const parsed: unknown = JSON.parse(raw)
      const { rows, next } = modelPage(kind, parsed)
      for (const row of rows) {
        if (seen.has(row.model) || seen.size >= 4096 || (row.createdAt !== null && row.createdAt <= 0))
          return { models: null, problem: 'invalid' }
        seen.add(row.model)
        models.push(row)
      }
      if (!next) {
        return { models: await enrich(kind, models, send, parsed), problem: null }
      }
      if (next.includes(key) || cursors.has(next)) break
      cursors.add(next)
      url = request.url + (kind === 'gemini' ? '?pageToken=' : '?after_id=') + encodeURIComponent(next)
    } catch (error) {
      if (error instanceof ProviderError && error.issue !== 'invalid')
        return { models: null, problem: 'unavailable' }
      break
    }
  }
  return { models: null, problem: 'invalid' }
}

function family(model: string) {
  return seriesOf(model.includes('/') ? model : 'direct/' + model)
}
function newest(a: Entry, b: Entry) {
  return (
    (b.createdAt ?? 0) - (a.createdAt ?? 0) || b.model.localeCompare(a.model, 'en', { numeric: true })
  )
}
function describe(kind: Kind, rows: Entry[], rate: string, search: boolean): ProviderModel[] {
  const cost = (row: Entry) => typicalUsd(kind, row.model, currentTariff(row.tariff), rate)
  const priced = rows
    .filter((row) => cost(row) || row.unpriced || (kind !== 'openrouter' && row.tariff))
    .sort(newest)
  const live = priced.filter((row) => !row.misses)
  const usable = live.filter(cost)
  const preferred = family(VISIBILITY_MODEL_DEFAULTS[kind].defaultModel)
  const pick =
    usable.find((row) => family(row.model) === preferred) ??
    usable[0] ??
    live[0] ??
    priced.find((row) => row.misses === 1)
  return priced.map((row) => {
    const typical = cost(row)
    const { model, createdAt, misses } = row
    const maximum = typical && maximumUsd(kind, model, search, currentTariff(row.tariff))
    const newer = live.find(
      (other) =>
        family(other.model) === family(model) && newest(other, row) < 0 && (!typical || cost(other)),
    )
    const gone = misses === 2
    const successor = gone ? (newer ?? pick) : newer
    const fallback = fixedNames[model]
    return {
      model,
      name: row.name ?? fallback?.[1] ?? model,
      maker:
        row.maker ??
        fallback?.[0] ??
        (kind === 'gemini' ? 'Google' : kind === 'openai' ? 'OpenAI' : 'Anthropic'),
      recommended: row === pick,
      state: gone ? 'gone' : newer ? 'superseded' : 'offered',
      successor: successor?.model ?? null,
      typicalEur: typical ? eurOfUsd(typical, rate) : null,
      maximumEur: maximum ? eurOfCents(usdToMaximumCents(maximum, rate)) : null,
      createdAt,
    }
  })
}
export async function modelList(db: Database, actor: Principal, kind: Kind): Promise<ProviderModelList> {
  return storedModelList(kind, await store.models(db, actor, kind))
}
export function storedModelList(
  kind: Kind,
  { current, list, routed, routes }: Awaited<ReturnType<typeof store.models>>,
): ProviderModelList {
  const settings = current && AiSettings.parse(current.settings)
  const rows = list?.fetchedAt
    ? list.models.filter((row) => !row.misses || settings?.models.includes(row.model))
    : known(kind)
  // Sonar uses the same OpenRouter tariff and account as the reservation.
  const sonar = routes?.models.find((row) => row.model === routedModels.perplexity)?.tariff
  return ProviderModelList.parse({
    kind,
    via: kind === 'perplexity' ? 'openrouter' : null,
    models: describe(
      kind,
      sonar ? rows.map((row) => ({ ...row, tariff: sonar })) : rows,
      routed
        ? AiSettings.parse(routed.settings).eurPerUsd
        : (settings?.eurPerUsd ?? DEFAULT_EUR_PER_USD),
      kind === 'perplexity' || (settings?.webSearch ?? VISIBILITY_MODEL_DEFAULTS[kind].webSearch),
    ),
    fetchedAt: list?.fetchedAt ?? null,
    nextAt: list?.nextAt ?? null,
    problem: list?.problem ?? null,
  })
}

export function checkSelection(
  kind: Kind,
  models: string[],
  saved: string[],
  available?: Entry[],
  checkingKey = false,
) {
  for (const model of models) {
    if (saved.includes(model)) continue
    const row = available?.find((row) => row.model === model && !row.misses)
    if (row?.unpriced && kind !== 'openrouter' && kind !== 'perplexity') continue
    if (
      checkingKey &&
      kind !== 'perplexity' &&
      supported(kind, model) &&
      (kind !== 'openrouter' || !hasTokenRates(model))
    )
      continue
    if (
      !typicalUsd(kind, model, row?.tariff) ||
      (available && !row) ||
      (row?.tariff && Date.now() - row.tariff.fetchedAt > tariffAge)
    )
      throw new Fault('invalid_request', {
        fields: [{ path: 'settings.models', issue: 'invalid' }],
      })
  }
}

export async function refreshModels(
  db: Database,
  actor: Principal | undefined,
  kind: Kind,
  access: { grantId: string; version: number; apiKey: string },
  send?: Transport,
) {
  const attempt = await store.claimModels(db, actor, kind, access)
  if (!attempt) {
    if (actor) throw new Fault('rate_limited')
    return
  }
  const result = await fetchModels(kind, access.apiKey, send)
  const saved = await store.finishModels(db, actor, kind, access, attempt, result)
  if (!saved && actor) throw new Fault('conflict')
}
