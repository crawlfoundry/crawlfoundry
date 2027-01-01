import { useId, type ReactNode } from 'react'
import { Button } from '@crawlfoundry/ui'
import type { AnalysisPrices, CompetitorAnalysis } from '@crawlfoundry/contracts/competitors'
import { isLinkModule } from '@crawlfoundry/contracts/domain-profile'
import type { Market } from '@crawlfoundry/contracts/keywords'
import type { CompetitorTimeline } from '@crawlfoundry/contracts/rankings'
import { usePage } from './context.ts'
import { ProviderLinkAction } from './empty-state-owner.tsx'
import { blockNote, priceBlock, type FetchBlock } from './fetch-block.ts'
import type { Label } from './messages.ts'
import { euro } from './order-money.tsx'
import { rangeShort } from './period-range.ts'
import type { Rankings } from './rankings-data.ts'
import {
  type authorityOf,
  type formats,
  priceOf,
  shortHost,
  rangeOf,
  type SavedGap,
  type Figures,
  type KeywordGap,
  type Line,
  type LinkGap,
  type MarketRow,
  type Side,
} from './competitors-data.ts'
import { Mark } from './competitors-chart.tsx'
import type { Stored } from './competitors-buy.tsx'

export type Shared = {
  r: Rankings
  data: CompetitorAnalysis
  sides: Side[]
  market: Market
  figures: Map<string, Figures>
  // Market figures per domain from key figures, organic competitors or the history.
  markets: Map<string, MarketRow>
  // Saved link and keyword gaps of gapDomain, newest per rival.
  gaps: Map<string, SavedGap<LinkGap>>
  keywordGaps: Map<string, SavedGap<KeywordGap>>
  gapDomain: string | undefined
  gapProblem: ReactNode
  linkProblem: ReactNode
  // The own rankings measurement has at least one keyword. Without it market data stands alone.
  measured: boolean
  prices: AnalysisPrices | undefined
  buy: (lines: Line[]) => void
  busy: boolean
  stored: Stored
  due: (line: Line) => boolean
  // Still missing market data (competitors and history) and link data (figures and history).
  renewals: Line[]
  marketLines: Line[]
  linkLines: Line[]
  timeline: CompetitorTimeline | undefined
  fmt: ReturnType<typeof formats>
  // Monthly supplier estimates times this factor give the estimated sum of the period.
  months: number
  detail: (host: string) => void
}

export function useGapSummary(shared: Shared) {
  const { t } = usePage()
  return (gap: SavedGap<KeywordGap | LinkGap>) => {
    const rows = shared.fmt.int(gap.report.rows.length)
    if (!gap.partial) return rows
    if (gap.total == null) return t('caUnknownPart', { rows })
    return t(gap.report.type === 'gap' ? 'caGapPart' : 'caLinksPart', {
      rows,
      total: shared.fmt.int(gap.total),
    })
  }
}

export function usePriceText(shared: Shared, lines: Line[]) {
  const { locale } = usePage()
  const cents = priceOf(shared.prices, lines)
  return cents === undefined ? undefined : euro(cents, locale)
}

export function useSpan() {
  const { t, search } = usePage()
  return rangeShort(t, rangeOf(search.zeit))
}

// Latest timeline values of a host: visibility, top 10 and average position.
export function latestOf(timeline: CompetitorTimeline | undefined, side: Side) {
  const series = side.own ? timeline?.own : timeline?.items.find((i) => i.host === side.host)
  const points = (series?.points ?? []).filter((p) => p.sample > 0)
  return points.at(-1)
}

type Point = CompetitorTimeline['own']['points'][number]
export type Metric = 'visibility' | 'top10' | 'position'
const pick = (metric: Metric) => (p: Point) =>
  p.sample === 0
    ? null
    : metric === 'visibility'
      ? p.visibility
      : metric === 'top10'
        ? p.top10
        : p.averagePosition

// The measured days of the period and one value per day of a side.
export function dayList(timeline: CompetitorTimeline | undefined) {
  return [...new Set((timeline?.own.points ?? []).map((p) => p.day))].sort()
}
export function seriesOf(
  timeline: CompetitorTimeline | undefined,
  side: Side,
  days: string[],
  metric: Metric,
) {
  const series = side.own ? timeline?.own : timeline?.items.find((i) => i.host === side.host)
  const value = pick(metric)
  const byDay = new Map((series?.points ?? []).map((p) => [p.day, value(p)]))
  return days.map((d) => byDay.get(d) ?? null)
}
// First and last measured value of the period and their difference.
export function changeOf(values: (number | null)[]) {
  const known = values.filter((v): v is number => v !== null)
  const first = known.length > 1 ? known[0] : undefined
  const last = known.at(-1)
  return { last, change: first === undefined || last === undefined ? undefined : last - first }
}

// Top-ten keywords gained and lost in the period as two chips.
export function Moves({ entered, left, fmt }: { entered: number; left: number; fmt: Shared['fmt'] }) {
  const { t } = usePage()
  return (
    <span className="ca-moves" aria-label={`${t('caWon')} ${entered}, ${t('caLost')} ${left}`}>
      <span className="ca-delta up">
        <span aria-hidden="true">▲</span>
        {fmt.int(entered)}
      </span>
      <span className="ca-delta down">
        <span aria-hidden="true">▼</span>
        {fmt.int(left)}
      </span>
    </span>
  )
}

export function Authority({ value }: { value: ReturnType<typeof authorityOf> }) {
  const { t, locale } = usePage()
  if (!value) return <span className="ca-num">–</span>
  return (
    <span className={'ca-authority ' + value.tone} title={t('caScaleHint')}>
      <b>{value.value.toLocaleString(locale)}</b>
      <span>{t(authorityWords[value.tone])}</span>
    </span>
  )
}
const authorityWords = { good: 'caStrong', warn: 'caMiddle', bad: 'caWeak' } as const
export const authoritySteps = { good: 'caStepStrong', warn: 'caStepMiddle', bad: 'caStepWeak' } as const

export const pct = (v: number, locale: string) =>
  v.toLocaleString(locale, { maximumFractionDigits: 1 }) + ' %'

export function DomainName({ side, short = false }: { side: Side; short?: boolean }) {
  const { t } = usePage()
  return (
    <span className={'ca-domain' + (side.own ? ' own' : '')}>
      <Mark side={side} />
      <bdi className="ca-truncate" title={side.host}>
        {short ? shortHost(side.label ?? side.host) : (side.label ?? side.host)}
      </bdi>
      {side.own && <span className="ca-you">{t('caYou')}</span>}
    </span>
  )
}

// The domain name opens its detail with every stored market module.
export function DomainButton({ shared, side }: { shared: Shared; side: Side }) {
  const { t } = usePage()
  return (
    <Button
      variant="link"
      className="ca-domain-button"
      aria-label={t('caDetailOpen', { domain: side.host })}
      onClick={() => shared.detail(side.host)}
    >
      <DomainName side={side} />
    </Button>
  )
}

const analysisBlock = {
  ...blockNote,
  rights: 'caCannotBuy',
  provider: 'caNoSupplier',
} as const satisfies Record<FetchBlock, Label>

// Why the analysis offers no fetch of these lines, or that nothing was fetched yet
// while the prices are unknown.
export function noFetchText(
  prices: AnalysisPrices | undefined,
  domain: string,
  market: Market,
  lines: Line[],
): Label {
  const block =
    prices &&
    priceBlock(
      { canManage: prices.canManage, offered: false },
      domain,
      market,
      lines.some((line) => !isLinkModule(line.module)),
    )
  return block ? analysisBlock[block] : 'caNoMarket'
}

export function FetchNote({ label }: { label: Label }) {
  const { t } = usePage()
  return (
    <span className="sub ca-muted">
      {t(label)} {label === 'caNoSupplier' && <ProviderLinkAction variant="plain" />}
    </span>
  )
}

export function FetchButton({
  shared,
  lines,
  domain,
  label,
  small = false,
  first = false,
}: {
  shared: Shared
  lines: Line[]
  domain: string
  label?: string
  small?: boolean
  // The action of an empty view.
  first?: boolean
}) {
  const { t } = usePage()
  const price = usePriceText(shared, lines)
  if (!lines.some(shared.due)) return null
  if (!shared.prices?.canBuy || !price)
    return <FetchNote label={noFetchText(shared.prices, domain, shared.market, lines)} />
  const text = small
    ? price
    : `${lines.some(shared.stored) ? t('caRefresh') : (label ?? t('caFetch'))} · ${price}`
  const name = t('caFetchFor', { domain })
  return (
    <Button
      variant={first ? 'primary' : 'ghost'}
      icon="download"
      className={first ? undefined : small ? 'ca-fetch small' : 'ca-fetch'}
      disabled={shared.busy}
      aria-label={label ? text + ' · ' + name : name}
      onClick={() => shared.buy(lines)}
    >
      {text}
    </Button>
  )
}

// A card of the grid: title, one short note, the content and an optional foot.
export function Card({
  title,
  note,
  foot,
  tools,
  children,
  className = '',
}: {
  title: string
  note?: ReactNode
  foot?: ReactNode
  tools?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section className={'panel ca-card ' + className}>
      <header className="panel-title ca-card-head">
        <h2>{title}</h2>
        {tools}
        {note && <span className="ca-note">{note}</span>}
      </header>
      <div className="ca-card-body">{children}</div>
      {foot && <footer className="ca-card-foot">{foot}</footer>}
    </section>
  )
}

export const bandNames = ['1–3', '4–10', '11–20', '21–50', '51–100']
export function BandLegend() {
  return (
    <span className="ca-legend" aria-hidden="true">
      {bandNames.map((name, i) => (
        <span key={name}>
          <i className={'ca-rank r' + (i + 1)} />
          {name}
        </span>
      ))}
    </span>
  )
}

// Gained and lost top-ten keywords around a middle axis: gained to the right,
// lost hatched to the left, with the balance as a chip.
export function Diverge({ left, entered, max }: { left: number; entered: number; max: number }) {
  const id = useId()
  const half = 48
  const l = max ? (left / max) * half : 0
  const r = max ? (entered / max) * half : 0
  return (
    <svg className="ca-diverge" viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <pattern
          id={id}
          width="3"
          height="10"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)"
        >
          <rect width="3" height="10" className="ca-hatch-bg" />
          <line x1="0" y1="0" x2="0" y2="10" className="ca-hatch" />
        </pattern>
      </defs>
      {l > 0 && (
        <rect x={50 - l} y="1" width={l} height="8" fill={`url(#${id})`} className="ca-lost-bar" />
      )}
      {r > 0 && <rect x="50" y="1" width={r} height="8" className="ca-won-bar" />}
      <line x1="50" x2="50" y1="0" y2="10" className="ca-axis" />
    </svg>
  )
}
