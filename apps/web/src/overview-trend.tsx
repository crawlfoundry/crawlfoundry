import { useState } from 'react'
import { CardEmpty, Segments, TimeChart, type ChartSource } from '@crawlfoundry/ui'
import { shiftDay, windowDays, type ReportData } from '@crawlfoundry/contracts/monitoring'
import { usePage } from './context.ts'
import type { Measure } from './analytics-data.ts'
import { formatDay, isRate, metrics, metricValue, range } from './analytics-labels.ts'
import { change, comparison, measuredWindow, readings, undelivered } from './monitor-report-data.ts'
import { AreaCard, BarList, Delta, Rows } from './overview-parts.tsx'
import { reports, type OverviewData, type Tile, type Tiles } from './overview-data.ts'

type Hover = { index: number | undefined; change: (index: number | undefined) => void }
type SourceArea = 'monitoring' | 'googleSearch'
const measures = {
  monitoring: ['visitors', 'visits', 'views'],
  googleSearch: ['clicks', 'impressions', 'position'],
} as const satisfies Record<SourceArea, Measure[]>
const sources = { monitoring: 'visitors', googleSearch: 'search' } as const satisfies Record<
  SourceArea,
  ChartSource
>

// One connected source: the chosen figure, its days and its largest rows. Alone
// on the board it takes the full width and adds a second list.
function SourceCard({
  area,
  report,
  tile,
  wide,
  from,
  length,
  hover,
}: {
  area: SourceArea
  report: ReportData
  tile: Tile | undefined
  wide: boolean
  from: string
  length: number
  hover: Hover
}) {
  const { t, locale } = usePage()
  const [selected, select] = useState<Measure>()
  const totals = readings(report.current.values)
  const options: Measure[] = [...measures[area]]
  const available = options.filter((key) => totals[key] != null)
  const metric =
    selected && available.includes(selected) ? selected : (available[0] ?? measures[area][0])
  const prior = comparison(report)
  // The dashed line lies on the same days of the chart, a period or a year apart.
  const back = prior ? windowDays({ from: prior.period.from, to: report.current.period.from }) - 1 : 0
  const now = new Map(report.current.days.map((day) => [day.date, readings(day)[metric] ?? null]))
  const before = new Map(prior?.days.map((day) => [day.date, readings(day)[metric] ?? null]))
  const dates = Array.from({ length }, (_, i) => shiftDay(from, i))
  const pending = t('msNotDelivered')
  const points = dates.map((date) => ({
    date,
    value: now.get(date) ?? null,
    ...(undelivered(report.current, date) ? { note: pending } : {}),
  }))
  const earlier = dates.map((date) => ({ date, value: before.get(shiftDay(date, -back)) ?? null }))
  const title = t(area)
  const figure = (
    <div className="ov-stat">
      <strong>{metricValue(metric, totals[metric], locale, t)}</strong>
      <span>{t(metrics[metric])}</span>
      <Delta
        value={prior && change(metric, totals[metric], readings(prior.values)[metric])}
        percent={metric !== 'position'}
      />
    </div>
  )
  // A single day is a figure, not a course. A source without days says so in the chart's place.
  const measured = points.some((point) => point.value !== null)
  const chart = !measured ? (
    <div className="ov-plot">
      <CardEmpty shape="line" text={t('msNoDays')} />
    </div>
  ) : (
    report.current.days.length > 1 && (
      <div className="ov-plot">
        <TimeChart
          key={metric}
          source={metric === 'position' ? 'rankings' : sources[area]}
          title={title + ' · ' + t(metrics[metric])}
          height={168}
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
      </div>
    )
  )
  const rows = tile && (
    <>
      {tile.rowUnit && <span className="sub">{tile.rowUnit}</span>}
      <Rows rows={tile.rows.slice(0, 3)} />
    </>
  )
  return (
    <AreaCard
      area={area}
      note={tile?.note}
      wide={wide}
      tools={
        available.length > 1 && (
          <Segments
            label={t('ovTrendMetric')}
            value={metric}
            options={available.map((value) => ({ value, label: t(metrics[value]) }))}
            change={select}
          />
        )
      }
    >
      {wide ? (
        <div className="ov-split">
          <div className="ov-lead">
            {figure}
            {rows}
          </div>
          {chart}
          {tile?.list && <BarList title={tile.list.title} rows={tile.list.rows} />}
        </div>
      ) : (
        <>
          {figure}
          {chart}
          {rows}
        </>
      )}
    </AreaCard>
  )
}

// Visitors and Google Search by day, side by side on one shared time axis.
export function OverviewTrends({
  data,
  tiles,
  areas,
}: {
  data: OverviewData
  tiles: Tiles
  areas: SourceArea[]
}) {
  const [index, change] = useState<number>()
  const { search, traffic } = reports(data)
  const shown = areas.flatMap((area) => {
    const report = area === 'monitoring' ? traffic : search
    return report ? [{ area, report }] : []
  })
  const periods = shown.map(({ report }) => report.current.period)
  const from = periods.map((period) => period.from).sort()[0]
  const to = periods
    .map((period) => period.to)
    .sort()
    .at(-1)
  if (!from || !to) return null
  const hover = { index, change }
  return (
    <div className="ov-trends">
      {shown.map(({ area, report }) => {
        const tile = tiles[area]
        return (
          <SourceCard
            key={area}
            area={area}
            report={report}
            tile={tile && typeof tile !== 'string' ? tile : undefined}
            wide={shown.length === 1}
            from={from}
            length={windowDays({ from, to })}
            hover={hover}
          />
        )
      })}
    </div>
  )
}
