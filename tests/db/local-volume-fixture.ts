// Orders for search volume of one town, answered by the played supplier in its real format.
import { randomUUID } from 'node:crypto'
import type { QuoteLocalVolume } from '@crawlfoundry/contracts/local-volume'
import { buyLocalVolume, quoteLocalVolume, simulateLocalVolume } from '@crawlfoundry/core/local-volume'
import { MarketSupplier } from '@crawlfoundry/core/market-supplier'
import type { ProviderRequest, Transport } from '@crawlfoundry/core/providers'
import { localVolumeProcessor } from '@crawlfoundry/worker/local-volume'
import { accountPace } from '../../packages/core/src/providers/dataforseo-client.ts'
import type { TestSystem } from '../setup.ts'
import { marketSupplier } from './market-channel-fixture.ts'

accountPace.sleep = () => Promise.resolve()
export const town = 1004234
export const paid = ({ url }: ProviderRequest) => url.endsWith('/search_volume/live')

export async function towns(t: Pick<TestSystem, 'admin'>) {
  await t.admin.query(
    `INSERT INTO data.market_place(code,country,name,kind,search,volume,results,edition)
     SELECT $1+n,'DE','Teststadt'||n||',Testland,Germany','City','teststadt'||n,true,true,'2026-12-01'
     FROM generate_series(0,11) n`,
    [town],
  )
}
// The own account of the operator, open for keyword figures.
export function account(t: TestSystem, from = marketSupplier(t, t.fixture.a), keywords = true) {
  return MarketSupplier.parse({ ...from, dataforseo: { ...from.dataforseo, keywords } })
}
// The same account after the operator changed the exchange rate.
export const otherRate = (from: MarketSupplier, eurPerUsd: string) =>
  MarketSupplier.parse({
    ...from,
    dataforseo: { ...from.dataforseo, eurPerUsd },
    domainSnapshot: undefined,
    marketLinks: undefined,
  })

export const ask = (phrases: string[], more: Partial<QuoteLocalVolume> = {}): QuoteLocalVolume => ({
  market: 'DE',
  language: 'de',
  place: town,
  refresh: false,
  source: { kind: 'phrases', phrases },
  ...more,
})
type Quote = Awaited<ReturnType<typeof quoteLocalVolume>>
export const consent = ({ offer }: Quote) => ({
  id: offer!.id,
  confirmed: true as const,
  priceVersion: offer!.priceVersion,
  maximumCents: offer!.maximumCents,
  ...(offer!.pricing && { externalUsd: offer!.pricing.externalUsd }),
})
export async function order(
  t: TestSystem,
  config: MarketSupplier,
  phrases: string[],
  more: Partial<QuoteLocalVolume> = {},
) {
  const { a, owner } = t.fixture
  const quote = await quoteLocalVolume(t.app, owner, a, ask(phrases, more), config)
  return (await buyLocalVolume(t.app, owner, a, consent(quote), config)).id
}

// replace gets each paid request and may answer it in another way.
export function supplier(replace?: (request: ProviderRequest, played: Transport) => Promise<string>) {
  const played = simulateLocalVolume()
  const sent: ProviderRequest[] = []
  const send: Transport = (request) => {
    if (!paid(request)) return played(request)
    sent.push(request)
    return replace ? replace(request, played) : played(request)
  }
  return { sent, send }
}
export const refusal = (code: number, cost = 0) =>
  JSON.stringify({ status_code: code, cost, tasks_count: 0, tasks_error: 0, tasks: [] })

export const run = (
  worker: Awaited<ReturnType<TestSystem['worker']>>,
  config: MarketSupplier,
  send: Transport,
  stop = new AbortController().signal,
): ReturnType<typeof localVolumeProcessor> => localVolumeProcessor(worker, stop, { config, send })

export async function row(t: Pick<TestSystem, 'admin'>, id: string) {
  const { rows } = await t.admin.query<{
    state: string
    failure: string | null
    charged: number | null
    tries: number
    sent: boolean
    settled: boolean
    delivered: number
    undelivered: number
    kept: boolean
  }>(
    `SELECT state,failure,charged,cardinality(tried_at) AS tries,sent_at IS NOT NULL AS sent,
       settled_at IS NOT NULL AS settled,delivered,undelivered,answer IS NOT NULL AS kept
     FROM jobs.local_volume_order WHERE id=$1`,
    [id],
  )
  return rows[0]
}
export const soon = (t: Pick<TestSystem, 'admin'>) =>
  t.admin.query('UPDATE jobs.local_volume_order SET next_check_at=1 WHERE next_check_at IS NOT NULL')
// Lets time pass for one accepted order without waiting for it.
export const pass = (t: Pick<TestSystem, 'admin'>, id: string, ms: number) =>
  t.admin.query(
    `UPDATE jobs.local_volume_order SET created_at=created_at-$2::bigint,expires_at=expires_at-$2::bigint,
       accepted_at=accepted_at-$2::bigint,send_by=send_by-$2::bigint,sent_at=sent_at-$2::bigint,
       settled_at=settled_at-$2::bigint,next_check_at=1,lease_until=NULL WHERE id=$1`,
    [id, ms],
  )
export type Lost = { t: Pick<TestSystem, 'admin'>; id: string; phrase: string; place: number }
// The list of the supplier with the one task of this order.
export async function listing(
  { t, id, phrase, place }: Lost,
  change: Record<string, unknown> = {},
  cost = '0.09',
) {
  const { rows } = await t.admin.query<{ sent: string }>(
    'SELECT sent_at::text AS sent FROM jobs.local_volume_order WHERE id=$1',
    [id],
  )
  const posted = new Date(Number(rows[0]!.sent)).toISOString().slice(0, 19).replace('T', ' ')
  const found = {
    id: randomUUID(),
    url: 'v3/keywords_data/google_ads/search_volume/live',
    status: '20000',
    // The supplier names amounts as numbers.
    cost: Number(cost),
    datetime_posted: posted + ' +00:00',
    metadata: {
      ...{ api: 'keywords_data', function: 'search_volume', se: 'google_ads' },
      ...{ location_code: place, language_code: 'de', tag: id, keywords: [phrase], ...change },
    },
  }
  return JSON.stringify({
    ...{ status_code: 20000, cost: 0, tasks_count: 1, tasks_error: 0 },
    tasks: [
      {
        ...{ status_code: 20000, cost: 0, path: ['v3', 'keywords_data', 'id_list'], result_count: 1 },
        result: [found],
      },
    ],
  })
}
export const looking =
  (send: Transport, list: () => Promise<string>): Transport =>
  (request) =>
    request.url.endsWith('/id_list') ? list() : send(request)

export const fresh = () => 'begriff ' + randomUUID().slice(0, 8)
export async function opened(t: TestSystem) {
  const worker = await t.worker()
  return { worker, [Symbol.asyncDispose]: () => worker.close() }
}
