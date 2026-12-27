import { z } from 'zod'
import type { DataSupplier } from '@crawlfoundry/contracts/data-suppliers'
import { normalize, Statistics, type Intent, type KeywordId } from '@crawlfoundry/contracts/keywords'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import type { Preferences } from '@crawlfoundry/contracts/settings'
import { basis } from '../keyword-quote.ts'
import { prepareKeywordData, type KeywordDataBatch, type KeywordDataRequest } from './keyword-data.ts'
import type { Observation } from './keyword-data-values.ts'
import type { Transport } from './provider-http.ts'
import { seRankingPost, seRankingReceipt, type SeRankingAnswer } from './seranking.ts'

// What each supplier brings for one kind of data (docs/adr/0022-data-suppliers.md). The caller owns
// authorization, credentials, the binding maximum and the durable record of what left.
export type DataSupply<Request, Terms, Rates, Answer, Proof, Settled> = {
  // The most a request costs, in the unit the supplier bills.
  quote: (size: { count: number }, rates: Rates) => { unit: 'USD' | 'credits'; maximum: string }
  // The one paid request. It never throws and is never repeated.
  submit: (send: Transport, request: Request, terms: Terms) => Promise<Answer>
  // Asks for a result that was ordered. Null: the answer already is the result.
  poll: ((send: Transport, request: Request, order: string) => Promise<Answer>) | null
  // What became of a request without an answer, from the free proof of the supplier.
  recover: (request: Request, proof: Proof) => Settled
  // One observation for each target, in their order. Null: the answer cannot be read.
  read: (request: Request, answer: Answer) => Observation[] | null
}

// Orders of the first supplier keep their own engine (keyword-worker.ts). This only names its parts.
const dataforseo: DataSupply<
  KeywordDataRequest,
  void,
  RateCard,
  KeywordDataBatch,
  string,
  KeywordDataBatch
> = {
  quote: ({ count }, rates) => ({
    unit: 'USD',
    maximum: basis(rates, 'metrics', null, count).purchase.total,
  }),
  submit: (send, request) => prepareKeywordData(request).submit(send),
  poll: null,
  recover: (request, raw) => prepareKeywordData(request).recover(raw),
  read: (_, { items }) =>
    items.map(({ state, ...item }) => ({
      ...item,
      state: state === 'pending' || state === 'acceptance_unknown' ? 'failed' : state,
    })),
}

export type SecondMetrics = {
  // Region of the supplier's data.
  source: string
  targets: { id: KeywordId; phrase: string }[]
}
// The supplier names countries like ISO 3166, only the United Kingdom differently.
export const seRankingSource = (market: Preferences['market']) =>
  market === 'GB' ? 'uk' : market.toLowerCase()
// Its documentation names 100 credits for a request and 10 for a keyword. The larger one binds.
export const seRankingUnits = (keywords: number) => Math.max(100, keywords * 10)

export const SeRankingFigures = z.object({
  keyword: z.string().max(1024),
  volume: z.number().nonnegative().nullish(),
  difficulty: z.number().min(0).max(100).nullish(),
  competition: z.number().min(0).max(1).nullish(),
  cpc: z.number().nonnegative().max(1000000).nullish(),
  intents: z.array(z.string().max(20).catch('')).max(20).nullish().catch(null),
  history_trend: z
    .record(z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])-01$/), z.number().nonnegative())
    .nullish(),
})
export const SeRankingRow = SeRankingFigures.extend({ is_data_found: z.boolean() })
// Local can supplement the primary intent without changing existing filters.
const intents = new Map<string, Intent | 'local'>([
  ['I', 'informational'],
  ['N', 'navigational'],
  ['C', 'commercial'],
  ['T', 'transactional'],
  ['L', 'local'],
])
export function seRankingStatistics(row: z.infer<typeof SeRankingFigures>): Observation {
  const whole = (value: number | null | undefined, factor = 1) =>
    value == null ? null : Math.round(value * factor)
  const known = (row.intents ?? []).flatMap<Intent | 'local'>((code) => intents.get(code) ?? [])
  const intent = known.find((item) => item !== 'local') ?? null
  const additionalIntents = [...new Set(known)].filter((item) => item !== intent)
  const metrics = {
    volume: whole(row.volume),
    difficulty: whole(row.difficulty),
    competition: whole(row.competition, 100),
    // The documentation does not name the currency of its click prices, so none is shown.
    cpc: null,
    intent,
    trend: Object.entries(row.history_trend ?? {})
      .map(([month, volume]) => ({ month, volume: Math.round(volume) }))
      .sort((a, b) => a.month.localeCompare(b.month))
      .slice(-24),
  }
  const parsed = Statistics.safeParse(metrics)
  // A secondary intent alone cannot turn an empty receipt into a billable delivery.
  if (parsed.success) {
    if (additionalIntents.length) parsed.data.additionalIntents = additionalIntents
    return { state: 'complete', metrics: parsed.data }
  }
  return {
    state: metrics.volume === null && !metrics.trend.length ? 'empty' : 'failed',
  }
}

const seranking: DataSupply<
  SecondMetrics,
  { key: string },
  void,
  SeRankingAnswer,
  { before: number; after: number },
  ReturnType<typeof seRankingReceipt>
> = {
  quote: ({ count }) => ({ unit: 'credits', maximum: String(seRankingUnits(count)) }),
  submit: (send, { source, targets }, { key }) =>
    seRankingPost(send, key, 'keywords/export?source=' + source, {
      keywords: targets.map(({ phrase }) => phrase),
    }),
  poll: null,
  recover: ({ targets }, proof) => seRankingReceipt(seRankingUnits(targets.length), proof),
  read(request, answer) {
    if (answer.state !== 'answered') return null
    let rows: unknown[]
    try {
      rows = z.array(z.unknown()).max(5000).parse(JSON.parse(answer.raw))
    } catch {
      return null
    }
    const found = new Map<string, Observation>()
    const wanted = new Set(request.targets.map(({ phrase }) => normalize(phrase)))
    for (const raw of rows) {
      const row = SeRankingRow.safeParse(raw)
      if (!row.success) continue
      const key = normalize(row.data.keyword)
      // A term nobody asked for or one named twice belongs to no target.
      if (!wanted.has(key) || found.has(key)) return null
      found.set(key, row.data.is_data_found ? seRankingStatistics(row.data) : { state: 'empty' })
    }
    // What the answer does not name stays open. It is no proof of missing data.
    return request.targets.map(({ phrase }) => found.get(normalize(phrase)) ?? { state: 'failed' })
  },
}
export const keywordMetricSupplies = { dataforseo, seranking } as const satisfies Record<
  DataSupplier,
  unknown
>
