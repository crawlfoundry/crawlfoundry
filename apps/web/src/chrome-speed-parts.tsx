import { Fragment, type ReactNode } from 'react'
import { Button } from '@crawlfoundry/ui'
import type { speedPlace, speedValue } from '@crawlfoundry/contracts/chrome-speed'
import type { VitalMetric } from '@crawlfoundry/contracts/monitoring'
import { coreMetrics, rateVital } from '@crawlfoundry/contracts/vitals'
import { formatDay } from './analytics-labels.ts'
import {
  scaleAt,
  scaleParts,
  speedDelta,
  speedMoved,
  speedNames,
  speedText,
  type SpeedMetric,
} from './chrome-speed-data.ts'
import { usePage } from './context.ts'

export const ratings = { good: 'auVitExcellent', medium: 'auVitMedium', poor: 'auVitPoor' } as const

// A figure in the colour of its rating. The word stands beside it for everybody who cannot see it.
export function SpeedFigure({ metric, value }: { metric: SpeedMetric; value: number | null }) {
  const { t, locale } = usePage()
  if (value === null) return <span className="sub">–</span>
  const rating = rateVital(metric, value)
  return (
    <span className={'rv-figure ' + rating} title={t(ratings[rating])}>
      {speedText(metric, value, locale)}
      <span className="sr"> {t(ratings[rating])}</span>
    </span>
  )
}

// The point of a value between good, medium and poor. The limits stand at the same place for
// every kind of value, so rows and columns can be compared at a glance.
export function SpeedScale({ metric, value }: { metric: SpeedMetric; value: number | null }) {
  return (
    <ScaleBar metric={metric} value={value}>
      <SpeedFigure metric={metric} value={value} />
    </ScaleBar>
  )
}
export function ScaleBar({
  metric,
  value,
  children,
}: {
  metric: VitalMetric
  value: number | null
  children: ReactNode
}) {
  const [first, second] = scaleParts
  return (
    <span className="rv-scale">
      <svg aria-hidden="true" className={value === null ? 'empty' : rateVital(metric, value)}>
        <rect className="good" x="0" y="4" width={first - 1 + '%'} height="6" rx="2" />
        <rect className="medium" x={first + '%'} y="4" width={second - first - 1 + '%'} height="6" />
        <rect className="poor" x={second + '%'} y="4" width={100 - second + '%'} height="6" rx="2" />
        {value !== null && <circle cx={scaleAt(metric, value) + '%'} cy="7" r="5" />}
      </svg>
      {children}
    </span>
  )
}

// Less is better for every value, so the arrow shows the direction and the colour the rating.
export function SpeedDelta({
  metric,
  change,
  since,
}: {
  metric: SpeedMetric
  change: number | null
  since?: string | undefined
}) {
  const { t, locale } = usePage()
  if (change === null) return null
  const moved = speedMoved(metric, change)
  const value = speedDelta(metric, change, locale)
  const date = since ? formatDay(since, locale) : ''
  const title = moved
    ? t(change < 0 ? 'csBetter' : 'csWorse', { value }) + (since ? ' ' + t('csSince', { date }) : '')
    : t('csSame') + (since ? ' ' + t('csSince', { date }) : '')
  return (
    <span className={'ca-delta ' + (!moved ? 'flat' : change < 0 ? 'up' : 'down')} title={title}>
      <span className="sr">{title}</span>
      {moved && <span aria-hidden="true">{change < 0 ? '▼' : '▲'}</span>}
      <b aria-hidden="true">{moved ? value : '±0'}</b>
    </span>
  )
}

export type SpeedCard = {
  value: ReturnType<typeof speedValue>
  // Why there is no value.
  reason?: string | undefined
  lab: number | null
  change: number | null
  since?: string | undefined
  place?: ReturnType<typeof speedPlace>
}
// The three main values, each with real visitors beside the lab. One of them is chosen for the
// charts and tables below. Every card keeps its size, whatever is known.
export function SpeedCards({
  cards,
  selected,
  change,
  labTitle,
}: {
  cards: Record<SpeedMetric, SpeedCard>
  selected: SpeedMetric
  change: (metric: SpeedMetric) => void
  labTitle: string
}) {
  const { t, locale } = usePage()
  const percent = (share: number) => share.toLocaleString(locale, { style: 'percent' })
  return (
    <div className="rv-cards" role="group" aria-label={t('auVitMetric')}>
      {coreMetrics.map((metric) => {
        const { value, reason, lab, change: moved, since, place } = cards[metric]
        const { good = null, poor = null } = value ?? {}
        const shares = good !== null && poor !== null ? { good, poor } : null
        return (
          <Button
            key={metric}
            variant="ghost"
            className="rv-card"
            aria-pressed={selected === metric}
            onClick={() => change(metric)}
          >
            <span className="rv-head">
              <span>
                <b>{metric.toUpperCase()}</b> <span>{t(speedNames[metric])}</span>
              </span>
              {place && <span className="rv-place">{t('csPlace', { ...place })}</span>}
            </span>
            <span className="rv-duo">
              <span>
                <small>{t('csReal')}</small>
                <span className="rv-value">
                  <strong>
                    <SpeedFigure metric={metric} value={value?.p75 ?? null} />
                  </strong>
                  <SpeedDelta metric={metric} change={moved} since={since} />
                </span>
              </span>
              <span title={metric === 'inp' ? t('csNoLabInp') : labTitle}>
                <small>{t('csLab')}</small>
                <strong>
                  <SpeedFigure metric={metric} value={lab} />
                </strong>
              </span>
            </span>
            <svg className="rv-shares" aria-hidden="true">
              <rect className="none" width="100%" height="7" rx="3" />
              {shares && (
                <>
                  <rect className="medium" width="100%" height="7" rx="3" />
                  <rect className="good" width={shares.good * 100 + '%'} height="7" rx="3" />
                  <rect
                    className="poor"
                    x={(1 - shares.poor) * 100 + '%'}
                    width={shares.poor * 100 + '%'}
                    height="7"
                    rx="3"
                  />
                </>
              )}
            </svg>
            <small className="rv-note">
              {shares
                ? t('csShares', { good: percent(shares.good), poor: percent(shares.poor) })
                : (reason ?? t('csGap'))}
            </small>
          </Button>
        )
      })}
    </div>
  )
}

export function SpeedState({ children }: { children: ReactNode }) {
  return <small className="rv-state">{children}</small>
}

// A path breaks at its slashes first, only then inside a word.
export function PagePath({ path }: { path: string }) {
  return (
    <bdi>
      {path.split('/').map((part, i) => (
        <Fragment key={i}>
          {i > 0 && '/'}
          {i > 0 && <wbr />}
          {part}
        </Fragment>
      ))}
    </bdi>
  )
}
