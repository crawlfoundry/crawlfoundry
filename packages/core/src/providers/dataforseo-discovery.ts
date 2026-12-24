import { z } from 'zod'
import { isDeepStrictEqual } from 'node:util'
import type { ProviderReceipt } from '@crawlfoundry/contracts/provider-settings'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import { normalize, type Market, type Statistics } from '@crawlfoundry/contracts/keywords'
import { decimal, scale, units } from '../amount.ts'
import { invoiceJson, taskId } from './dataforseo-protocol.ts'
import { providerReceipt } from './receipt.ts'
import { findReceipts } from './dataforseo-lookup.ts'
import type { Transport } from './provider-http.ts'
import { metrics } from './keyword-data-values.ts'
import { locationCodes, products, type ProductKey } from './dataforseo-products.ts'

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
  | { product: 'relatedKeywords' | 'keywordSuggestions'; keyword: string; limit: number }
  | { product: 'keywordIdeas'; keywords: string[]; limit: number }
  | { product: 'domainSnapshot'; domain: string; limit: number }
  | { product: 'gap'; domain: string; own: string; limit: number }
export type DiscoveryProductKey = DiscoveryRequest['product'] & ProductKey

export function requestRows(request: DiscoveryRequest) {
  return request.product === 'metrics' ? request.keywords.length : request.limit
}
// Supplier maximum of one request: the request fee plus every possible row.
export function maximumUsd(request: DiscoveryRequest) {
  const { baseUsd, rowUsd } = products[request.product]
  return decimal(units(baseUsd) + units(rowUsd ?? '0') * BigInt(requestRows(request)), scale)
}

export function body(request: DiscoveryRequest, market: Pick<Market, 'market'>, language: string) {
  const where = { location_code: locationCodes[market.market], language_code: language }
  switch (request.product) {
    case 'metrics':
      return [{ ...where, keywords: request.keywords }]
    case 'relatedKeywords':
      return [
        {
          ...where,
          keyword: request.keyword,
          depth: 2,
          limit: request.limit,
          include_seed_keyword: false,
        },
      ]
    case 'keywordSuggestions':
      return [{ ...where, keyword: request.keyword, limit: request.limit, include_seed_keyword: false }]
    case 'keywordIdeas':
      return [{ ...where, keywords: request.keywords, limit: request.limit }]
    case 'domainSnapshot':
      return [{ ...where, target: request.domain, limit: request.limit, item_types: ['organic'] }]
    case 'gap':
      return [
        {
          ...where,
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
  request: DiscoveryRequest,
  market: Pick<Market, 'market'>,
  language: string,
  tag: string,
) {
  const sent = { ...body(request, market, language)[0]!, tag }
  return { request, sent, tag }
}
type Order = ReturnType<typeof discoveryOrder>

const identity = z.object({ tasks: z.tuple([z.object({ id: taskId })]) })
const reply = z.object({
  status_code: z.literal(20000),
  cost: DecimalAmount,
  tasks_count: z.literal(1),
  tasks_error: z.literal(0),
  tasks: z.tuple([
    z.object({
      id: taskId,
      status_code: z.literal(20000),
      cost: DecimalAmount,
      data: z.record(z.string(), z.unknown()),
      path: z.array(z.string()),
      result_count: z.literal(1),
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
  total_count: z.int().nonnegative().optional(),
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
const rankedItem = z.object({
  ...marketFields,
  keyword_data: row,
  ranked_serp_element: z
    .object({
      serp_item: z.object({ rank_group: z.int().nullish() }).nullish(),
    })
    .nullish(),
  first_domain_serp_element: z.object({ rank_group: z.int().nullish() }).nullish(),
})

export type DiscoveredRow = {
  phrase: string
  stats: Statistics | null
  rank: number | null
}
export type DiscoveryReading =
  | { ok: true; costUsd: string; rows: DiscoveredRow[]; receipt: ProviderReceipt }
  | { ok: false; costUsd: null; receipt?: ProviderReceipt }

// Additional diagnostic fields may vary. Every sent parameter, including
// the opaque tag and all limits, must be echoed by the right Labs method.
function matches(order: Order, data: Record<string, unknown>) {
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
) {
  const { request, tag } = order
  const [match] =
    (await findReceipts(send, products[request.product].path, [tag], sentAt, 'delivery', missing)) ?? []
  if (
    !match ||
    !['20000', '40102', '40106'].includes(match.status) ||
    !matches(order, match.metadata) ||
    units(match.costUsd) > units(maximumUsd(request))
  )
    return null
  const bill = providerReceipt('dataforseo', match.id, match.costUsd)
  if (
    (prior?.hash && prior.hash !== bill.hash) ||
    (prior?.usd && units(prior.usd) !== units(match.costUsd))
  )
    return null
  return bill
}

function matchesGroup(order: Order, group: z.infer<typeof resultGroup>) {
  const { request, sent } = order
  const count = group.items_count
  if (
    group.location_code !== sent.location_code ||
    group.language_code !== sent.language_code ||
    count !== (group.items?.length ?? 0) ||
    count > requestRows(request) ||
    (group.total_count !== undefined && group.total_count < count)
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

function rowsOf(order: Order, result: unknown): DiscoveredRow[] | undefined {
  const group = z.tuple([resultGroup]).safeParse(result).data?.[0]
  if (!group || !matchesGroup(order, group)) return
  const { request } = order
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
    if (observation.state === 'partial' && !observation.metrics) return
    rows.push({
      phrase: value.keyword,
      stats: observation.metrics ?? null,
      rank:
        ranked?.ranked_serp_element?.serp_item?.rank_group ??
        ranked?.first_domain_serp_element?.rank_group ??
        null,
    })
  }
  return rows
}

export function read(raw: string, order: Order): DiscoveryReading {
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
  if (!data) return pending
  const [task] = data.tasks
  if (
    !isDeepStrictEqual(task.path, ['v3', ...products[order.request.product].path.split('/')]) ||
    !matches(order, task.data) ||
    units(data.cost) !== units(task.cost)
  )
    return pending
  const receipt = providerReceipt('dataforseo', task.id, task.cost)
  if (units(task.cost) > units(maximumUsd(order.request))) return { ...failure, receipt }
  const rows = rowsOf(order, task.result)
  return rows ? { ok: true, costUsd: task.cost, rows, receipt } : { ...failure, receipt }
}
