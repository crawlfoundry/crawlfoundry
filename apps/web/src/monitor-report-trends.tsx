import { useState, type ReactNode } from 'react'
import {
  Button,
  CardEmpty,
  DataTable,
  Panel,
  Segments,
  TimeChart,
  Trend,
  type ChartEvents,
  type Column,
} from '@crawlfoundry/ui'
import { shiftDay, windowDays, type PeriodSeries } from '@crawlfoundry/contracts/monitoring'
import { earlierName, overviewAgainst } from './comparison.ts'
import { usePage } from './context.ts'
import { googleEvents } from './google-events.ts'
import {
  change,
  comparison,
  days,
  readings,
  measuredWindow,
  measurementTime,
  undelivered,
} from './monitor-report-data.ts'
import { type Measure, searchMetrics } from './analytics-data.ts'
import { metrics, formatDay, range, lowerFirst, isRate, metricValue } from './analytics-labels.ts'

export function Difference({
  metric,
  now,
  previous,
}: {
  metric: Measure
  now?: number | null | undefined
  previous?: number | null | undefined
}) {
  const page = usePage()
  const { t, locale } = page
  const delta = change(metric, now, previous)
  const before = metricValue(metric, previous, locale, t)
  const description =
    t(metrics[metric]) +
    ' · ' +
    (previous == null ? t('msNoComparison') : earlierName(t, overviewAgainst(page)) + ' ' + before)
  if (delta == null) {
    return (
      <span className="monitor-missing" title={description}>
        {previous === 0 && now != null ? t('msZeroBase') : '–'}
      </span>
    )
  }
  const flat = Math.abs(delta) < 0.05
  const better = metric === 'bounce' ? delta < 0 : delta > 0
  const sign = delta < 0 ? '−' : '+'
  const number =
    sign +
    Math.abs(delta).toLocaleString(locale, {
      minimumFractionDigits: metric === 'bounce' || metric === 'duration' ? 0 : 1,
      maximumFractionDigits: 1,
    })
  const value = isRate(metric)
    ? t('msPoints', { value: number })
    : metric === 'duration'
      ? t('msSeconds', { value: number })
      : metric === 'position'
        ? number
        : number + (locale === 'de' ? '\u00a0%' : '%')
  return (
    <span className={'monitor-delta ' + (flat ? 'flat' : better ? 'up' : 'down')} title={description}>
      {!flat && <span aria-hidden="true">{delta > 0 ? '↗' : '↘'}</span>}
      {flat ? '±0' : value}
    </span>
  )
}

export function Trends({
  data,
  events: markers,
  tools,
  plain = false,
  engine,
  tiles = true,
}: {
  data: PeriodSeries
  events?: ChartEvents | undefined
  tools?: ReactNode
  // Tiles and chart only: the chart itself shows gaps and the covered part.
  plain?: boolean
  // One of two search engines side by side: its card names it, both show the same metric.
  engine?:
    | { id: 'search' | 'bing'; name: string; metric: Measure; select: (metric: Measure) => void }
    | undefined
  tiles?: boolean
}) {
  const { t, locale } = usePage()
  const google = data.kind === 'search'
  const through = measurementTime(data)
  const current = readings(data.current.values)
  const prior = comparison(data)
  const previous = prior ? readings(prior.values) : {}
  const keys: readonly Measure[] = google
    ? searchMetrics
    : ['visitors', 'visits', 'views', 'bounce', 'duration']
  const secondary = google
    ? null
    : current.visitors == null && current.visits != null
      ? 'visitors'
      : 'visits'
  const [own, choose] = useState<Measure>()
  const { metric: selection, select } = engine ?? { metric: own, select: choose }
  const [showPrior, switchDays] = useState(false)
  const [expanded, expand] = useState(false)
  // The course of a website starts with its visits, which goals and channels are counted by.
  const order = plain && !google ? (['visits', ...keys] as const) : keys
  const selected =
    selection && keys.includes(selection)
      ? selection
      : (order.find((k) => current[k] != null) ?? (google ? 'clicks' : 'visitors'))
  const daily = days(data.current)
  const earlier = prior && days(prior)
  const pending = t('msNotDelivered')
  const measured = daily.map(({ date, values }) => ({
    date,
    value: values?.[selected] ?? null,
    ...(undelivered(data.current, date) ? { note: pending } : {}),
  }))
  // A window the source only covers in part keeps its full width: the open
  // days stay empty instead of shrinking the axis to the measured part.
  const open = plain ? windowDays(data.current.period) - daily.length : 0
  const series =
    open > 0
      ? [
          ...Array.from({ length: open }, (_, i) => ({
            date: shiftDay(data.current.period.from, i),
            value: null,
          })),
          ...measured,
        ]
      : measured
  const compare = earlier?.map(({ date, values }) => ({ date, value: values?.[selected] ?? null }))
  const hasPrevious = compare?.some((p) => p.value !== null)
  // Days that are not delivered yet are open, not missing.
  const delivered = measured.filter((p) => !p.note)
  const missing = delivered.filter((p) => p.value === null).length
  const named = (text: string) => (engine ? engine.name + ' · ' + text : text)
  const chartName = named(t('msTrend', { metric: t(metrics[selected]) }))
  const viz = engine?.id ?? (google ? 'search' : 'visitors')
  const events =
    markers ??
    (viz === 'search'
      ? googleEvents(
          t,
          series.map((p) => p.date),
        )
      : undefined)
  function format(metric: Measure, value: number | null | undefined) {
    if (value == null) return '–'
    if (metric === 'duration')
      return Math.floor(Math.round(value) / 60) + ':' + String(Math.round(value) % 60).padStart(2, '0')
    // Side by side every place and rate carries one digit, as in the table below.
    if (engine && (metric === 'ctr' || metric === 'position'))
      return metricValue(metric, Math.round(value * 10) / 10, locale, t)
    return metricValue(metric, value, locale, t)
  }
  function coverageNotes() {
    return (
      <>
        {missing === delivered.length && (
          <CardEmpty shape="line" text={t(current[selected] == null ? 'msNotMeasured' : 'msNoDays')} />
        )}
        {!plain && through && <p className="data-summary sub">{t('rpThrough', { time: through })}</p>}
        {!plain && google && data.current.availableFrom && (
          <p className="data-summary sub">
            {t('gpAvailableFrom', { date: formatDay(data.current.availableFrom, locale) })}
          </p>
        )}
        {!plain && missing > 0 && missing < delivered.length && (
          <div className="data-summary sub">{t('msIncomplete', { count: missing })}</div>
        )}
        {!plain && google && missing < delivered.length && !hasPrevious && (
          <div className="data-summary sub">{prior ? t('msNoPriorDays') : t('msNoPrior')}</div>
        )}
      </>
    )
  }

  function dailyBreakdown() {
    return (
      <>
        {!plain && (data.current.days.length > 0 || !!prior?.days.length) && (
          <details className="monitor-days" onToggle={(event) => expand(event.currentTarget.open)}>
            <summary>{t('msDayTable')}</summary>
            {!google && missing < delivered.length && !hasPrevious && (
              <div className="data-summary sub">{prior ? t('msNoPriorDays') : t('msNoPrior')}</div>
            )}
            {prior && prior.days.length > 0 && (
              <div className="toolbar">
                <Segments
                  label={t('msDayTable')}
                  options={[
                    { value: 'now', label: range(t, locale, measuredWindow(data.current)) },
                    { value: 'prior', label: range(t, locale, prior.period) },
                  ]}
                  value={showPrior ? 'prior' : 'now'}
                  change={(v) => switchDays(v === 'prior')}
                />
              </div>
            )}
            {(daily.length <= 60 || expanded) && (
              <DataTable
                caption={t('msDayTable')}
                rows={showPrior && earlier && prior?.days.length ? earlier : daily}
                identify={(r) => r.date}
                empty={null}
                columns={[
                  {
                    id: 'date',
                    title: t('msDay'),
                    mobile: true,
                    display: (r) => (
                      <>
                        {formatDay(r.date, locale)}
                        {!showPrior && events?.byDay.has(r.date) && (
                          <div className="sub">{events.byDay.get(r.date)}</div>
                        )}
                      </>
                    ),
                    sort: (r) => r.date,
                  },
                  ...keys.map((key): Column<(typeof daily)[number]> => ({
                    id: key,
                    title: t(metrics[key]),
                    numeric: true,
                    mobile: key === selected,
                    display: (r) => format(key, r.values?.[key]),
                    sort: (r) => r.values?.[key] ?? -1,
                  })),
                ]}
              />
            )}
          </details>
        )}
      </>
    )
  }

  return (
    <>
      {tiles && (
        <div
          className="measure-grid monitor-metrics"
          data-viz={viz}
          role="group"
          aria-label={named(t('msDetails'))}
        >
          {keys
            .filter((k) => k !== secondary)
            .map((key, i) => {
              const values = daily.flatMap(({ values }) => {
                const value = values?.[key]
                return value == null ? [] : [value]
              })
              const delta = change(key, current[key], previous[key])
              const rising = (values.at(-1) ?? 0) >= (values[0] ?? 0)
              const good =
                delta == null ? rising !== lowerFirst(key) : key === 'bounce' ? delta <= 0 : delta >= 0
              return (
                <Button
                  key={key}
                  variant="row"
                  aria-pressed={key === selected}
                  onClick={() => select(key)}
                >
                  <span className="monitor-name">
                    {t(metrics[key])}
                    {i === 0 && !engine && <small>{google ? 'Search Console' : 'Analytics'}</small>}
                  </span>
                  <span className="monitor-value">
                    <span className="figure">{format(key, current[key])}</span>
                    {key === 'duration' && current[key] != null && <small>{t('msMinutes')}</small>}
                    {current[key] == null && <small>{t('msUnavailable')}</small>}
                    {!google && i === 0 && data.current.availableFrom && (
                      <small
                        title={t('gpAvailableFrom', {
                          date: formatDay(data.current.availableFrom, locale),
                        })}
                      >
                        {formatDay(data.current.availableFrom, locale, false)} –{' '}
                        {formatDay(data.current.period.to, locale, false)}
                      </small>
                    )}
                  </span>
                  <span className={'monitor-foot ' + (good ? 'up' : 'down')}>
                    <Difference metric={key} now={current[key]} previous={previous[key]} />
                    {!engine && values.length > 1 && values.length === daily.length && (
                      <Trend label={t(metrics[key])} values={values} reverse={key === 'position'} />
                    )}
                  </span>
                </Button>
              )
            })}
        </div>
      )}
      <Panel
        title={!engine && chartName}
        className="monitor-plot"
        tools={
          secondary || tools ? (
            <div className="feature-row visitor-chart-tools">
              {secondary && (
                <Button
                  variant="ghost"
                  aria-pressed={selected === secondary}
                  onClick={() => select(secondary)}
                >
                  {t(metrics[secondary])}{' '}
                  <strong>
                    {current[secondary] == null
                      ? t('msUnavailable')
                      : format(secondary, current[secondary])}
                  </strong>
                  {previous[secondary] != null && (
                    <Difference
                      metric={secondary}
                      now={current[secondary]}
                      previous={previous[secondary]}
                    />
                  )}
                </Button>
              )}
              {tools}
            </div>
          ) : null
        }
      >
        {missing < delivered.length && (
          <TimeChart
            key={selected}
            source={!engine && selected === 'position' ? 'rankings' : viz}
            events={events}
            title={chartName}
            series={{
              label: range(t, locale, measuredWindow(data.current)),
              points: series,
            }}
            previous={
              prior && compare && hasPrevious && !open
                ? {
                    label: range(t, locale, prior.period),
                    points: compare,
                  }
                : undefined
            }
            tick={(day) => formatDay(day, locale, false)}
            date={(day) => formatDay(day, locale)}
            unavailable={t('msUnavailable')}
            reverse={selected === 'position'}
            fractional={isRate(selected)}
            display={(value) => format(selected, value)}
          />
        )}
        {coverageNotes()}
        {dailyBreakdown()}
      </Panel>
    </>
  )
}
