import { useState, type ReactNode } from 'react'
import {
  Button,
  DataTable,
  Panel,
  Segments,
  TimeChart,
  Trend,
  type ChartEvents,
  type Column,
} from '@crawlfoundry/ui'
import { shiftDay, windowDays, type PeriodSeries } from '@crawlfoundry/contracts/monitoring'
import { usePage } from './context.ts'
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
import { exampleSpark } from './analytics-examples.ts'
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
  const { t, locale } = usePage()
  const delta = change(metric, now, previous)
  const before = metricValue(metric, previous, locale, t)
  const description =
    t(metrics[metric]) +
    ' · ' +
    (previous == null ? t('msNoComparison') : t('msPrevious') + ' ' + before)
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
  sample,
  events,
  tools,
  plain = false,
}: {
  data: PeriodSeries
  sample: boolean
  events?: ChartEvents | undefined
  tools?: ReactNode
  // Tiles and chart only: the chart itself shows gaps and the covered part.
  plain?: boolean
}) {
  const { t, locale } = usePage()
  const google = data.kind === 'search'
  const through = sample ? undefined : measurementTime(data)
  const current = readings(data.current.values)
  const prior = comparison(data)
  const previous = prior ? readings(prior.values) : {}
  const keys: readonly Measure[] = google
    ? searchMetrics
    : sample
      ? ['visitors', 'views', 'bounce', 'duration']
      : ['visitors', 'visits', 'views', 'bounce', 'duration']
  const secondary =
    google || sample ? null : current.visitors == null && current.visits != null ? 'visitors' : 'visits'
  const [selection, select] = useState<Measure>()
  const [showPrior, switchDays] = useState(false)
  const [expanded, expand] = useState(false)
  const selected =
    selection && keys.includes(selection)
      ? selection
      : (keys.find((k) => current[k] != null) ?? (google ? 'clicks' : 'visitors'))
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
  const chartName = t('msTrend', { metric: t(metrics[selected]) })
  function format(metric: Measure, value: number | null | undefined) {
    if (value == null) return '–'
    if (metric === 'duration')
      return Math.floor(Math.round(value) / 60) + ':' + String(Math.round(value) % 60).padStart(2, '0')
    return metricValue(metric, value, locale, t)
  }
  return (
    <>
      <div
        className="measure-grid monitor-metrics"
        data-viz={google ? 'search' : 'visitors'}
        role="group"
        aria-label={t('msDetails')}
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
                  {i === 0 && <small>{google ? 'Search Console' : 'Analytics'}</small>}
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
                  {values.length > 1 && values.length === daily.length && (
                    <Trend
                      label={t(metrics[key])}
                      values={sample ? (exampleSpark[key] ?? values) : values}
                      reverse={!sample && key === 'position'}
                    />
                  )}
                </span>
              </Button>
            )
          })}
      </div>
      <Panel
        title={chartName}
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
            source={selected === 'position' ? 'rankings' : google ? 'search' : 'visitors'}
            events={events}
            title={chartName}
            series={{
              label: sample ? t('msRecent') : range(t, locale, measuredWindow(data.current)),
              points: series,
            }}
            previous={
              prior && compare && hasPrevious && !open
                ? {
                    label: sample ? t('msEarlier') : range(t, locale, prior.period),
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
        {plain && missing === delivered.length && (
          <div className="data-summary sub">{t('msUnavailable')}</div>
        )}
        {!plain && through && <p className="data-summary sub">{t('rpThrough', { time: through })}</p>}
        {!plain && google && data.current.availableFrom && (
          <p className="data-summary sub">
            {t('gpAvailableFrom', { date: formatDay(data.current.availableFrom, locale) })}
          </p>
        )}
        {!plain && missing > 0 && (
          <div className="data-summary sub">
            {missing === delivered.length ? t('msUnavailable') : t('msIncomplete', { count: missing })}
          </div>
        )}
        {!plain && google && !sample && missing < delivered.length && !hasPrevious && (
          <div className="data-summary sub">{prior ? t('msNoPriorDays') : t('msNoPrior')}</div>
        )}
        {!plain && !sample && (data.current.days.length > 0 || !!prior?.days.length) && (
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
      </Panel>
    </>
  )
}
