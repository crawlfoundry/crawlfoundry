import { z } from 'zod'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import type { Market, Statistics } from '@crawlfoundry/contracts/keywords'
import { decimal, scale, units } from '../amount.ts'
import { invoiceJson } from './dataforseo-protocol.ts'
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

const task = z.object({
  status_code: z.int(),
  cost: DecimalAmount.nullish(),
  result: z
    .array(
      z.object({
        location_code: z.int().nullish(),
        language_code: z.string().nullish(),
        items: z.array(z.unknown()).max(1000).nullish(),
      }),
    )
    .max(1)
    .nullish(),
})
const reply = z.object({ status_code: z.int(), tasks: z.array(task).length(1) })
const row = z.object({
  keyword: z.string().min(1).max(512),
  keyword_info: z.unknown().optional(),
  keyword_properties: z.unknown().optional(),
  search_intent_info: z.unknown().optional(),
})
const rankedItem = z.object({
  keyword_data: row,
  ranked_serp_element: z
    .object({
      serp_item: z.object({ rank_group: z.int().nullish(), url: z.string().nullish() }).nullish(),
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
  { ok: true; costUsd: string; rows: DiscoveredRow[] } | { ok: false; costUsd: string | null }

// A reply is accepted only as a whole. Rows of another market are ignored.
// The cost is the supplier's own figure, kept as an exact decimal.
export function read(raw: string, market: Pick<Market, 'market'>, language: string): DiscoveryReading {
  const data = reply.safeParse(invoiceJson(raw))
  if (!data.success) return { ok: false, costUsd: null }
  const t = data.data.tasks[0]!
  const costUsd = t.cost ?? null
  if (data.data.status_code !== 20000 || t.status_code !== 20000 || costUsd === null)
    return { ok: false, costUsd }
  const result = t.result?.[0]
  if (!result) return { ok: true, costUsd, rows: [] }
  if (
    (result.location_code != null && result.location_code !== locationCodes[market.market]) ||
    (result.language_code != null && result.language_code !== language)
  )
    return { ok: false, costUsd }
  const rows: DiscoveredRow[] = []
  for (const item of result.items ?? []) {
    const ranked = rankedItem.safeParse(item)
    const plain = ranked.success ? ranked.data.keyword_data : row.safeParse(item).data
    const nested = plain ? undefined : z.object({ keyword_data: row }).safeParse(item).data?.keyword_data
    const value = plain ?? nested
    if (!value) continue
    const rank = ranked.success
      ? (ranked.data.ranked_serp_element?.serp_item?.rank_group ??
        ranked.data.first_domain_serp_element?.rank_group ??
        null)
      : null
    rows.push({ phrase: value.keyword, stats: metrics(value).metrics ?? null, rank })
  }
  return { ok: true, costUsd, rows }
}
