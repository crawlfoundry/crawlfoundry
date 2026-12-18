import { useId, type ReactNode } from 'react'
import { Button, Icon, type SymbolName } from '@crawlfoundry/ui'
import { displayDate, usePage } from './context.ts'
import type { Label, Locale, Translate } from './messages.ts'
import {
  aggregate,
  countJobs,
  type Reading,
  type Source,
  type State,
  type Website,
} from './dashboard-data.ts'
import { sampleLine } from './dashboard-examples.ts'
import type { PeriodStatus } from './dashboard-periods.tsx'

export const states = [
  'blocked',
  'unresolved',
  'failed',
  'acceptance_unknown',
  'running',
  'queued',
  'completed',
  'cancelled',
] as const
const labels = {
  partial: ['koPartial', 'warn', 'warning'],
  waiting: ['koWaiting', 'neutral', 'clock'],
  checking: ['mlChecking', 'info', 'clock'],
  blocked: ['blocked', 'bad', 'warning'],
  review: ['dbReview', 'warn', 'clock'],
  running: ['running', 'info', 'activity'],
  planned: ['dbPlanned', 'neutral', 'clock'],
  completed: ['completed', 'good', 'check'],
  cancelled: ['cancelled', 'neutral', 'close'],
  queued: ['queued', 'neutral', 'clock'],
  failed: ['failed', 'bad', 'error'],
  unresolved: ['unresolved', 'warn', 'warning'],
  acceptance_unknown: ['acceptance_unknown', 'warn', 'clock'],
} as const satisfies Record<State, [Label, string, SymbolName]>

export function stateLabel(value: State) {
  return labels[value][0]
}
export function stateTitle(value: State, short = false): Label {
  if (value === 'running') return 'current'
  if (value === 'review') return short ? 'dbReviews' : 'dbToReview'
  return stateLabel(value)
}

export function JobTag({ state, extra }: { state: State; extra?: number }) {
  const { t } = usePage()
  const [label, tone, icon] = labels[state]
  return (
    <span className="db-tag" data-viz={tone}>
      {extra === undefined ? <span className="db-dot" /> : <Icon name={icon} />}
      {t(label)}
      {extra ? ' +' + extra : ''}
    </span>
  )
}

export function StatusFilters({
  entries,
  status,
  choose,
}: {
  entries: { state: State; count: number }[]
  status: string | undefined
  choose: (value: State | undefined) => void
}) {
  const { t } = usePage()
  return (
    <div className="db-states">
      {entries.map(({ state, count }) => {
        const [, tone, icon] = labels[state]
        return (
          <Button
            key={state}
            className="db-state"
            data-viz={tone}
            aria-pressed={status === state}
            onClick={() => choose(status === state ? undefined : state)}
          >
            <span className="db-icon">
              <Icon name={icon} />
            </span>
            {t(stateTitle(state))}
            <b>{count}</b>
          </Button>
        )
      })}
    </div>
  )
}

export function Spark({ values, area = false }: { values: (number | null)[]; area?: boolean }) {
  const id = useId()
  const present = values.filter((v) => v !== null)
  if (present.length < 2 || !values.some((v, i) => v !== null && values[i + 1] != null)) return null
  const min = Math.min(...present)
  const span = Math.max(...present) - min
  const path = values
    .map((v, i) => {
      if (v === null) return ''
      const x = ((100 * i) / (values.length - 1)).toFixed(1)
      const y = span ? 32 - (29 * (v - min)) / span : 18
      return (values[i - 1] == null ? 'M' : 'L') + x + ' ' + y.toFixed(1)
    })
    .join(' ')
  return (
    <svg className="db-spark" viewBox="0 0 100 36" preserveAspectRatio="none" aria-hidden="true">
      {area && present.length === values.length && (
        <>
          <defs>
            <linearGradient id={id} x2="0" y2="100%">
              <stop stopColor="currentColor" stopOpacity=".42" />
              <stop offset="1" stopColor="currentColor" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={path + ' V36 H0 Z'} fill={'url(#' + id + ')'} />
        </>
      )}
      <path
        d={path}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  )
}

// The same names on every step. Where a step can only add up daily visits, a mark
// on the card says so (PeriodMarks) instead of a renamed column.
export function columnLabels(source: 'b' | 'g'): Label[] {
  return source === 'g'
    ? ['msClicks', 'msImpressions', 'dbCTR', 'msPosition']
    : ['msVisitors', 'msViews', 'dbBounce', 'dbDuration']
}

// Small marks beside a card title: loading, partial coverage, older data, daily
// visits and a failed load. Each explains itself in its tooltip, no line of its own.
export function PeriodMarks({
  period,
  stale = false,
  visits = false,
  status,
}: {
  period?: (Pick<Reading, 'from' | 'limited' | 'through'> & { since?: string }) | undefined
  stale?: boolean
  visits?: boolean
  status?: PeriodStatus | undefined
}) {
  const { locale, t } = usePage()
  const date = (day: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(day))
  const marks: [string, SymbolName, string][] = []
  if (status?.loading) marks.push(['loading', 'loading', t('dbMarkLoading')])
  // One mark for what the window does not hold: a later first day, days the source
  // has not delivered yet, or both.
  const coverage = [
    period?.limited && period.from ? t('dbMarkFrom', { date: date(period.since ?? period.from) }) : '',
    period?.through ? t('dbMarkThrough', { date: date(period.through) }) : '',
    period?.limited && status?.loading ? t('dbMarkLoading') : '',
  ].filter(Boolean)
  if (coverage.length) marks.push(['coverage', 'info', coverage.join(' · ')])
  if (stale) marks.push(['older', 'history', t('dbOlder')])
  if (visits) marks.push(['visits', 'activity', t('dbMarkVisits')])
  for (const { domain, label } of status?.problems ?? [])
    marks.push(['warning', 'warning', domain + ' · ' + t(label)])
  return (
    <span className="db-marks">
      {marks.map(([kind, icon, title], i) => (
        <span key={i} className="db-mark" data-mark={kind} role="img" aria-label={title} title={title}>
          <Icon name={icon} />
        </span>
      ))}
    </span>
  )
}

export function periodCaption(
  reading: Pick<Reading, 'from' | 'to' | 'limited' | 'fetchedAt'>,
  locale: Locale,
  t: Translate,
) {
  if (!reading.from) return ''
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' })
  return (
    date.formatRange(new Date(reading.from), new Date(reading.to)) +
    (reading.fetchedAt ? ' · ' + t('dbData', { date: displayDate(reading.fetchedAt, locale) }) : '')
  )
}

export function formatValue(
  source: 'b' | 'g',
  index: number,
  value: number | null | undefined,
  locale: Locale,
) {
  if (value == null) return '–'
  if (source === 'b' && index === 3) {
    const seconds = Math.round(value)
    return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
  }
  const digits = source === 'g' && index >= 2 ? 1 : 0
  return (
    value.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits }) +
    (index === 2 ? ' %' : '')
  )
}

export function Change({ value }: { value: number | null }) {
  const { locale, t } = usePage()
  if (value === null) return null
  const number = Number(value.toFixed(1))
  const trend = number > 0 ? 'up' : number < 0 ? 'down' : 'equal'
  return (
    <span title={t('dbChange')} className={'db-delta ' + trend}>
      {trend !== 'equal' && <Icon name={trend} />}
      {number.toLocaleString(locale, {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
        signDisplay: 'exceptZero',
      })}{' '}
      %
    </span>
  )
}

function CountLine({ counts, tones }: { counts: number[]; tones: string[] }) {
  const sum = counts.reduce((a, b) => a + b, 0)
  if (!sum) return null
  return (
    <svg className="db-job-line" viewBox="0 0 320 6" preserveAspectRatio="none" aria-hidden="true">
      {counts.map(
        (n, i) =>
          n > 0 && (
            <rect
              key={i}
              x={(320 * counts.slice(0, i).reduce((a, b) => a + b, 0)) / sum}
              width={Math.max(1, (320 * n) / sum - 2)}
              height="6"
              rx="3"
              fill="currentColor"
              data-viz={tones[i]}
            />
          ),
      )}
    </svg>
  )
}

export function Summaries({
  rows,
  source,
  exampleSeed,
  visits,
  loads,
  change,
  choose,
}: {
  rows: Website[]
  source: Source
  exampleSeed: number | undefined
  visits: boolean
  loads?: ((source: Source) => PeriodStatus) | undefined
  change: (source: Source) => void
  choose: (state: State) => void
}) {
  const { locale, t } = usePage()
  const example = exampleSeed !== undefined
  const status: State[] = ['running', example ? 'review' : 'queued', 'blocked']
  const counts = status.map((state) => countJobs(rows, state))
  const heading = (icon: SymbolName, label: Label, n: number, marks?: ReactNode) => (
    <span className="db-metric-head">
      <span>
        <span className="db-icon">
          <Icon name={icon} />
        </span>
        {t(label)}
        {marks}
      </span>
      <small>{t('dbConnected', { n, total: rows.length })}</small>
    </span>
  )
  return (
    <div className="db-summaries">
      {(['b', 'g'] as const).map((key, i) => {
        const { count, period, series, stale } = aggregate(rows, key)
        const titles = columnLabels(key)
        const info = period ? periodCaption(period, locale, t) : ''
        return (
          <Button
            key={key}
            className="db-metric"
            data-viz={key === 'b' ? 'visitors' : 'search'}
            aria-pressed={source === key}
            onClick={() => change(key)}
            title={
              [info, !example && key === 'b' && !visits && count > 1 ? t('dbVisitorNote') : '']
                .filter(Boolean)
                .join(' · ') || undefined
            }
          >
            {heading(
              i ? 'search' : 'team',
              i ? 'dbSearch' : 'msVisitors',
              count,
              !example && (
                <PeriodMarks
                  period={period}
                  stale={stale}
                  visits={key === 'b' && visits && count > 0}
                  status={loads?.(key)}
                />
              ),
            )}
            <span className="db-values">
              {series.map(({ value, line }, j) => (
                <span key={j}>
                  <span>{t(titles[j] ?? 'noData')}</span>
                  <b>{formatValue(key, j, value, locale)}</b>
                  <Spark
                    values={
                      exampleSeed === undefined || !count
                        ? line
                        : sampleLine(exampleSeed + i * 7 + j, i ? 4 : 9)
                    }
                    area
                  />
                </span>
              ))}
            </span>
            {!example && period?.from && (
              <small className="db-window">
                {new Intl.DateTimeFormat(locale, {
                  day: 'numeric',
                  month: 'short',
                  timeZone: 'UTC',
                }).formatRange(new Date(period.from), new Date(period.to))}
              </small>
            )}
          </Button>
        )
      })}
      <section className="db-metric db-orders" data-viz="neutral" data-selected={source === 'a'}>
        <Button variant="link" aria-pressed={source === 'a'} onClick={() => change('a')}>
          {heading(
            example ? 'bot' : 'jobs',
            example ? 'dbAgents' : 'jobs',
            rows.filter((row) => countJobs([row]) > 0).length,
          )}
        </Button>
        <div className="db-values">
          {status.map((state, i) => (
            <Button variant="link" key={state} onClick={() => choose(state)}>
              <span>{t(stateTitle(state, true))}</span>
              <b>{counts[i]}</b>
            </Button>
          ))}
        </div>
        <CountLine counts={counts} tones={status.map((state) => labels[state][1])} />
      </section>
    </div>
  )
}
