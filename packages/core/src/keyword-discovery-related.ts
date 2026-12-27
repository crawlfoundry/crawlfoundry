import { z } from 'zod'
import {
  runLimits,
  type DiscoveryPreview,
  type QuoteDiscovery,
} from '@crawlfoundry/contracts/keyword-discovery'
import type { keywordDiscovery as store } from '@crawlfoundry/database'
import { Fault } from './fault.ts'
import type { DiscoveryRequest } from './providers/dataforseo-discovery.ts'
import { fold } from './keyword-discovery-text.ts'

// Which keywords one purchase of related keywords expands, and with which
// supplier requests. Similar searches and suggestions take one keyword per
// request, ideas take a group.
type Request = Extract<z.output<typeof QuoteDiscovery>, { kind: 'related' }>
type Mode = Request['modes'][number]
export type Expansion = Extract<
  DiscoveryRequest,
  { product: 'relatedKeywords' | 'keywordSuggestions' | 'keywordIdeas' }
>
const products = {
  related: 'relatedKeywords',
  suggestions: 'keywordSuggestions',
  ideas: 'keywordIdeas',
} as const satisfies Record<Mode, Expansion['product']>
const ideasGroup = 20
const usualRows = 100
const fewestRows = 10

export type EarlierOrder = Pick<store.TaskRow, 'kind' | 'state' | 'accepted_at' | 'plan' | 'progress'>
// Only an active or completed order covers its entire plan.
export function coveredPlan({ state, plan, progress }: EarlierOrder) {
  if (state === 'queued' || state === 'running' || state === 'completed') return plan
  const steps = z.array(z.int()).safeParse(progress.steps ?? [])
  if (!steps.success) throw new Fault('conflict')
  if (!steps.data.length) return null
  const requests = z.array(z.unknown()).safeParse(plan.requests)
  if (!requests.success) throw new Fault('conflict')
  const stored = new Set(steps.data)
  return { ...plan, requests: requests.data.filter((_, i) => stored.has(i)) }
}

const Requests = z.array(
  z.object({
    product: z.string(),
    limit: z.int(),
    keyword: z.string().optional(),
    keywords: z.array(z.string()).optional(),
    domain: z.string().optional(),
  }),
)
function boughtRequests(order: EarlierOrder) {
  const plan = coveredPlan(order)
  if (!plan) return []
  const requests = Requests.safeParse(plan.requests)
  if (!requests.success) throw new Fault('conflict')
  return requests.data
}

export function competitorReuse(
  orders: (EarlierOrder & { found: number })[],
  request: Extract<z.output<typeof QuoteDiscovery>, { kind: 'competitor' }>,
) {
  const product = request.gapOnly ? 'gap' : 'domainSnapshot'
  return orders.find(
    (order) =>
      order.state !== 'queued' &&
      order.state !== 'running' &&
      boughtRequests(order).some(
        (r) => r.product === product && r.domain === request.domain && r.limit >= (request.limit ?? 1),
      ),
  )?.found
}

// Keywords this run already expanded or is expanding right now, per kind of
// request with the rows asked for. Only steps with stored rows count, so the
// next order after a partial delivery buys exactly the missing requests.
function bought(orders: readonly EarlierOrder[], since: number, kind: EarlierOrder['kind']) {
  const known = new Map<string, number>()
  for (const order of orders) {
    if (order.kind !== kind || (order.accepted_at ?? 0) < since) continue
    for (const request of boughtRequests(order)) {
      for (const keyword of request.keywords ?? [request.keyword ?? '']) {
        const id = request.product + ' ' + fold(keyword)
        known.set(id, Math.max(known.get(id) ?? 0, request.limit))
      }
    }
  }
  return known
}

export function relatedPurchase(
  request: Request,
  // The wanted keywords in their order.
  wanted: readonly string[],
  orders: readonly EarlierOrder[],
  // Candidates the run can still store.
  room: number,
  since: number,
  // Each supplier has its own answers. The second one takes a single keyword per request.
  second = false,
): {
  requests: Expansion[]
  subjects: string[]
  reused: number
  omitted: DiscoveryPreview['omitted']
} {
  const known = bought(orders, since, second ? 'supplier_ideas' : 'related')
  const missing = (mode: Mode, keyword: string) =>
    (known.get(products[mode] + ' ' + fold(keyword)) ?? 0) < (request.limit ?? 1)
  const unique = [...new Map(wanted.map((keyword) => [fold(keyword), keyword])).values()]
  const open = unique.filter((keyword) => request.modes.some((mode) => missing(mode, keyword)))

  const group = second ? 1 : ideasGroup
  const build = (keywords: readonly string[], limit: number) =>
    request.modes.flatMap((mode): Expansion[] => {
      const left = keywords.filter((keyword) => missing(mode, keyword))
      if (mode !== 'ideas') return left.map((keyword) => ({ product: products[mode], keyword, limit }))
      return Array.from({ length: Math.ceil(left.length / group) }, (_, i) => ({
        product: products[mode],
        keywords: left.slice(i * group, (i + 1) * group),
        limit,
      }))
    })
  let subjects = open.slice(0, runLimits.expansion)
  // Rows nobody could store are not bought: first fewer rows per request, then
  // fewer keywords.
  const rows = (count: number) =>
    Math.min(request.limit ?? usualRows, Math.floor(Math.max(0, room) / Math.max(1, count)))
  let requests = build(subjects, usualRows)
  let reason: 'purchase' | 'run' = 'purchase'
  while (subjects.length && rows(requests.length) < fewestRows) {
    reason = 'run'
    subjects = subjects.slice(0, -1)
    requests = build(subjects, usualRows)
  }
  requests = build(subjects, rows(requests.length))
  const rest = open.slice(subjects.length)
  return {
    requests,
    subjects,
    reused: unique.length - open.length,
    omitted: rest.length
      ? { count: rest.length, phrases: rest.slice(0, runLimits.selection), reason }
      : null,
  }
}
