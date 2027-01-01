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
  questions: 'keywordSuggestions',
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
    questions: z.enum(['pattern', 'volume']).optional(),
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
        const id = (request.questions ? 'questions' : request.product) + ' ' + fold(keyword)
        known.set(id, Math.max(known.get(id) ?? 0, request.limit))
      }
    }
  }
  return known
}

function expansion(
  request: Request,
  wanted: readonly string[],
  orders: readonly EarlierOrder[],
  since: number,
  second: boolean,
  volumeFilter: boolean,
) {
  if (request.modes.includes('questions') && (request.limit ?? usualRows) > usualRows)
    throw new Fault('invalid_request')
  const known = bought(orders, since, second ? 'supplier_ideas' : 'related')
  const identity = (mode: Mode) =>
    mode === 'questions' ? (second ? 'keywordIdeas' : 'questions') : products[mode]
  const missing = (mode: Mode, keyword: string) =>
    (known.get(identity(mode) + ' ' + fold(keyword)) ?? 0) < (request.limit ?? 1)
  const unique = [...new Map(wanted.map((keyword) => [fold(keyword), keyword])).values()]
  const open = unique.filter((keyword) => request.modes.some((mode) => missing(mode, keyword)))

  const group = second ? 1 : ideasGroup
  const build = (keywords: readonly string[], limit: number) =>
    [...new Set(request.modes)].flatMap((mode): Expansion[] => {
      const left = keywords.filter((keyword) => missing(mode, keyword))
      if (mode === 'questions')
        return left.map((keyword): Expansion =>
          second
            ? { product: 'keywordIdeas', keywords: [keyword], limit }
            : {
                product: 'keywordSuggestions',
                keyword,
                limit,
                questions: volumeFilter ? 'volume' : 'pattern',
              },
        )
      if (mode !== 'ideas') return left.map((keyword) => ({ product: products[mode], keyword, limit }))
      return Array.from({ length: Math.ceil(left.length / group) }, (_, i) => ({
        product: products[mode],
        keywords: left.slice(i * group, (i + 1) * group),
        limit,
      }))
    })
  return { unique, open, build }
}

// Lock in one selection before either quote. A row ceiling must not change what counts as reused.
export function relatedComparison(
  request: Request,
  wanted: readonly string[],
  orders: readonly EarlierOrder[],
  room: number,
  since: number,
  primary: 'dataforseo' | 'seranking',
): NonNullable<DiscoveryPreview['comparison']> {
  const first = expansion(request, wanted, orders, since, false, true)
  const second = expansion(request, wanted, orders, since, true, true)
  const missing = new Set([...first.open, ...second.open])
  const wantedNow = missing.size ? first.unique.filter((term) => missing.has(term)) : first.unique
  const selected = wantedNow.slice(0, runLimits.expansion)
  while (selected.length) {
    const calls = first.build(selected, usualRows).length + second.build(selected, usualRows).length
    const rowCap = calls ? Math.min(usualRows, Math.floor(room / calls)) : usualRows
    if (rowCap >= fewestRows)
      return {
        primary,
        rowCap,
        skipped: missing.size ? wantedNow.length - selected.length : 0,
        ...(request.keys || request.filter ? { keys: selected.map(fold) } : { seeds: selected }),
      }
    selected.pop()
  }
  return { primary, rowCap: null, skipped: wantedNow.length }
}

export function relatedPurchase(
  request: Request,
  wanted: readonly string[],
  orders: readonly EarlierOrder[],
  room: number,
  since: number,
  second = false,
  volumeFilter = true,
): {
  requests: Expansion[]
  subjects: string[]
  reused: number
  inProgress?: number
  omitted: DiscoveryPreview['omitted']
} {
  const { unique, open, build } = expansion(request, wanted, orders, since, second, volumeFilter)
  const finished = orders.filter((order) => order.state !== 'queued' && order.state !== 'running')
  const inProgress =
    request.rowCap && finished.length < orders.length
      ? expansion(request, wanted, finished, since, second, volumeFilter).open.length - open.length
      : 0
  let subjects = open.slice(0, runLimits.expansion)
  // Rows nobody could store are not bought: first fewer rows per request, then
  // fewer keywords.
  const rows = (count: number) =>
    Math.min(
      request.limit ?? usualRows,
      request.rowCap ?? Infinity,
      Math.floor(Math.max(0, room) / Math.max(1, count)),
    )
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
    ...(inProgress && { inProgress }),
    reused: unique.length - open.length,
    omitted: rest.length
      ? { count: rest.length, phrases: rest.slice(0, runLimits.selection), reason }
      : null,
  }
}
