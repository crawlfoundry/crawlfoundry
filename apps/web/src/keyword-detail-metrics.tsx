import type { ReactNode } from 'react'
import {
  Bars,
  Meter,
  SourcedValue,
  TimeChart,
  TipLines,
  UrlLink,
  type SeriesPoint,
} from '@crawlfoundry/ui'
import type { Detail, KeywordRow, Searched } from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { SearchedNote, useDoubtText } from './rank-doubt.tsx'
import { CutAddress } from './cut-address.tsx'
import {
  clickRates,
  currency,
  estimateClicks,
  monthChange,
  nationalAtPlace,
  rankChange,
  recentDemand,
} from './keyword-library-data.ts'
import { Delta, intentKey } from './keyword-library-table.tsx'
import { isSecond, supplierNameOf, type Reading } from './supplier-reading.ts'
import { useSourceTips, type SuppliedFigure } from './supplier-value.tsx'

// One figure card: label, the value with its context, one line below. Missing
// figures show a dash and, in the first card, the purchase.
function Card({
  label,
  value,
  side,
  foot,
  chart,
}: {
  label: string
  value: ReactNode
  side?: ReactNode
  foot?: ReactNode
  chart?: ReactNode
}) {
  return (
    <section className={'panel kp-card' + (chart ? ' charted' : '')} aria-label={label}>
      <span className="kp-label">{label}</span>
      <div className="kp-value">
        <strong>{value}</strong>
        {side}
      </div>
      <div className="kp-foot">{foot}</div>
      {chart && <div className="kp-card-chart">{chart}</div>}
    </section>
  )
}

// The course of one figure inside its card, with the value of the hovered or
// focused point. Only drawn from two readings on.
function CardChart({
  title,
  points,
  display,
  month = false,
  reverse = false,
  other,
}: {
  title: string
  points: SeriesPoint[]
  display: (value: number) => string
  month?: boolean
  reverse?: boolean
  // A dashed second line on the same scale.
  other?: SeriesPoint[] | undefined
}) {
  const { locale } = usePage()
  if (points.filter((p) => p.value !== null).length < 2) return null
  const format = (long: boolean) => (date: string) =>
    new Intl.DateTimeFormat(locale, {
      ...(month
        ? { month: long ? 'long' : 'short', ...(long ? { year: 'numeric' } : {}) }
        : { day: 'numeric', month: 'short', ...(long ? { year: 'numeric' } : {}) }),
      timeZone: 'UTC',
    }).format(new Date(date))
  return (
    <TimeChart
      title={title}
      series={{ label: title, points }}
      {...(other && { others: [{ label: title, points: other }] })}
      source={reverse ? 'rankings' : undefined}
      display={display}
      tick={format(false)}
      date={format(true)}
      reverse={reverse}
      floor={reverse ? 1 : 0}
      fractional={!reverse}
      area={!reverse}
      height={72}
      legend={false}
    />
  )
}
const day = (at: number) => new Date(at).toISOString().slice(0, 10)
// Readings of a figure over time, oldest first, one per day.
function course<T>(items: T[], at: (item: T) => number, value: (item: T) => number | null) {
  const byDay = new Map<string, number | null>()
  for (const item of [...items].sort((a, b) => at(a) - at(b))) byDay.set(day(at(item)), value(item))
  return [...byDay].map(([date, v]) => ({ date, value: v }))
}

// The figures of a keyword both suppliers measured: the row holds those on display.
export type SuppliedValues = { other: Reading | undefined; both: boolean; filled: boolean }
// The demand the other supplier knows, for exactly the months of the first line.
const sameMonths = (points: SeriesPoint[], other: Reading | undefined) => {
  const known = new Map(other?.value.trend.map(({ month, volume }) => [month, volume]))
  return known.size ? points.map(({ date }) => ({ date, value: known.get(date) ?? null })) : undefined
}

export function difficultyTone(value: number) {
  return value >= 50 ? 'hard' : value >= 25 ? 'mid' : 'easy'
}

function PositionFoot({ row, searched }: { row: KeywordRow; searched: Searched | undefined }) {
  const { t } = usePage()
  const doubtText = useDoubtText()
  const { doubt, position } = row
  if (!position) return null
  if (doubt)
    return (
      <>
        <span className="sub">
          {doubtText({ doubt, position: position.organic ?? null, measuredAt: position.observedAt })}
        </span>
        <SearchedNote searched={doubt.searched} />
      </>
    )
  return (
    <>
      {position.url ? (
        <UrlLink url={position.url} />
      ) : position.organic !== null ? (
        <CutAddress />
      ) : (
        <span className="sub">{t('kwNoHit', { n: position.depth })}</span>
      )}
      <SearchedNote searched={searched} />
    </>
  )
}

// Bought figures of a keyword with a place are named for what they are.
function useScope(row: KeywordRow) {
  const { t } = usePage()
  const national = nationalAtPlace(row, row.metrics?.source)
  return (label: string) => (national ? t('klNationalOf', { label }) : label)
}

// A figure with its source, and what the other supplier says for the line below it.
function useSupplied(row: KeywordRow, values: SuppliedValues | undefined) {
  const { tipOf, beside } = useSourceTips()
  const used = row.metrics
  const sourced = (field: SuppliedFigure, shown: ReactNode) =>
    used?.value[field] == null ? (
      shown
    ) : (
      <SourcedValue tip={tipOf(field, [used])} mark={!!values?.filled || field === 'cpc'}>
        {shown}
      </SourcedValue>
    )
  // What the other supplier says takes the line below the figure.
  function second(field: SuppliedFigure) {
    const next = used && values && beside(field, used, values.other)
    return (
      next && (
        <SourcedValue mark tip={next.tip} className="kp-range">
          {next.text}
        </SourcedValue>
      )
    )
  }
  return { sourced, second }
}

export function MetricCards({
  row,
  data,
  enrich,
  values,
}: {
  row: KeywordRow
  data?: Detail | undefined
  enrich?: ReactNode
  values?: SuppliedValues | undefined
}) {
  const { t, locale } = usePage()
  const readings = data?.metricsHistory ?? []
  const difficulties = course(
    readings,
    (r) => r.observedAt,
    (r) => r.value.difficulty ?? null,
  )
  const n = (v: number) => v.toLocaleString(locale)
  const value = row.metrics?.value
  const scoped = useScope(row)
  const volume = value?.volume ?? null
  const trend = value?.trend ?? []
  const change = monthChange(trend)
  const difficulty = value?.difficulty ?? null
  const tone = difficulty === null ? null : difficultyTone(difficulty)
  const { sourced, second } = useSupplied(row, values)
  const range = second('volume')
  const demand = recentDemand(trend)
  return (
    <div className="kp-cards">
      <Card
        label={scoped(t('kpMonthlyVolume'))}
        value={volume === null ? '–' : sourced('volume', n(volume))}
        side={range && change !== null && <Delta value={change} />}
        chart={
          <CardChart
            title={t('klDemand')}
            points={demand}
            other={values?.both ? sameMonths(demand, values.other) : undefined}
            display={(v) => t('kpSearches', { count: Math.round(v).toLocaleString(locale) })}
            month
          />
        }
        foot={
          volume === null && enrich ? (
            enrich
          ) : range ? (
            range
          ) : change !== null ? (
            <>
              <Delta value={change} />
              <span className="sub">{t('klMonthPrior')}</span>
            </>
          ) : null
        }
      />
      <Card
        label={scoped(t('kwDifficulty'))}
        value={
          difficulty === null ? (
            '–'
          ) : (
            <>
              {sourced('difficulty', difficulty)}
              <small> / 100</small>
            </>
          )
        }
        side={tone && <span className={'kp-chip ' + tone}>{t(levelNames[tone])}</span>}
        chart={
          <CardChart
            title={t('kwDifficulty')}
            points={difficulties}
            display={(v) => Math.round(v) + ' / 100'}
          />
        }
        foot={
          second('difficulty') ??
          (tone && difficulty !== null && (
            <>
              <Meter value={difficulty} className={'kp-meter ' + tone} />
              <span className="sub">{t(levelNext[tone])}</span>
            </>
          ))
        }
      />
      <PositionCard row={row} data={data} />
      <PriceCard row={row} readings={readings} values={values} />
    </div>
  )
}

function PositionCard({ row, data }: { row: KeywordRow; data: Detail | undefined }) {
  const { t } = usePage()
  const positions = course(
    data?.history ?? [],
    (p) => p.observedAt,
    (p) => p.organic,
  )
  const organic = row.position?.organic ?? null
  const move = rankChange(row)
  return (
    <Card
      label={t('kwPosition')}
      value={organic ?? '–'}
      chart={
        <CardChart
          title={t('kwPosition')}
          points={positions}
          display={(v) => t('kpPositionAt', { rank: Math.round(v) })}
          reverse
        />
      }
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
      foot={<PositionFoot row={row} searched={data?.results?.value.searched} />}
    />
  )
}

function PriceCard({
  row,
  readings,
  values,
}: {
  row: KeywordRow
  readings: Reading[]
  values: SuppliedValues | undefined
}) {
  const { t, locale, site } = usePage()
  const scoped = useScope(row)
  const { sourced, second } = useSupplied(row, values)
  const value = row.metrics?.value
  const cpc = value?.cpc
  const intent = value?.intent ?? null
  const prices = course(
    readings,
    (r) => r.observedAt,
    (r) => (r.value.cpc ? r.value.cpc.minor / 100 : null),
  )
  return (
    <Card
      label={scoped(t('klCost'))}
      value={cpc ? sourced('cpc', currency(cpc, locale, site.eurPerUsd)) : currency(value?.cpc, locale)}
      chart={
        cpc && (
          <CardChart
            title={t('klCost')}
            points={prices}
            display={(v) => currency({ ...cpc, minor: Math.round(v * 100) }, locale, site.eurPerUsd)}
          />
        )
      }
      side={
        intent && <span className={'kt-intent look-' + intentTone[intent]}>{t(intentKey[intent])}</span>
      }
      foot={
        second('cpc') ??
        (value?.competition != null && (
          <>
            <Meter value={value.competition} className="kp-meter" />
            {sourced('competition', <span className="sub">{t('kwCompetition')}</span>)}
          </>
        ))
      }
    />
  )
}
const intentTone = {
  informational: 'blue',
  navigational: 'slate',
  commercial: 'purple',
  transactional: 'teal',
} as const
const levelNames = { easy: 'kpEasy', mid: 'kpMid', hard: 'kpHard' } as const
const levelNext = { easy: 'kpEasyNext', mid: 'kpMidNext', hard: 'kpHardNext' } as const

// Twelve months of demand as bars, the peak month marked.
export function DemandCard({ row, values }: { row: KeywordRow; values?: SuppliedValues | undefined }) {
  const { t, locale } = usePage()
  const scoped = useScope(row)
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
  const { line } = useSourceTips()
  const used = row.metrics
  const other = values?.both ? values.other : undefined
  const second = other && sameMonths(points, other)
  function lines(p: (typeof points)[number], i: number): ReactNode {
    if (!used) return undefined
    const read = (reading: Reading, value: number | null | undefined, look?: string) =>
      value == null ? [] : [line(reading, value.toLocaleString(locale), look)]
    const rows = [
      ...read(used, p.value, other && 'first'),
      ...(other ? read(other, second?.[i]?.value, 'second') : []),
    ]
    return (
      <span className="src-tip">
        <TipLines
          title={t('dvsDemand', { month: month(p.date, true) })}
          rows={isSecond(used) ? rows.reverse() : rows}
        />
      </span>
    )
  }
  return (
    <section className="panel kp-chart" aria-label={t('klDemand')}>
      <header className="kp-chart-head">
        <h2>{scoped(t('klDemand'))}</h2>
        {peak && (
          <span className="kp-chart-end">
            {change !== null && <Delta value={change} />}
            <span className="sub">{t('kpPeak', { month: month(peak.date) })}</span>
          </span>
        )}
      </header>
      {known.length > 1 ? (
        <Bars
          label={t('klDemand')}
          legend={used && second && other ? [supplierNameOf(used), supplierNameOf(other)] : undefined}
          items={points.map((p, i) => ({
            key: p.date,
            second: second && (second[i]?.value ?? 0),
            tip: lines(p, i),
            label: month(p.date),
            value: p.value ?? 0,
            shown: compactNumber(p.value ?? 0, locale),
            title:
              month(p.date, true) +
              ' · ' +
              (p.value === null ? '–' : t('kpSearches', { count: p.value.toLocaleString(locale) })),
            tone: p === peak ? 'on' : undefined,
          }))}
        />
      ) : (
        <p className="kp-none">–</p>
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
    <section className="panel kp-chart" aria-label={t('klSimulation')}>
      <header className="kp-chart-head">
        <h2>{t('klSimulation')}</h2>
        {estimate !== null && (
          <span className="kp-chart-end">
            <span className="sub">{t('kpGoal', { rank: goal })}</span>
            <strong>{t('kpAboutClicks', { count: estimate.toLocaleString(locale) })}</strong>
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
                t('kpClicksTitle', {
                  rank,
                  count: clicks.toLocaleString(locale),
                  rate: rate.toLocaleString(locale),
                }) + (rank === organic ? ' · ' + t('kpCurrent') : ''),
              tone: rank === goal ? 'on' : rank === organic ? 'own' : undefined,
            }
          })}
        />
      ) : (
        <p className="kp-none">–</p>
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
