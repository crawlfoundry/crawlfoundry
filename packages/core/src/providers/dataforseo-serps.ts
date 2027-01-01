import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { RankDepth } from '@crawlfoundry/contracts/keyword-orders'
import { Device, normalize, type Results, type SerpType } from '@crawlfoundry/contracts/keywords'
import { decimal, scale, units } from '../amount.ts'
import type { Call } from './dataforseo-call.ts'
import { products, serpProducts } from './dataforseo-products.ts'
import { encodePhrase } from './keyword-data-protocol.ts'
import { readResults, resultPage, utc } from './keyword-data-values.ts'
import { readTypes } from './rank-features-parser.ts'

// Result pages of any phrase at once, and the pages of the last twelve months. One request
// carries one phrase, is billed when it answers and cannot be fetched again.
// https://docs.dataforseo.com/v3/serp/google/organic/live/advanced/
// https://docs.dataforseo.com/v3/dataforseo_labs/google/historical_serps/live/

// The supplier bills every page it kept of a phrase and takes no limit. It keeps about one a
// month, so this is a ceiling with room, and what is not used is given back.
export const historyPages = 60
const phrase = z.string().min(1)
export const SerpRequest = z.discriminatedUnion('product', [
  z.strictObject({
    product: z.literal('liveSerp'),
    phrase,
    device: Device,
    location: z.string().min(1).nullable(),
    depth: RankDepth,
  }),
  z.strictObject({
    product: z.literal('historicalSerps'),
    phrase,
    from: z.iso.date(),
    to: z.iso.date(),
    limit: z.literal(historyPages),
  }),
])
export type SerpRequest = z.infer<typeof SerpRequest>
export const asksSerp = <T extends { product: string }>(request: T): request is T & SerpRequest =>
  (serpProducts as readonly string[]).includes(request.product)

function serpMaximumUsd(request: SerpRequest) {
  const { baseUsd, rowUsd } = products[request.product]
  return request.product === 'liveSerp'
    ? decimal(units(baseUsd) * BigInt(request.depth / 10), scale)
    : decimal(units(rowUsd ?? '0') * BigInt(request.limit), scale)
}

type Where = { location_code: number; language_code: string }
function serpBody(request: SerpRequest, { location_code, language_code }: Where) {
  const keyword = encodePhrase(request.phrase)
  if (request.product === 'historicalSerps')
    return { keyword, location_code, language_code, date_from: request.from, date_to: request.to }
  return {
    keyword,
    ...(request.location === null ? { location_code } : { location_name: request.location }),
    language_code,
    device: request.device,
    depth: request.depth,
    max_crawl_pages: request.depth / 10,
    resolve_goto_urls: true,
    // Each of these would cost extra.
    resolve_poisoned_results: false,
    load_async_ai_overview: false,
  }
}
const optional = new Set([
  'max_crawl_pages',
  'resolve_goto_urls',
  'resolve_poisoned_results',
  'load_async_ai_overview',
])
const same = (a: unknown, b: unknown) =>
  typeof a === 'string' && typeof b === 'string' && normalize(a) === normalize(b)
// The answer repeats the request. It may leave out an option, never change one.
function serpMatches(request: SerpRequest, sent: object, data: Record<string, unknown>) {
  return Object.entries({ ...products[request.product].metadata, ...sent }).every(([key, value]) => {
    if (key === 'keyword') return same(data.keyword, value) || same(data.keyword, request.phrase)
    if (key === 'location_name') return same(data.location_name, value)
    return isDeepStrictEqual(data[key], value) || (optional.has(key) && data[key] === undefined)
  })
}
// The documentation names the last two parts in both orders.
const serpPaths = ({ product }: SerpRequest) => [
  'v3/' + products[product].path,
  ...(product === 'liveSerp' ? ['v3/serp/google/organic/advanced/live'] : []),
]

type Month = {
  at: number
  // Organic results in a row from the first place.
  depth: number
  // Without places whose owner could not be read.
  hits: { position: number; host: string; url: string | null }[]
  types: SerpType[]
}
export type LookedUp = { depth: number; types: SerpType[] } & (
  | {
      kind: 'page'
      // Both null: the search engine showed no result.
      measuredAt: number | null
      value: Results | null
    }
  // Newest first. Empty: no month of the phrase is known.
  | { kind: 'history'; months: Month[] }
)

const course = z.object({
  keyword: z.string(),
  location_code: z.int(),
  language_code: z.string(),
  items_count: z.int().nonnegative(),
  items: z.array(z.unknown()).max(400).nullable(),
})
const month = z.object({
  datetime: utc,
  item_types: z.unknown().optional(),
  items: z.array(z.unknown()).max(1000).nullable(),
})
const hit = z.object({
  type: z.string(),
  rank_group: z.unknown().optional(),
  url: z.unknown().optional(),
  domain: z.unknown().optional(),
})
function readMonth(raw: unknown): Month | undefined {
  const page = month.safeParse(raw).data
  if (!page) return
  const items = (page.items ?? []).flatMap((item) => hit.safeParse(item).data ?? [])
  let depth = 0
  const hits: Month['hits'] = []
  for (const item of items) {
    if (item.type !== 'organic' || item.rank_group !== depth + 1) continue
    depth++
    const found = resultPage(item.url, item.domain)
    if (found)
      hits.push({
        position: depth,
        host: new URL(found.url).hostname,
        url: found.cut ? null : found.url,
      })
    if (depth === 100) break
  }
  return { at: page.datetime, depth, hits, types: readTypes(items, page.item_types) ?? [] }
}
function readCourse(raw: unknown, request: SerpRequest, where: Where): LookedUp | undefined {
  const group = course.safeParse(raw).data
  if (
    !group ||
    normalize(group.keyword) !== normalize(request.phrase) ||
    group.location_code !== where.location_code ||
    group.language_code !== where.language_code ||
    group.items_count !== (group.items?.length ?? 0)
  )
    return
  const read = new Map(
    (group.items ?? []).flatMap((item) => {
      const page = readMonth(item)
      return page?.depth ? [[page.at, page] as const] : []
    }),
  )
  if (group.items_count && !read.size) return
  const months = [...read.values()].sort((a, b) => b.at - a.at)
  const [newest] = months
  return { kind: 'history', depth: newest?.depth ?? 0, types: newest?.types ?? [], months }
}

export const serpCall = (request: SerpRequest): Call => ({
  maximumUsd: serpMaximumUsd(request),
  payload: (where) => serpBody(request, where),
  matches: (sent, data) => serpMatches(request, sent, data),
  paths: serpPaths(request),
  read: (result, where, domain) => readSerp(result, request, where, domain),
})
// result: null when the supplier found nothing. undefined: paid, but not readable.
function readSerp(
  result: unknown,
  request: SerpRequest,
  where: Where,
  domain: string | undefined,
): LookedUp | undefined {
  const none = { depth: 0, types: [] }
  if (request.product === 'historicalSerps')
    return result === null
      ? { ...none, kind: 'history', months: [] }
      : readCourse(result, request, where)
  const empty = { ...none, kind: 'page' as const, measuredAt: null, value: null }
  if (result === null) return empty
  const target = {
    phrase: request.phrase,
    device: request.device,
    language: where.language_code,
    locationCode: where.location_code,
    ...(request.location !== null && { locationName: request.location }),
  }
  const reading = readResults(result, target, request.depth, domain)
  if (reading.state === 'empty') return empty
  if (!('serp' in reading)) return
  // The order of page one stays with saved keywords only.
  const value = { ...reading.serp }
  delete value.page
  const { depth, types = [] } = value
  return { kind: 'page', measuredAt: reading.observedAt, depth, types, value }
}
