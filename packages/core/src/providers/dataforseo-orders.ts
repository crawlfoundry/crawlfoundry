import { normalize } from '@crawlfoundry/contracts/keywords'
import { z } from 'zod'
import { asksFigures, bulkCall, BulkRequest } from './dataforseo-bulk.ts'
import { asksBusiness, businessCall, BusinessRequest } from './dataforseo-business.ts'
import type { Call } from './dataforseo-call.ts'
import { asksSerp, serpCall, SerpRequest } from './dataforseo-serps.ts'
import { asksTrends, trendCall, TrendRequest } from './dataforseo-trends.ts'

// Every request that belongs to no research (keyword-discovery-runner.ts).
export const MarketRequest = z.discriminatedUnion('product', [
  ...SerpRequest.options,
  BulkRequest,
  TrendRequest,
  ...BusinessRequest.options,
])
export type MarketRequest = z.infer<typeof MarketRequest>
export const asksMarket = <T extends { product: string }>(request: T): request is T & MarketRequest =>
  asksSerp(request) || asksFigures(request) || asksTrends(request) || asksBusiness(request)

// What a request brings, one name for each part of it. depth says how much of every part.
function partsOf(request: MarketRequest) {
  if (asksFigures(request)) return request.targets
  if (asksTrends(request)) return request.keywords.map(normalize)
  if (asksBusiness(request)) return [JSON.stringify(request.place)]
  const { phrase } = request
  const page = request.product === 'liveSerp' ? [request.device, request.location] : []
  return [JSON.stringify([normalize(phrase), ...page])]
}
const depthOf = (request: MarketRequest) => ('depth' in request ? request.depth : 0)
// Whether an order already brings a part of what another one asks for. More results of the same
// page are something new.
export function bringsPart(ordered: readonly MarketRequest[], wanted: readonly MarketRequest[]) {
  const named = (request: MarketRequest) =>
    partsOf(request).map((part) => [request.product + ' ' + part, depthOf(request)] as const)
  const known = new Map<string, number>()
  for (const [part, depth] of ordered.flatMap(named))
    known.set(part, Math.max(depth, known.get(part) ?? 0))
  return wanted.flatMap(named).some(([part, depth]) => (known.get(part) ?? -1) >= depth)
}

export function marketCall(request: MarketRequest): Call {
  if (asksSerp(request)) return serpCall(request)
  if (asksFigures(request)) return bulkCall(request)
  if (asksTrends(request)) return trendCall(request)
  return businessCall(request)
}
