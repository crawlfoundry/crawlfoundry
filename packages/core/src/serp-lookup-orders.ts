import type { z } from 'zod'
import type { ResultHistoryOrder, ResultPagesOrder } from '@crawlfoundry/contracts/agent/serp-lookups'
import { normalize } from '@crawlfoundry/contracts/keywords'
import { keywordDiscovery, type Scope, serpLookups as store, type Tx } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { decimal, units } from './amount.ts'
import type { DataWish, PriceLine } from './data-orders.ts'
import { products } from './providers/dataforseo-products.ts'
import { historyPages, type SerpRequest } from './providers/dataforseo-serps.ts'
import { locationName } from './providers/keyword-data.ts'
import { hasOperator } from './providers/keyword-data-protocol.ts'
import { LookupPlan } from './serp-lookups.ts'

// What an order of result pages or of their course over twelve months asks for.

const day = 86400000
// A result page is current for a day, like that of a saved keyword. The past does not change,
// so a course is only bought again once a month could be missing.
export const lookupLasts = { page: day, history: 30 * day } as const

type LookupWish =
  ({ kind: 'serps' } & ResultPagesOrder) | ({ kind: 'serp_history' } & ResultHistoryOrder)

const isoDay = (at: number) => new Date(at).toISOString().slice(0, 10)
function shape(wish: LookupWish, now: number) {
  const { market, language } = wish
  if (wish.kind === 'serps') {
    const { device, location, depth } = wish
    return {
      stored: 'page' as const,
      asked: depth,
      place: { market, language, device, location: location ?? '' },
      request: (phrase: string): SerpRequest => ({
        ...{ product: 'liveSerp', phrase, device, location, depth },
      }),
    }
  }
  const range = { from: isoDay(now - 365 * day), to: isoDay(now) }
  return {
    stored: 'history' as const,
    asked: 10,
    place: { market, language, device: '', location: '' },
    request: (phrase: string): SerpRequest => ({
      ...{ product: 'historicalSerps', phrase, ...range, limit: historyPages },
    }),
  }
}
// What one phrase costs: pages of ten results, or as many months as could be delivered.
function priced(wish: LookupWish, phrases: number): PriceLine {
  const fee = null
  if (wish.kind === 'serps')
    return {
      item: 'result_page',
      quantity: (phrases * wish.depth) / 10,
      unitPrice: products.liveSerp.baseUsd,
      fee,
    }
  const unit = units(products.historicalSerps.rowUsd ?? '0') * BigInt(historyPages)
  return { item: 'result_history', quantity: phrases, unitPrice: decimal(unit), fee }
}

export function lookupWish(wish: LookupWish): DataWish {
  if (wish.phrases.some(hasOperator)) throw new Fault('invalid_request')
  if (wish.kind === 'serps' && wish.location && !locationName.safeParse(wish.location).success)
    throw new Fault('invalid_request')
  const { kind, market, language } = wish
  return { kind, market, language, look: (tx, s, now) => look(tx, s, wish, now) }
}
// What is there already and what is on its way, for the phrases of a wish.
async function look(tx: Tx, s: Scope, wish: LookupWish, now: number) {
  const { place, asked, stored, request } = shape(wish, now)
  const keys = wish.phrases.map(normalize)
  const wanted = new Set(keys)
  const open = await keywordDiscovery.openPlans(tx, s, wish.kind, LookupPlan)
  const running = open.filter(
    ({ plan }) =>
      plan.asked >= asked &&
      Object.entries(place).every(([name, value]) => plan.place[name as keyof typeof place] === value) &&
      plan.keys.some((key) => wanted.has(key)),
  )
  const since = now - lookupLasts[stored]
  const current = wish.fresh
    ? new Map<string, number>()
    : await store.current(tx, s, { kind: stored, place, keys, since, depth: asked })
  const onWay = new Set(running.flatMap(({ plan }) => plan.keys))
  const left = wish.phrases.filter((phrase) => {
    const key = normalize(phrase)
    return !current.has(key) && !onWay.has(key)
  })
  const plan = { place, asked, keys: left.map(normalize), domain: s.domain } satisfies z.input<
    typeof LookupPlan
  >
  return {
    running: running.map(({ id }) => id),
    times: keys.flatMap((key) => current.get(key) ?? []),
    missing: left.length
      ? { requests: left.map(request), lines: [priced(wish, left.length)], plan }
      : null,
  }
}
