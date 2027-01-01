import { DiscoveryLanguage } from '@crawlfoundry/contracts/keyword-discovery'
import { googleQuestionFields } from './dataforseo-questions.ts'
import { z } from 'zod'
import { isDeepStrictEqual } from 'node:util'
import type { ProviderReceipt } from '@crawlfoundry/contracts/provider-settings'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import { normalize, type Market, type Statistics } from '@crawlfoundry/contracts/keywords'
import { decimal, scale, units } from '../amount.ts'
import { emptyResult, invoiceJson, taskId, withMarket } from './dataforseo-protocol.ts'
import { providerReceipt } from './receipt.ts'
import { findReceipts } from './dataforseo-lookup.ts'
import type { Transport } from './provider-http.ts'
import { rejected } from './keyword-data-protocol.ts'
import { belongsTo } from '@crawlfoundry/contracts/market-snapshots'
import { linkStrength, strength } from './dataforseo-market-values.ts'
import { metrics, resultPage } from './keyword-data-values.ts'
import { locationCodes, products, type ProductKey } from './dataforseo-products.ts'
import type { Bought } from './dataforseo-call.ts'
import { asksMarket, marketCall, type MarketRequest } from './dataforseo-orders.ts'

// Request builders and response readers for the keyword discovery expansions
// (DataForSEO Labs, live endpoints). One request carries exactly one task.
// https://docs.dataforseo.com/v3/dataforseo_labs/google/related_keywords/live/
// https://docs.dataforseo.com/v3/dataforseo_labs/google/keyword_suggestions/live/
// https://docs.dataforseo.com/v3/dataforseo_labs/google/keyword_ideas/live/
// https://docs.dataforseo.com/v3/dataforseo_labs/google/keyword_overview/live/
// https://docs.dataforseo.com/v3/dataforseo_labs/google/ranked_keywords/live/
// https://docs.dataforseo.com/v3/dataforseo_labs/google/domain_intersection/live/

export type DiscoveryRequest =
  | { product: 'metrics'; keywords: string[] }
  | { product: 'relatedKeywords'; keyword: string; limit: number }
  | {
      product: 'keywordSuggestions'
      keyword: string
      limit: number
      questions?: 'pattern' | 'volume' | undefined
    }
  | { product: 'keywordIdeas'; keywords: string[]; limit: number }
  | { product: 'domainSnapshot'; domain: string; limit: number }
  | { product: 'gap'; domain: string; own: string; limit: number }
// Everything an order of this engine can hold.
export type PaidRequest = DiscoveryRequest | MarketRequest
export type DiscoveryProductKey = DiscoveryRequest['product'] & ProductKey

export function requestRows(request: DiscoveryRequest) {
  return request.product === 'metrics' ? request.keywords.length : request.limit
}
// Supplier maximum of one request: the request fee plus every possible row.
export function maximumUsd(request: PaidRequest) {
  if (asksMarket(request)) return marketCall(request).maximumUsd
  const { baseUsd, rowUsd } = products[request.product]
  return decimal(units(baseUsd) + units(rowUsd ?? '0') * BigInt(requestRows(request)), scale)
}

const where = ({ market }: Pick<Market, 'market'>, language: string) => ({
  location_code: locationCodes[market],
  language_code: language,
})
export function body(request: PaidRequest, market: Pick<Market, 'market'>, language: string) {
  const place = where(market, language)
  if (asksMarket(request)) return [marketCall(request).payload(place)]
  switch (request.product) {
    case 'metrics':
      return [{ ...place, keywords: request.keywords }]
    case 'relatedKeywords':
      return [
        {
          ...place,
          keyword: request.keyword,
          depth: 2,
          limit: request.limit,
          include_seed_keyword: false,
        },
      ]
    case 'keywordSuggestions': {
      const base = {
        ...place,
        keyword: request.keyword,
        limit: request.limit,
        include_seed_keyword: false,
      }
      if (!request.questions) return [base]
      const { filters, order_by } = googleQuestionFields(DiscoveryLanguage.parse(language))
      return [{ ...base, filters: request.questions === 'pattern' ? filters[0] : filters, order_by }]
    }
    case 'keywordIdeas':
      return [{ ...place, keywords: request.keywords, limit: request.limit }]
    case 'domainSnapshot':
      return [{ ...place, target: request.domain, limit: request.limit, item_types: ['organic'] }]
    case 'gap':
      return [
        {
          ...place,
          target1: request.domain,
          target2: request.own,
          intersections: false,
          limit: request.limit,
          item_types: ['organic'],
        },
      ]
  }
}

// Build the transport payload and the evidence check from the same fields.
export function discoveryOrder(
  request: PaidRequest,
  market: Pick<Market, 'market'>,
  language: string,
  tag: string,
) {
  const sent: Record<string, unknown> = { ...body(request, market, language)[0]!, tag }
  return { request, sent, tag, market, language }
}
type Order = ReturnType<typeof discoveryOrder>

const identity = z.object({ tasks: z.tuple([z.object({ id: taskId })]) })
const reply = z.object({
  status_code: z.literal(20000),
  cost: DecimalAmount,
  tasks_count: z.literal(1),
  tasks_error: z.union([z.literal(0), z.literal(1)]),
  tasks: z.tuple([
    z.object({
      id: taskId,
      status_code: z.int(),
      cost: DecimalAmount,
      data: z.record(z.string(), z.unknown()),
      path: z.array(z.string()),
      result_count: z.union([z.literal(0), z.literal(1)]).nullish(),
      // Keep an otherwise bound amount as a cross-check on id_list even
      // when the live payload is missing. rowsOf still requires the group.
      result: z.unknown().optional(),
    }),
  ]),
})
const marketFields = {
  se_type: z.literal('google').optional(),
  location_code: z.int().nullish(),
  language_code: z.string().nullish(),
}
const resultGroup = z.object({
  ...marketFields,
  location_code: z.int(),
  language_code: z.string(),
  total_count: z.int().nonnegative().nullish(),
  items_count: z.int().nonnegative(),
  items: z.array(z.unknown()).max(1000).nullable(),
  seed_keyword: z.string().nullish(),
  seed_keywords: z.array(z.string()).nullish(),
  target: z.string().nullish(),
  target1: z.string().nullish(),
  target2: z.string().nullish(),
})
const row = z.object({
  ...marketFields,
  keyword: z.string().trim().min(1).max(512),
  keyword_info: z.unknown().optional(),
  keyword_properties: z.unknown().optional(),
  search_intent_info: z.unknown().optional(),
})
const placement = z
  .object({
    rank_group: z.int().min(1).max(1000).nullish().catch(null),
    url: z.string().max(4096).nullish().catch(null),
    domain: z.string().nullish().catch(null),
    is_malicious: z.literal(false).nullish(),
    type: z.literal('organic').nullish(),
  })
  .nullish()
  .catch(null)
const rankedItem = z.object({
  ...marketFields,
  keyword_data: row.extend({ avg_backlinks_info: strength }),
  ranked_serp_element: z.object({ serp_item: placement }).nullish().catch(null),
  first_domain_serp_element: placement,
})

export type DiscoveredRow = {
  measuredAt?: number
  phrase: string
  stats: Statistics | null
  rank: number | null
  page?: string
}

function competitor(request: PaidRequest, row?: z.infer<typeof rankedItem>) {
  if (request.product !== 'domainSnapshot' && request.product !== 'gap') return { rank: null }
  const hit =
    request.product === 'gap' ? row?.first_domain_serp_element : row?.ranked_serp_element?.serp_item
  if (!hit || (hit.domain && !belongsTo(hit.domain, request.domain))) return { rank: null }
  const address = resultPage(hit.url, hit.domain)
  if (address && !belongsTo(new URL(address.url).hostname, request.domain)) return { rank: null }
  return { rank: hit.rank_group ?? null, ...(address && !address.cut && { page: address.url }) }
}

export function discoveryStats(
  stats: Statistics | undefined,
  serpLinks?: Statistics['serpLinks'],
): Statistics | null {
  if (!serpLinks) return stats ?? null
  return {
    ...(stats ?? {
      volume: null,
      difficulty: null,
      competition: null,
      cpc: null,
      intent: null,
      trend: [],
    }),
    serpLinks,
  }
}

export type DiscoveryReading =
  | {
      ok: true
      costUsd: string
      rows: DiscoveredRow[]
      // Of a request without a research.
      bought?: Bought
      // The supplier took the order. Its result is fetched under this name.
      ticket?: string
      receipt: ProviderReceipt
    }
  // costUsd '0': the supplier refused this request before it did any work.
  // problem: where an unreadable answer broke off, never its content.
  | {
      ok: false
      costUsd: '0' | null
      receipt?: ProviderReceipt
      problem?: 'envelope' | 'echo' | 'overspend' | 'result'
      code?: number
    }

// Additional diagnostic fields may vary. Every sent parameter, including
// the opaque tag and all limits, must be echoed by the right Labs method.
function matches(order: Order, data: Record<string, unknown>) {
  if (asksMarket(order.request)) return marketCall(order.request).matches(order.sent, data)
  const expected = { ...products[order.request.product].metadata, ...order.sent }
  return (
    Object.entries(expected).every(([key, v]) => isDeepStrictEqual(data[key], v)) &&
    (data.include_clickstream_data === undefined || data.include_clickstream_data === false)
  )
}

// A unique final id_list row can prove the bill. It cannot deliver the
// missing data. Conflicting IDs, amounts and overspend stay unresolved.
export async function discoveryReceipt(
  send: Transport,
  order: Order,
  sentAt: number,
  prior?: ProviderReceipt,
  missing?: () => void,
  found?: (ticket: string) => void,
) {
  const { request, tag } = order
  const [match] =
    (await findReceipts(send, products[request.product].path, [tag], sentAt, 'delivery', missing)) ?? []
  const later = asksMarket(request) && marketCall(request).later
  if (
    !match ||
    ![
      ...['20000', '40102', '40106'],
      // A taken order is on the list while the supplier still works.
      ...(later ? ['20100', '40601', '40602'] : []),
    ].includes(match.status) ||
    !matches(order, match.metadata) ||
    units(match.costUsd) > units(maximumUsd(request))
  )
    return null
  const bill = providerReceipt('dataforseo', match.id, match.costUsd)
  // Taken orders can still be fetched, even when the answer to the order got lost.
  if (later) found?.(match.id)
  if (
    (prior?.hash && prior.hash !== bill.hash) ||
    (prior?.usd && units(prior.usd) !== units(match.costUsd))
  )
    return null
  return bill
}

function matchesGroup(order: Order, group: z.infer<typeof resultGroup>) {
  const { request, sent } = order
  if (asksMarket(request)) return false
  const count = group.items_count
  if (
    group.location_code !== sent.location_code ||
    group.language_code !== sent.language_code ||
    count !== (group.items?.length ?? 0) ||
    count > requestRows(request) ||
    (group.total_count != null && group.total_count < count) ||
    (!count && group.total_count)
  )
    return false
  if (
    group.seed_keyword != null &&
    (!('keyword' in request) || normalize(group.seed_keyword) !== normalize(request.keyword))
  )
    return false
  if (
    group.seed_keywords != null &&
    (!('keywords' in request) ||
      !isDeepStrictEqual(group.seed_keywords.map(normalize), request.keywords.map(normalize)))
  )
    return false
  if (group.target != null && (request.product !== 'domainSnapshot' || group.target !== request.domain))
    return false
  if (group.target1 != null && (request.product !== 'gap' || group.target1 !== request.domain))
    return false
  return group.target2 == null || (request.product === 'gap' && group.target2 === request.own)
}

// Related searches extend the list, so one row without readable figures keeps
// its phrase. Metrics are bought for exactly these figures and stay strict.
const expanding = new Set<ProductKey>(['relatedKeywords', 'keywordSuggestions', 'keywordIdeas'])

function rowsOf(order: Order, first: unknown, base: boolean): DiscoveredRow[] | undefined {
  const list = withMarket(first, order.sent)
  const group = resultGroup.safeParse(list).data
  if (!group || !matchesGroup(order, group)) return
  const { request } = order
  // Without its own market, or for questions, an empty list only counts at the base price.
  const doubtful = list !== first || (request.product === 'keywordSuggestions' && !!request.questions)
  if (!group.items_count && !base && doubtful) return
  const wanted = request.product === 'metrics' ? new Set(request.keywords.map(normalize)) : null
  const nested = ['domainSnapshot', 'gap', 'relatedKeywords'].includes(request.product)
  const rows: DiscoveredRow[] = []
  for (const item of group.items ?? []) {
    const ranked = nested ? rankedItem.safeParse(item).data : undefined
    const value = nested ? ranked?.keyword_data : row.safeParse(item).data
    if (!value || (wanted && !wanted.delete(normalize(value.keyword)))) return
    for (const entry of [value, ranked]) {
      if (
        (entry?.location_code != null && entry.location_code !== group.location_code) ||
        (entry?.language_code != null && entry.language_code !== group.language_code)
      )
        return
    }
    const observation = metrics(value)
    if (observation.state === 'partial' && !observation.metrics && !expanding.has(request.product))
      return
    const serpLinks = linkStrength(ranked?.keyword_data.avg_backlinks_info)
    rows.push({
      phrase: value.keyword,
      stats: discoveryStats(observation.metrics, serpLinks),
      ...(observation.observedAt && { measuredAt: observation.observedAt }),
      ...competitor(request, ranked),
    })
  }
  if (request.product === 'keywordSuggestions' && request.questions) {
    if (
      rows.some(
        (entry) => !entry.stats || (request.questions === 'volume' && (entry.stats.volume ?? 0) <= 0),
      )
    )
      return
  }
  return rows
}

// A matching task can deliver one group or explicitly confirm that it has none.
function delivery(data: z.infer<typeof reply>) {
  const [task] = data.tasks
  if (task.status_code === 40102)
    return emptyResult(task) || (task.result_count == null && task.result == null) ? null : undefined
  if (task.status_code !== 20000 || data.tasks_error) return
  if (emptyResult(task)) return null
  if (task.result_count === 0) return
  const [first] = z.tuple([z.unknown()]).safeParse(task.result).data ?? []
  return first ?? undefined
}

export function read(raw: string, order: Order, domain?: string): DiscoveryReading {
  let json: unknown
  const failure = { ok: false, costUsd: null } as const
  try {
    json = invoiceJson(raw)
  } catch {
    return failure
  }
  // Preserve a candidate ID only as a cross-check on a subsequent free lookup.
  const id = identity.safeParse(json).data?.tasks[0].id
  const pending = id ? { ...failure, receipt: providerReceipt('dataforseo', id, null) } : failure
  const data = reply.safeParse(json).data
  if (!data) return { ...pending, problem: 'envelope' }
  const [task] = data.tasks
  const { product } = order.request
  const code = task.status_code
  const call = asksMarket(order.request) ? marketCall(order.request) : null
  const paths = call?.paths ?? ['v3/' + products[product].path]
  if (
    !paths.some((path) => isDeepStrictEqual(task.path, path.split('/'))) ||
    !matches(order, task.data) ||
    units(data.cost) !== units(task.cost)
  )
    return { ...pending, problem: 'echo', code }
  const receipt = providerReceipt('dataforseo', task.id, task.cost)
  // An invalid term or a short balance is refused before processing and costs nothing.
  if (rejected(task)) return { ok: false, costUsd: '0', receipt, code }
  if (units(task.cost) > units(maximumUsd(order.request)))
    return { ...failure, receipt, problem: 'overspend', code }
  // A term without observations is a delivered answer, but it cannot bill rows.
  const base = units(task.cost) <= units(products[product].baseUsd)
  if (call?.later)
    return code === 20100
      ? { ok: true, costUsd: task.cost, rows: [], ticket: task.id, receipt }
      : { ...pending, problem: 'envelope', code }
  const first = delivery(data)
  if (call && (code === 20000 || code === 40102)) {
    if (first === undefined) return { ...failure, receipt, problem: 'result', code }
    const value = product === 'historicalSerps' ? withMarket(first, order.sent) : first
    const bought = call.read(value, where(order.market, order.language), domain)
    return bought
      ? { ok: true, costUsd: task.cost, rows: [], bought, receipt }
      : { ...failure, receipt, problem: 'result', code }
  }
  if (first === null && base && task.result_count === 0)
    return { ok: true, costUsd: task.cost, rows: [], receipt }
  if (code !== 20000 || data.tasks_error || task.result_count !== 1)
    return { ...pending, problem: 'envelope', code }
  const rows = rowsOf(order, first, base)
  return rows
    ? { ok: true, costUsd: task.cost, rows, receipt }
    : { ...failure, receipt, problem: 'result', code }
}

// Of a taken order: 'waiting' while the supplier still works. Undefined: nothing can be read.
export function readLater(raw: string, order: Order, ticket: string): Bought | 'waiting' | undefined {
  const { request } = order
  if (!asksMarket(request)) return
  let json: unknown
  try {
    json = invoiceJson(raw)
  } catch {
    return 'waiting'
  }
  const data = reply.safeParse(json).data
  if (!data || data.tasks[0].id !== ticket) return 'waiting'
  const [task] = data.tasks
  // Handed over, in the queue, or a slip of the supplier that the next look may not meet.
  if (task.status_code === 40601 || task.status_code === 40602 || task.status_code >= 50000)
    return 'waiting'
  const call = marketCall(request)
  if (!call.matches(order.sent, task.data)) return
  const first = delivery(data)
  if (first === undefined) return
  return call.read(first, where(order.market, order.language), undefined)
}
