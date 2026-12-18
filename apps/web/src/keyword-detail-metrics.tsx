import type { ReactNode } from 'react'
import { Bars, Meter, UrlLink } from '@crawlfoundry/ui'
import type { KeywordRow } from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import {
  clickRates,
  currency,
  estimateClicks,
  monthChange,
  rankChange,
  recentDemand,
} from './keyword-library-data.ts'
import { Delta, intentKey, Spark } from './keyword-library-table.tsx'

// One figure card: label, the value with its context, one line below. Missing
// figures show a dash and, in the first card, the purchase.
function Card({
  label,
  value,
  side,
  foot,
}: {
  label: string
  value: ReactNode
  side?: ReactNode
  foot?: ReactNode
}) {
  return (
    <section className="panel kd-card" aria-label={label}>
      <span className="kd-label">{label}</span>
      <div className="kd-value">
        <strong>{value}</strong>
        {side}
      </div>
      <div className="kd-foot">{foot}</div>
    </section>
  )
}

export function difficultyTone(value: number) {
  return value >= 50 ? 'hard' : value >= 25 ? 'mid' : 'easy'
}

export function MetricCards({ row, enrich }: { row: KeywordRow; enrich?: ReactNode }) {
  const { t, locale } = usePage()
  const n = (v: number) => v.toLocaleString(locale)
  const value = row.metrics?.value
  const volume = value?.volume ?? null
  const trend = value?.trend ?? []
  const change = monthChange(trend)
  const difficulty = value?.difficulty ?? null
  const organic = row.position?.organic ?? null
  const move = rankChange(row)
  const intent = value?.intent ?? null
  const tone = difficulty === null ? null : difficultyTone(difficulty)
  return (
    <div className="kd-cards">
      <Card
        label={t('kdMonthlyVolume')}
        value={volume === null ? '–' : n(volume)}
        side={
          trend.length > 1 ? (
            <Spark values={trend.slice(-12).map((p) => p.volume)} label={t('klDemand')} />
          ) : null
        }
        foot={
          volume === null && enrich ? (
            enrich
          ) : change !== null ? (
            <>
              <Delta value={change} />
              <span className="sub">{t('klMonthPrior')}</span>
            </>
          ) : null
        }
      />
      <Card
        label={t('kwDifficulty')}
        value={
          difficulty === null ? (
            '–'
          ) : (
            <>
              {difficulty}
              <small> / 100</small>
            </>
          )
        }
        side={tone && <span className={'kd-chip ' + tone}>{t(levelNames[tone])}</span>}
        foot={
          tone &&
          difficulty !== null && (
            <>
              <Meter value={difficulty} className={'kd-meter ' + tone} />
              <span className="sub">{t(levelNext[tone])}</span>
            </>
          )
        }
      />
      <Card
        label={t('kwPosition')}
        value={organic ?? '–'}
        side={
          typeof move === 'number' && move !== 0 ? (
            <span className={'kt-move ' + (move > 0 ? 'up' : 'down')}>
              {move > 0 ? '▲' : '▼'}
              {Math.abs(move)}
            </span>
          ) : move === 'new' ? (
            <span className="kt-move up">{t('klNew')}</span>
          ) : null
        }
        foot={
          row.position?.url ? (
            <UrlLink url={row.position.url} />
          ) : row.position ? (
            <span className="sub">{t('kwNoHit', { n: row.position.depth })}</span>
          ) : null
        }
      />
      <Card
        label={t('klCost')}
        value={currency(value?.cpc, locale)}
        side={
          intent && (
            <span className={'kt-intent look-' + intentTone[intent]}>{t(intentKey[intent])}</span>
          )
        }
        foot={
          value?.competition != null && (
            <>
              <Meter value={value.competition} className="kd-meter" />
              <span className="sub" title={t('kwCompetition') + ' ' + value.competition + ' / 100'}>
                {t('kwCompetition')}
              </span>
            </>
          )
        }
      />
    </div>
  )
}
const intentTone = {
  informational: 'blue',
  navigational: 'slate',
  commercial: 'purple',
  transactional: 'teal',
} as const
const levelNames = { easy: 'kdEasy', mid: 'kdMid', hard: 'kdHard' } as const
const levelNext = { easy: 'kdEasyNext', mid: 'kdMidNext', hard: 'kdHardNext' } as const

// Twelve months of demand as bars, the peak month marked.
export function DemandCard({ row }: { row: KeywordRow }) {
  const { t, locale } = usePage()
  const points = recentDemand(row.metrics?.value.trend ?? [])
  const known = points.filter((p): p is { date: string; value: number } => p.value !== null)
  const peak = known.reduce<(typeof known)[number] | undefined>(
    (best, p) => (!best || p.value > best.value ? p : best),
    undefined,
  )
  const month = (date: string, long = false) =>
    new Intl.DateTimeFormat(locale, {
      month: long ? 'long' : 'short',
      ...(long ? { year: 'numeric' } : {}),
      timeZone: 'UTC',
    }).format(new Date(date))
  const change = monthChange(row.metrics?.value.trend ?? [])
  return (
    <section className="panel kd-chart" aria-label={t('klDemand')}>
      <header className="kd-chart-head">
        <h2>{t('klDemand')}</h2>
        {peak && (
          <span className="kd-chart-end">
            {change !== null && <Delta value={change} />}
            <span className="sub">{t('kdPeak', { month: month(peak.date) })}</span>
          </span>
        )}
      </header>
      {known.length > 1 ? (
        <Bars
          label={t('klDemand')}
          items={points.map((p) => ({
            key: p.date,
            label: month(p.date),
            value: p.value ?? 0,
            shown: compactNumber(p.value ?? 0, locale),
            title:
              month(p.date, true) +
              ': ' +
              (p.value === null ? '–' : t('kdSearches', { count: p.value.toLocaleString(locale) })),
            tone: p === peak ? 'on' : undefined,
          }))}
        />
      ) : (
        <p className="kd-none">–</p>
      )}
    </section>
  )
}

// Clicks per month at each of the first ten positions, the current position and
// the next goal marked.
export function ClickCard({ row }: { row: KeywordRow }) {
  const { t, locale } = usePage()
  const volume = row.metrics?.value.volume ?? null
  const organic = row.position?.organic ?? null
  const goal = organic !== null && organic <= 3 ? 1 : 3
  const estimate = estimateClicks(volume, goal)
  return (
    <section className="panel kd-chart" aria-label={t('klSimulation')}>
      <header className="kd-chart-head">
        <h2>{t('klSimulation')}</h2>
        {estimate !== null && (
          <span className="kd-chart-end">
            <span className="sub">{t('kdGoal', { rank: goal })}</span>
            <strong>{t('kdAboutClicks', { count: estimate.toLocaleString(locale) })}</strong>
          </span>
        )}
      </header>
      {volume !== null ? (
        <Bars
          label={t('klSimulation')}
          items={clickRates.map((rate, i) => {
            const rank = i + 1
            const clicks = estimateClicks(volume, rank) ?? 0
            return {
              key: String(rank),
              label: String(rank),
              value: clicks,
              shown: compactNumber(clicks, locale),
              title:
                t('kdClicksTitle', {
                  rank,
                  count: clicks.toLocaleString(locale),
                  rate: rate.toLocaleString(locale),
                }) + (rank === organic ? ' · ' + t('kdCurrent') : ''),
              tone: rank === goal ? 'on' : rank === organic ? 'own' : undefined,
            }
          })}
        />
      ) : (
        <p className="kd-none">–</p>
      )}
    </section>
  )
}

function compactNumber(value: number, locale: string) {
  return new Intl.NumberFormat(locale, {
    notation: value >= 1000 ? 'compact' : 'standard',
    maximumFractionDigits: 1,
  }).format(value)
}
