import {
  type Filter,
  type Intent,
  type KeywordRow,
  type Library,
  type Origin,
  type Position,
  type RankDoubt,
  type Statistics,
} from '@crawlfoundry/contracts/keywords'
import { monthChange, monthNumber } from '@crawlfoundry/contracts/keyword-insights'
import { supplierAmount } from './order-money-data.ts'
import type { Locale } from './messages.ts'

export {
  clickRates,
  estimateClicks,
  expectedClicks,
  monthChange,
} from '@crawlfoundry/contracts/keyword-insights'

const readingLabels = { manual: 'kwManual', file: 'kwFromCsv', provider: 'kwProvider' } as const
export function readingLabel(source: Position['source']) {
  return readingLabels[source]
}
const originLabels = {
  manual: 'kwManual',
  csv: 'kwFromCsv',
  autocomplete: 'krAutocomplete',
  search_console: 'krConsole',
  audit: 'krAudit',
  domains: 'klOriginDomains',
  ai_answers: 'klOriginAiAnswers',
  ideas: 'klOriginIdeas',
} as const satisfies Record<Origin, string>
export function originLabel(origin: Origin) {
  return originLabels[origin]
}
export const intentKey = {
  informational: 'klInfo',
  navigational: 'klBrand',
  commercial: 'kwIntentCommercial',
  transactional: 'kwIntentTransactional',
} as const satisfies Record<Intent, string>

export type Entry = {
  id: string
  phrase: string
  lists: string[]
  metrics: Statistics | null
  position: number | null
  url: string | null
  delta: number | 'new' | null
  change: number | null
  ranks: number[]
  saved?: KeywordRow
  status?: 'plan' | 'work' | 'live' | 'open'
}
export type Summary = Pick<Library, 'total' | 'summary' | 'withSerp' | 'topTen' | 'lists'>
export const libraryDefaults: Filter = { page: 1, order: 'volume', desc: true }
export const rankingDefaults: Filter = { page: 1, tracked: true, order: 'position', desc: false }
export function currency(
  price: { minor: number; currency: string } | null | undefined,
  locale: Locale,
  rate?: string,
) {
  if (price?.currency === 'USD') return supplierAmount((price.minor / 100).toFixed(2), locale, rate)
  return price
    ? new Intl.NumberFormat(locale, { style: 'currency', currency: price.currency }).format(
        price.minor / 100,
      )
    : '–'
}
// A held back loss: the newest measurement did not contain the website, a further one decides.
export const undecided = (doubt: RankDoubt | undefined) => !!doubt && doubt.state !== 'shallow'
export function rankChange({
  position,
  previous,
  doubt,
}: Pick<KeywordRow, 'position' | 'previous' | 'doubt'>) {
  if (
    undecided(doubt) ||
    !position ||
    position.organic === null ||
    !previous ||
    previous.depth !== position.depth ||
    previous.source !== position.source
  )
    return null
  return previous.organic === null ? 'new' : previous.organic - position.organic
}
export function comparableRanks(history: Position[]) {
  const start = history[0]
  const ranks: number[] = []
  for (const point of history) {
    if (point.organic === null || point.source !== start?.source || point.depth !== start.depth) break
    ranks.unshift(point.organic)
    if (ranks.length === 12) break
  }
  return ranks
}
export function recentDemand(points: Statistics['trend']) {
  const last = points.at(-1)
  if (!last) return []
  const end = monthNumber(last.month)
  const start = Math.max(monthNumber(points[0]?.month ?? last.month), end - 11)
  const byMonth = new Map(points.map(({ month, volume }) => [month, volume]))
  return Array.from({ length: end - start + 1 }, (_, i) => {
    const month = start + i - 1
    const date =
      String(Math.floor(month / 12)).padStart(4, '0') +
      '-' +
      String((month % 12) + 1).padStart(2, '0') +
      '-01'
    return { date, value: byMonth.get(date) ?? null }
  })
}
// Bought keyword figures cover the whole country, also for a keyword with a
// place. Figures the customer entered there belong to the place.
export function nationalAtPlace(row: Pick<KeywordRow, 'location'>, source?: Position['source']) {
  return !!row.location && source === 'provider'
}
export function toEntry(row: KeywordRow): Entry {
  return {
    id: row.id,
    phrase: row.phrase,
    lists: row.lists,
    saved: row,
    metrics: row.metrics?.value ?? null,
    position: row.position?.organic ?? null,
    url: row.position?.url ?? null,
    delta: rankChange(row),
    ranks: comparableRanks(
      row.history ??
        row.dailyHistory ??
        [row.position, row.previous].filter((p): p is Position => p !== null),
    ),
    change: monthChange(row.metrics?.value.trend ?? []),
  }
}
