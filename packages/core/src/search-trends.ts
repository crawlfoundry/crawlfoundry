import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { TrendsInput, TrendsOrder } from '@crawlfoundry/contracts/agent/search-trends'
import { normalize } from '@crawlfoundry/contracts/keywords'
import {
  keywordDiscovery,
  searchTrends as store,
  type Database,
  type Principal,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import type { DataWish } from './data-orders.ts'
import { moduleQuery } from './modules.ts'
import { products } from './providers/dataforseo-products.ts'
import { hasOperator } from './providers/keyword-data-protocol.ts'
import { nextSeason, seasonPlan, yearsOf } from './search-season.ts'

// Monthly searches of any phrase since 2019, and what to do about their season.

const day = 86400000
// A new month arrives once a month.
export const trendLasts = 30 * day
const TrendPlan = z.object({ market: z.string(), language: z.string(), keys: z.array(z.string()) })

export function trendWish({ phrases, market, language, fresh }: TrendsOrder): DataWish {
  if (phrases.some(hasOperator)) throw new Fault('invalid_request')
  return {
    ...{ kind: 'search_trends', market, language },
    async look(tx, s, now) {
      const keys = phrases.map(normalize)
      const place = { market, language }
      const wanted = new Set(keys)
      const open = await keywordDiscovery.openPlans(tx, s, 'search_trends', TrendPlan)
      const running = open.filter(
        ({ plan }) =>
          plan.market === market &&
          plan.language === language &&
          plan.keys.some((key) => wanted.has(key)),
      )
      const current = fresh
        ? new Map<string, number>()
        : await store.current(tx, s, { ...place, keys, since: now - trendLasts })
      const onWay = new Set(running.flatMap(({ plan }) => plan.keys))
      const left = phrases.filter((phrase) => {
        const key = normalize(phrase)
        return !current.has(key) && !onWay.has(key)
      })
      const { baseUsd, rowUsd } = products.searchHistory
      return {
        running: running.map(({ id }) => id),
        times: [...current.values()],
        missing: left.length
          ? {
              requests: [{ product: 'searchHistory', keywords: left }],
              lines: [{ item: 'search_trend', quantity: left.length, unitPrice: rowUsd, fee: baseUsd }],
              plan: { keys: left.map(normalize), subject: left[0] },
            }
          : null,
      }
    },
  }
}

const thisMonth = (now: number) => new Date(now).toISOString().slice(0, 7)
const calendarMonth = (now: number) => Number(thisMonth(now).slice(5))
const none = { prepareFrom: null, onlineBy: null, startsIn: null, peaksIn: null }
const described = <R extends store.TrendRow>({ starts, peak, ends, ...row }: R, now: number) => ({
  ...row,
  ...(nextSeason({ starts, peak, ends }, thisMonth(now)) ?? none),
  plan: seasonPlan({ starts, ends }, thisMonth(now)),
})
type Described<R extends store.TrendRow> = Omit<R, 'starts' | 'peak' | 'ends'> &
  Pick<store.TrendRow, 'phrase'> & {
    [name in keyof typeof none]: string | null
  } & { plan: ReturnType<typeof seasonPlan> }
export type SearchTrend = Described<store.ListedTrend>
export type SearchTrends = Omit<Awaited<ReturnType<typeof store.list>>, 'rows'> & {
  rows: SearchTrend[]
  // The current one, from which the plan of every phrase starts.
  month: string
  withheld: boolean
}
const own = <T>() => z.custom<T>()

export function searchTrends(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  { q, sort, ...rest }: TrendsInput,
  range: { limit: number; offset: number },
) {
  return moduleQuery('keywords', db, actor, site, own<SearchTrends>(), async (tx, s) => {
    const now = Date.now()
    const filter = { ...rest, ...(q !== undefined && { q: normalize(q) }) }
    const options = { ...range, ...(sort && { sort }), now: calendarMonth(now) }
    const { rows, ...found } = await store.list(tx, s, filter, options)
    const withheld =
      !found.all && (await keywordDiscovery.withheldParts(tx)).includes('keywordDiscovery')
    return { ...found, rows: rows.map((row) => described(row, now)), month: thisMonth(now), withheld }
  })
}
export function searchTrend(db: Database, actor: Principal, site: WorkspaceId, id: string) {
  const Found = own<Described<store.WholeTrend> & { years: ReturnType<typeof yearsOf> }>()
  return moduleQuery('keywords', db, actor, site, Found, async (tx, s) => {
    const now = Date.now()
    const found = await store.get(tx, s, id, calendarMonth(now))
    if (!found) throw new Fault('not_found')
    return { ...described(found, now), years: yearsOf(found.months) }
  })
}
