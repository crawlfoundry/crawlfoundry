import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import type { Window } from '@crawlfoundry/contracts/analytics'
import type { SymbolName } from '@crawlfoundry/ui'
import type { Locale, Translate } from './messages.ts'
import { formatDay } from './analytics-labels.ts'
import { exampleAuditTrend, exampleRankingTrend } from './overview-examples.ts'
import { reports, type Area, type OverviewData } from './overview-data.ts'

export type Metric = {
  title: string
  icon: SymbolName
  value: number | null
  area: Area
  source: string
  change?: number | undefined
  percent?: boolean
  series?: number[]
}

// Missing days must not be joined into a continuous line.
export function trend<T extends { date: string }>(
  series: { period: Window; days: T[] } | undefined,
  read: (day: T) => number | null,
) {
  if (!series) return []
  const from = Date.parse(series.period.from)
  if (series.days.length !== 1 + (Date.parse(series.period.to) - from) / 86400000) return []
  const values: number[] = []
  for (const day of series.days) {
    const value = read(day)
    if (value == null || Date.parse(day.date) !== from + values.length * 86400000) return []
    values.push(value)
  }
  return values
}

export function change(current?: number | null, previous?: number | null, position = false) {
  if (current == null || previous == null) return
  if (position) return previous - current
  return previous > 0 ? (100 * (current - previous)) / previous : undefined
}

export function overviewMetrics(
  t: Translate,
  locale: Locale,
  site: Pick<WorkspaceOverview, 'latest' | 'modules'>,
  data: OverviewData,
) {
  const { traffic, search } = reports(data)
  const { modules, latest } = site
  const metrics: Metric[] = []
  if (modules?.includes('monitoring')) {
    const key =
      traffic?.current.values.visitors == null && traffic?.current.values.visits != null
        ? 'visits'
        : 'visitors'
    const value = traffic?.current.values[key] ?? null
    metrics.push({
      title: t(key === 'visits' ? 'msVisits' : 'msVisitors'),
      icon: 'team',
      value,
      area: 'monitoring',
      source: 'Analytics',
      change: change(value, traffic?.previous?.values[key]),
      percent: true,
      series: trend(traffic?.current, (day) => day[key]),
    })
  }
  if (modules?.includes('googleSearch')) {
    const value = search?.current.values.clicks ?? null
    metrics.push({
      title: t('ovGoogleClicks'),
      icon: 'search',
      value,
      area: 'googleSearch',
      source: 'Search Console',
      change: change(value, search?.previous?.values.clicks),
      percent: true,
      series: trend(search?.current, (day) => day.clicks),
    })
  }
  // The actual mean is supplied by Search Console. A paginated keyword list has no global mean.
  if (modules?.includes('keywords') || (search && modules?.includes('googleSearch'))) {
    const example = data.sample && modules?.includes('keywords')
    const position =
      modules?.includes('googleSearch') || example ? search?.current.values.position : null
    if (position != null) {
      metrics.push({
        title: t('msPosition'),
        icon: 'trend',
        value: position,
        area: example ? 'rankings' : 'googleSearch',
        source: example ? t('rankings') : 'Search Console',
        change: change(position, search?.previous?.values.position, true),
        // A smaller position number is an improvement.
        series: example
          ? exampleRankingTrend
          : trend(search?.current, (day) => (day.position == null ? null : -day.position)),
      })
    } else if (modules?.includes('keywords')) {
      metrics.push({
        title: t('kwTopTen'),
        icon: 'trend',
        value: data.rankings?.withSerp ? data.rankings.topTen : null,
        area: 'rankings',
        source: t('rankings'),
      })
    } else {
      metrics.push({
        title: t('msPosition'),
        icon: 'trend',
        value: null,
        area: 'googleSearch',
        source: 'Search Console',
      })
    }
  }
  metrics.push(
    data.sample
      ? {
          title: t('ovAuditScore'),
          icon: 'audit',
          value: 78,
          area: 'audit',
          source: t('ovGood'),
          change: 3,
          series: exampleAuditTrend,
        }
      : {
          title: t('pages'),
          icon: 'audit',
          value: latest?.pagesChecked ?? null,
          area: 'audit',
          source: latest
            ? formatDay(new Date(latest.checkedAt).toISOString().slice(0, 10), locale)
            : t('audit'),
        },
  )
  return metrics
}
