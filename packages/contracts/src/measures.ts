import { searchSummary, type SearchRowFocus, type SearchValue } from './analytics.ts'
import { searchLoss } from './content-signals.ts'

// The metrics of Search Console and visitor reports and what a change of them means.
// The app, exports and programs read the same functions.
export const searchMetrics = ['clicks', 'impressions', 'ctr', 'position'] as const
export const visitorMetrics = ['visitors', 'visits', 'views', 'bounce', 'duration'] as const
export type Measure = (typeof searchMetrics)[number] | (typeof visitorMetrics)[number]
export type Measures = Partial<Record<Measure, number | null>>
export const isRate = (key: Measure) => key === 'ctr' || key === 'bounce'

// Rank movements count places gained. A lower bounce rate is good too, but
// its direction stays negative because the unit is percentage points.
export function change(
  metric: Measure,
  now: number | null | undefined,
  previous: number | null | undefined,
) {
  if (now == null || previous == null) return null
  if (now === previous) return 0
  if (metric === 'position') return previous - now
  if (metric === 'duration' || isRate(metric)) return now - previous
  return previous === 0 ? null : ((now - previous) / previous) * 100
}

type SearchResult = SearchValue & { name: string; previous: SearchValue | null }
type SearchMetric = keyof ReturnType<typeof searchSummary>
export function searchEntry(row: SearchResult) {
  const current = searchSummary([row])
  const prior = row.previous && searchSummary([row.previous])
  const movement = (key: SearchMetric) => change(key, current[key], prior?.[key])
  return {
    name: row.name,
    ...current,
    prior,
    clicksChange: movement('clicks'),
    impressionsChange: movement('impressions'),
    positionChange: movement('position'),
  }
}
export type SearchEntry = ReturnType<typeof searchEntry>

// Seen on the first page but hardly clicked, or close to it.
export function opportunity(values: Measures) {
  if (values.position == null || values.impressions == null || values.ctr == null) return null
  if (values.position <= 10 && values.impressions >= 20 && values.ctr < 1) return 'lowCtr'
  if (values.position >= 8 && values.position <= 20) return 'near'
  return null
}

// `shared` says that several pages of the website appear for the search query.
export function inFocus(
  row: SearchValue & { ctr: number | null },
  previous: SearchValue | null,
  focus: SearchRowFocus,
  shared: boolean,
) {
  switch (focus) {
    case 'all':
      return true
    case 'near':
      return row.position !== null && row.position >= 8 && row.position <= 20
    case 'lowCtr':
      return opportunity(row) === 'lowCtr'
    case 'growth':
      return previous !== null && row.clicks > previous.clicks
    case 'decline':
      return searchLoss(row, previous).declining
    case 'overlap':
      return shared
  }
}
