import { useState } from 'react'
import { Panel, Segments, TimeChart, type ChartSource } from '@crawlfoundry/ui'
import { shiftDay, windowDays, type ReportData } from '@crawlfoundry/contracts/monitoring'
import { usePage } from './context.ts'
import type { Measure } from './analytics-data.ts'
import { formatDay, isRate, metrics, metricValue, range } from './analytics-labels.ts'
import { comparison, measuredWindow, readings, undelivered } from './monitor-report-data.ts'
import { reports, type OverviewData } from './overview-data.ts'

type Hover = { index: number | undefined; change: (index: number | undefined) => void }

function TrendCard({
  title,
  source,
  report,
  options,
  from,
  length,
  hover,
}: {
  title: string
  source: ChartSource
  report: ReportData
  options: Measure[]
  from: string
  length: number
  hover: Hover
}) {
  const { t, locale } = usePage()
  const [selected, select] = useState<Measure>()
  const totals = readings(report.current.values)
  const available = options.filter((key) => totals[key] != null)
  const metric = selected && available.includes(selected) ? selected : (available[0] ?? options[0])
  if (!metric) return null
  const prior = comparison(report)
  const size = windowDays(report.current.period)
  const now = new Map(report.current.days.map((day) => [day.date, readings(day)[metric] ?? null]))
  const before = new Map(prior?.days.map((day) => [day.date, readings(day)[metric] ?? null]))
  const dates = Array.from({ length }, (_, i) => shiftDay(from, i))
  const pending = t('msNotDelivered')
  const points = dates.map((date) => ({
    date,
    value: now.get(date) ?? null,
    ...(undelivered(report.current, date) ? { note: pending } : {}),
  }))
  const earlier = dates.map((date) => ({ date, value: before.get(shiftDay(date, -size)) ?? null }))
  return (
    <Panel
      className="ov-trend-card"
      title={title}
      tools={
        available.length > 1 ? (
          <Segments
            label={t('ovTrendMetric')}
            value={metric}
            options={available.map((value) => ({ value, label: t(metrics[value]) }))}
            change={select}
          />
        ) : null
      }
    >
      <TimeChart
        key={metric}
        source={metric === 'position' ? 'rankings' : source}
        title={title + ' · ' + t(metrics[metric])}
        height={188}
        hover={hover}
        series={{ label: range(t, locale, measuredWindow(report.current)), points }}
        previous={
          prior && earlier.some((point) => point.value !== null)
            ? { label: range(t, locale, prior.period), points: earlier }
            : undefined
        }
        tick={(day) => formatDay(day, locale, false)}
        date={(day) => formatDay(day, locale)}
        unavailable={t('msUnavailable')}
        reverse={metric === 'position'}
        fractional={isRate(metric)}
        display={(value) => metricValue(metric, value, locale, t)}
      />
    </Panel>
  )
}

// Visitors and Google Search by day, side by side on one shared time axis.
export function OverviewTrends({ data }: { data: OverviewData }) {
  const { t } = usePage()
  const [index, change] = useState<number>()
  const { search, traffic } = reports(data)
  const shown = [traffic, search].filter(
    (report) => report !== undefined && report.current.days.length > 1,
  )
  if (!shown.length) return null
  const from = shown.map((report) => report!.current.period.from).sort()[0]!
  const to = shown
    .map((report) => report!.current.period.to)
    .sort()
    .at(-1)!
  const length = windowDays({ from, to })
  const hover = { index, change }
  return (
    <div className="ov-trends">
      {traffic && shown.includes(traffic) && (
        <TrendCard
          title={t('ovTrendVisitors')}
          source="visitors"
          report={traffic}
          options={['visitors', 'visits', 'views']}
          from={from}
          length={length}
          hover={hover}
        />
      )}
      {search && shown.includes(search) && (
        <TrendCard
          title={t('ovTrendSearch')}
          source="search"
          report={search}
          options={['clicks', 'impressions', 'position']}
          from={from}
          length={length}
          hover={hover}
        />
      )}
    </div>
  )
}
