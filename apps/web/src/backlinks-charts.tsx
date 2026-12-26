import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button, Placed, Share, SourcedValue, spokenTip, TimeChart } from '@crawlfoundry/ui'
import type { BacklinkPoint, BacklinkView } from '@crawlfoundry/contracts/backlinks'
import { supplierNames } from '@crawlfoundry/contracts/data-suppliers'
import { LinksSlot, useLinkCourse, useLinkTiles, type SecondLinks } from './backlinks-second.tsx'
import { CardTitle } from './supplied-title.tsx'
import { useCardTitle } from './target-field.tsx'
import { usePage } from './context.ts'
import {
  authorityTone,
  longDay,
  monthName,
  number,
  percent,
  scoreTone,
  shortDay,
  toneWord,
  type Tone,
} from './backlinks-state.ts'

export function useWidth<T extends HTMLElement>(fallback = 600) {
  const ref = useRef<T>(null)
  const [width, setWidth] = useState(fallback)
  const [height, setHeight] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => {
      setWidth(Math.max(1, el.clientWidth))
      setHeight(el.clientHeight)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  return { ref, width, height }
}

// A small sign that never rests on colour alone: a triangle for gained, a cross
// for lost, a square for spam and a dot for the rest.
export function Mark({ kind }: { kind: 'new' | 'lost' | 'spam' | 'active' | 'up' | 'down' }) {
  return <span className={'bl2-mark ' + kind} aria-hidden="true" />
}

// The source marks of a referring domain: L for the link database, S for the
// Search Console export, B for the visitor sources. Missing sources stay outlined.
export const originLetters = { links: 'L', search: 'S', visits: 'B' } as const
export function OriginMarks({
  origins,
  only,
}: {
  origins: readonly ('links' | 'search' | 'visits')[]
  only?: boolean
}) {
  const { t } = usePage()
  const all = ['links', 'search', 'visits'] as const
  const names = { links: 'b3SrcLinks', search: 'b3SrcSearch', visits: 'b3SrcVisits' } as const
  const shown = only ? all.filter((o) => origins.includes(o)) : all
  return (
    <span
      className="bl3-origins"
      role="img"
      aria-label={origins.map((o) => t(names[o])).join(', ') || t('b3NoSource')}
    >
      {shown.map((o) => (
        <span
          key={o}
          className={'bl3-origin ' + o + (origins.includes(o) ? ' on' : '')}
          aria-hidden="true"
        >
          {originLetters[o]}
        </span>
      ))}
    </span>
  )
}

// A tooltip over a chart with marked gained and lost lines. The left edge is
// kept inside the frame.
type TipLine = { text: string; mark?: 'new' | 'lost' }
function Tip({
  x,
  y,
  frame,
  height,
  width = 210,
  title,
  lines,
  className,
}: {
  x: number
  y: number
  frame: number
  height: number
  width?: number
  title: string
  lines: TipLine[]
  className: string
}) {
  const left = Math.max(0, Math.min(frame - width, x - width / 2))
  return (
    <Placed
      x={frame ? left / frame : 0}
      y={height ? y / height : 0}
      className={'monitor-tooltip bl2-tip ' + className}
      role="tooltip"
    >
      <strong>{title}</strong>
      {lines.map((line, i) => (
        <span key={i}>
          {line.mark && <Mark kind={line.mark} />} {line.text}
        </span>
      ))}
    </Placed>
  )
}

export function Delta({ value, unit = '' }: { value: number | null; unit?: string }) {
  const { locale } = usePage()
  if (value === null || value === 0)
    return value === 0 ? <span className="bl2-delta flat">± 0{unit}</span> : null
  return (
    <span className={'bl2-delta ' + (value > 0 ? 'up' : 'down')}>
      <Mark kind={value > 0 ? 'up' : 'down'} />
      {Math.abs(value).toLocaleString(locale)}
      {unit}
    </span>
  )
}

export function Meter({ value, tone }: { value: number; tone: Tone }) {
  return (
    <span className={'bl2-meter ' + tone} aria-hidden="true">
      <Share value={Math.max(2, value)} />
    </span>
  )
}

export function Card({
  title,
  note,
  className = '',
  foot,
  children,
}: {
  title: string
  note?: ReactNode
  className?: string
  foot?: ReactNode
  children: ReactNode
}) {
  return (
    <section className={'panel bl2-card ' + className}>
      <header className="panel-title">
        <h2>
          <CardTitle title={useCardTitle(title)} />
        </h2>
        {note && <span className="sub bl2-note">{note}</span>}
      </header>
      <div className="bl2-body">{children}</div>
      {foot && <footer className="bl2-foot">{foot}</footer>}
    </section>
  )
}

// ---------------------------------------------------------------- course

// The lowest value of a line chart's scale: the data's range with a quarter of
// margin below, rounded down to a step that reads well. Counts never go below 0.
export function scaleFloor(values: (number | null)[]) {
  const known = values.filter((v): v is number => v !== null)
  if (!known.length) return 0
  const low = Math.min(...known)
  const high = Math.max(...known)
  const margin = Math.max((high - low) * 0.25, high * 0.04, 1)
  const raw = low - margin
  if (raw <= 0) return 0
  const step = 10 ** Math.floor(Math.log10(Math.max(1, high - raw)))
  return Math.max(0, Math.floor(raw / step) * step)
}

export type Metric = 'domains' | 'links' | 'authority' | 'changes'
const pick = (metric: Metric, p: BacklinkPoint) =>
  metric === 'domains'
    ? p.domains
    : metric === 'links'
      ? p.links
      : metric === 'authority'
        ? p.authority
        : p.newDomains

// Gained and lost per day or month. The chart above carries their tooltip.
export const barCounts = (points: BacklinkPoint[]) => {
  const domains = points.some((p) => p.newDomains !== null)
  return {
    domains,
    gained: (p: BacklinkPoint) => (domains ? p.newDomains : p.newLinks),
    lost: (p: BacklinkPoint) => (domains ? p.lostDomains : p.lostLinks),
  }
}
function Bars({
  points,
  hover,
  setHover,
}: {
  points: BacklinkPoint[]
  hover: number | undefined
  setHover: (index: number | undefined) => void
}) {
  const { t, locale } = usePage()
  const { ref, width } = useWidth<HTMLDivElement>()
  const height = 64
  const middle = height / 2
  const { domains, gained, lost } = barCounts(points)
  const peak = Math.max(1, ...points.map((p) => Math.max(gained(p) ?? 0, lost(p) ?? 0)))
  const length = points.length
  const x = (i: number) => (length === 1 ? width / 2 : (i * width) / (length - 1))
  const bar = Math.max(2, Math.min(14, (width / Math.max(1, length)) * 0.6))
  return (
    <div className="daily-plot monitor-chart bl2-bars" data-viz="backlinks">
      <div className="daily-scale bl2-bar-scale" aria-hidden="true">
        <span>
          <Mark kind="new" /> {number(peak, locale)}
        </span>
        <span>0</span>
        <span>
          <Mark kind="lost" /> {number(peak, locale)}
        </span>
      </div>
      <div
        className="daily-frame"
        ref={ref}
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect()
          const point = ((e.clientX - box.left) * (length - 1)) / Math.max(1, box.width)
          setHover(Math.max(0, Math.min(length - 1, Math.round(point))))
        }}
        onPointerLeave={() => setHover(undefined)}
      >
        <svg
          role="img"
          aria-label={t(domains ? 'b2BarsDomains' : 'b2BarsLinks')}
          width="100%"
          height={height}
          viewBox={`0 0 ${width} ${height}`}
        >
          <line x1={0} x2={width} y1={middle} y2={middle} stroke="var(--viz-grid)" />
          {points.map((p, i) => {
            const up = gained(p) ?? 0
            const down = lost(p) ?? 0
            const h = (v: number) => (v / peak) * (middle - 3)
            return (
              <g key={p.date} opacity={hover === undefined || hover === i ? 1 : 0.55}>
                {up > 0 && (
                  <rect
                    x={x(i) - bar / 2}
                    y={middle - h(up) - 1}
                    width={bar}
                    height={h(up)}
                    rx={1.5}
                    fill="var(--viz-up)"
                  />
                )}
                {down > 0 && (
                  <rect
                    x={x(i) - bar / 2}
                    y={middle + 1}
                    width={bar}
                    height={h(down)}
                    rx={1.5}
                    fill="var(--viz-down)"
                  />
                )}
              </g>
            )
          })}
        </svg>
      </div>
    </div>
  )
}

// `fill` offers the parts the trend lacks, such as days with gained and lost.
export function CourseCard({
  view,
  fill,
  second,
}: {
  view: BacklinkView
  fill?: ReactNode
  second?: SecondLinks | undefined
}) {
  const { t, locale } = usePage()
  const [metric, setMetric] = useState<Metric>('domains')
  const [hover, setHover] = useState<number>()
  // Daily course of the period or the twelve months of the link history. Without
  // daily data the course already is the monthly one.
  const [scale, setScale] = useState<'day' | 'month'>('day')
  const line = useLinkCourse(view, second, scale)
  const { course, alone, foreign, others } = line
  const tiles = useLinkTiles(view, second)
  function courseCells() {
    const { totals, before, changes, score } = view
    const counted = (value: number | null | undefined) => (value == null ? '–' : number(value, locale))
    const delta = (now: number | null | undefined, then: number | null | undefined) =>
      now === null || now === undefined || then === null || then === undefined ? null : now - then
    // A change names what it compares with: the state before the period.
    const sinceDay =
      before &&
      (course?.unit === 'month' || before.date.endsWith('-01')
        ? monthName(before.date, locale)
        : shortDay(before.date, locale))
    const since = (chip: ReactNode, value: number | null) =>
      value === null || !sinceDay ? (
        chip
      ) : (
        <>
          {chip} <span className="sub">{t('b2Since', { date: sinceDay })}</span>
        </>
      )
    function changeFoot(key: 'domains' | 'links') {
      const value = delta(totals?.[key], before?.[key])
      return since(<Delta value={value} />, value)
    }
    const cells: { id: Metric; label: string; value: ReactNode; foot: ReactNode; ready: boolean }[] = [
      {
        id: 'domains',
        label: t('b2Domains'),
        value: totals?.domains == null ? '–' : number(totals.domains, locale),
        foot: changeFoot('domains'),
        ready: !!course?.points.some((p) => p.domains !== null),
      },
      {
        id: 'links',
        label: t('b2Backlinks'),
        value: totals ? number(totals.links, locale) : '–',
        foot: changeFoot('links'),
        ready: !!course?.points.some((p) => p.links !== null),
      },
      {
        id: 'authority',
        label: t('b2Strength'),
        value: score ? <span className={'bl2-num ' + scoreTone(score.total)}>{score.total}</span> : '–',
        foot: score && <span className="sub">{t('b2OfHundred')}</span>,
        ready: !!course?.points.some((p) => p.authority !== null),
      },
      {
        id: 'changes',
        label: t('b2NewLost'),
        value:
          foreign || changes ? (
            <span className="bl2-pair-values">
              <span className="bl2-up">
                <Mark kind="new" />
                {foreign ? line.gained : counted(changes?.current.newDomains)}
              </span>
              <span className="bl2-down">
                <Mark kind="lost" />
                {foreign ? line.lost : counted(changes?.current.lostDomains)}
              </span>
            </span>
          ) : (
            '–'
          ),
        foot: (
          <span className="sub">
            {changes?.since && !foreign
              ? t('b2Since', { date: shortDay(changes.since, locale) })
              : t(foreign ? 'dsoLinksIn' : 'b2DomainsIn', { days: spanDays(view) })}
          </span>
        ),
        ready: alone || !!course?.points.some((p) => p.newDomains !== null),
      },
    ]
    return cells
  }
  const cells = courseCells()

  const active = cells.find((c) => c.id === metric && c.ready) ?? cells.find((c) => c.ready)
  const shown = active?.id ?? 'domains'
  const titles = {
    domains: 'b2Domains',
    links: 'b2Backlinks',
    authority: 'b2Authority',
    changes: 'b2NewDomains',
  } as const
  // The second supplier counts gained links, not domains.
  const at = (p: BacklinkPoint) => (alone ? p.newLinks : pick(shown, p))
  const tick = (day: string) =>
    course?.unit === 'month' ? monthName(day, locale) : shortDay(day, locale)
  const floor =
    shown === 'changes'
      ? 0
      : scaleFloor([
          ...(course?.points ?? []).map(at),
          ...(course?.previous ?? []).map((p) => pick(shown, p)),
        ])
  const series = (points: BacklinkPoint[], label: string) => ({
    label,
    points: points.map((p) => ({ date: p.date, value: at(p) })),
  })
  const scaled = !foreign && !!view.months && view.course?.unit === 'day'
  const bars = !!course?.points.some((p) => p.newLinks !== null)
  const counts = barCounts(course?.points ?? [])
  const barRows = (p: BacklinkPoint | undefined) => {
    if (!p) return null
    const value = (v: number | null) => (v === null ? '–' : number(v, locale))
    const other = others.get(course?.unit === 'month' ? p.date.slice(0, 7) : p.date)
    return (
      <>
        <span className="bl2-tip-row">
          <Mark kind="new" /> {t('b2New')} · {value(counts.gained(p))}
        </span>
        <span className="bl2-tip-row">
          <Mark kind="lost" /> {t('b2Lost')} · {value(counts.lost(p))}
        </span>
        {other && (
          <span className="bl2-tip-row">
            {supplierNames.seranking}: {t('dsoLinks')} · {value(other.gained)} / {value(other.lost)}
          </span>
        )}
      </>
    )
  }
  return (
    <section className="panel bl2-card bl2-course">
      <div className="bl2-cells" role="group" aria-label={t('b2Course')}>
        {cells.map((cell) => {
          const tile = cell.id === 'changes' ? undefined : tiles[cell.id]
          const tip = tile?.tip ?? (cell.id === 'changes' ? line.tip : undefined)
          const button = (
            <Button
              key={cell.id}
              variant="ghost"
              className="bl2-cell"
              aria-pressed={cell.id === shown}
              disabled={!cell.ready}
              aria-description={tip && spokenTip(tip)}
              onClick={() => setMetric(cell.id)}
            >
              <span className="bl2-cell-label">
                {tile && cell.id === 'authority' ? t('b2Authority') : cell.label}
              </span>
              <span className="bl2-cell-value">{tile ? tile.value : cell.value}</span>
              <span className="bl2-cell-foot">
                {tile?.foreign && cell.id !== 'authority' ? null : cell.foot}
              </span>
              {second?.both && (
                <span className="bl2-cell-second">
                  {tile?.text && <span className="src-v marked">{tile.text}</span>}
                </span>
              )}
            </Button>
          )
          return tip ? (
            <SourcedValue key={cell.id} tile={cell.ready ? 'button' : 'still'} tip={tip}>
              {button}
            </SourcedValue>
          ) : (
            button
          )
        })}
      </div>
      <div className={'bl2-fill-slot' + (second ? ' two' : '')}>
        {!foreign && fill}
        <LinksSlot second={second} />
      </div>
      {/* The scale stays in place, hidden while only months exist. */}
      <div
        className={'bl2-scale' + (scaled ? '' : ' off')}
        role="group"
        aria-label={t('b2CourseScale')}
        aria-hidden={!scaled}
      >
        {(['day', 'month'] as const).map((unit) => (
          <Button
            key={unit}
            variant="link"
            aria-pressed={scale === unit}
            onClick={() => {
              setHover(undefined)
              setScale(unit)
            }}
          >
            {t(unit === 'day' ? 'b2CourseDays' : 'b2CourseMonths')}
          </Button>
        ))}
      </div>
      {course && course.points.length > 0 ? (
        <div className="bl2-chart">
          <TimeChart
            title={line.title ?? t(titles[shown])}
            series={series(course.points, line.label(t('b2CurrentPeriod')))}
            previous={
              course.previous.length === course.points.length
                ? series(course.previous, line.label(t('b2PreviousPeriod')))
                : undefined
            }
            display={(v) => Math.round(v).toLocaleString(locale)}
            tick={tick}
            date={(day) => (course.unit === 'month' ? monthName(day, locale) : longDay(day, locale))}
            source="backlinks"
            floor={floor}
            height={236}
            hover={{ index: hover, change: setHover }}
            rows={bars || others.size ? (i) => barRows(course.points[i]) : undefined}
          />
          {/* Gained and lost keep their row while they are missing. */}
          <div className={'bl2-bars-slot' + (bars ? '' : ' off')} aria-hidden={!bars}>
            <Bars points={course.points} hover={hover} setHover={setHover} />
          </div>
        </div>
      ) : (
        <div className="bl2-chart bl2-chart-empty">
          {(foreign || !fill) && <p className="bl2-empty sub">{t('b2NoCourse')}</p>}
        </div>
      )}
    </section>
  )
}

const spanDays = (view: BacklinkView) =>
  Math.round((Date.parse(view.period.to) - Date.parse(view.period.from)) / 86400000) + 1

// ---------------------------------------------------------------- score

const actionLabels = {
  earnFirstLinks: ['b2ActFirst', 'b2ActFirstHint'],
  fixBrokenTargets: ['b2ActBroken', 'b2ActBrokenHint'],
  reviewSpam: ['b2ActSpam', 'b2ActSpamHint'],
  stopLosses: ['b2ActLosses', 'b2ActLossesHint'],
  diversifyAnchors: ['b2ActAnchors', 'b2ActAnchorsHint'],
  buildAuthority: ['b2ActAuthority', 'b2ActAuthorityHint'],
  keepMomentum: ['b2ActKeep', 'b2ActKeepHint'],
} as const

export function ScoreCard({
  score,
  act,
}: {
  // Null keeps the card and its height while the parts arrive.
  score: BacklinkView['score']
  act: (action: keyof typeof actionLabels) => void
}) {
  const { t } = usePage()
  const tone = score ? scoreTone(score.total) : 'warn'
  const radius = 52
  const length = Math.PI * radius
  const parts = [
    ['strength', 'b2PartStrength', 40, 'b2PartStrengthHint'],
    ['quality', 'b2PartQuality', 25, 'b2PartQualityHint'],
    ['diversity', 'b2PartDiversity', 15, 'b2PartDiversityHint'],
    ['momentum', 'b2PartMomentum', 20, 'b2PartMomentumHint'],
  ] as const
  const [title, hint] = score ? actionLabels[score.action] : (['b2Strength', 'b2NotMeasured'] as const)
  return (
    <Card title={t('b2Strength')} className="bl2-score">
      <div className="bl2-gauge">
        <svg
          viewBox="0 0 132 76"
          role="img"
          aria-label={score ? t('b2ScoreOf', { value: score.total }) : t('b2NotMeasured')}
        >
          <path
            d="M 14 70 A 52 52 0 0 1 118 70"
            fill="none"
            stroke="var(--viz-neutral-soft)"
            strokeWidth={11}
            strokeLinecap="round"
          />
          <path
            d="M 14 70 A 52 52 0 0 1 118 70"
            fill="none"
            className={'bl2-arc ' + tone}
            strokeWidth={11}
            strokeLinecap="round"
            strokeDasharray={`${(length * (score?.total ?? 0)) / 100} ${length}`}
          />
        </svg>
        <b className={'bl2-gauge-value' + (score ? ' ' + tone : '')}>{score?.total ?? '–'}</b>
        <div className="bl2-gauge-side">
          <span className="sub">{t('b2OfHundred')}</span>
          <Delta value={score?.change ?? null} />
        </div>
      </div>
      <dl className="bl2-parts">
        {parts.map(([id, label, weight, hint]) => {
          const value = score?.parts[id] ?? null
          return (
            <div key={id}>
              <dt>
                {t(label)}
                <span className="sub">{t(hint)}</span>
              </dt>
              <dd className="sub">{weight} %</dd>
              <dd>
                {value === null ? (
                  <span className="sub">–</span>
                ) : (
                  <Meter value={value} tone={scoreTone(value)} />
                )}
              </dd>
              <dd className={'bl2-num' + (value === null ? '' : ' ' + scoreTone(value))}>
                {value ?? <span className="sub">{t('b2NotMeasured')}</span>}
              </dd>
            </div>
          )
        })}
      </dl>
      <div className="bl2-next">
        <span>
          <strong>{t(title)}</strong>
          <span className="sub">{t(hint)}</span>
        </span>
        <Button variant="link" disabled={!score} onClick={() => score && act(score.action)}>
          {t('b2Open')}
        </Button>
      </div>
    </Card>
  )
}

// ---------------------------------------------------------------- link map

// The map's geometry. Domains first seen before the time field form a swarm in
// their own band: each steps sideways from the centre until it touches no other.
function mapLayout(view: BacklinkView, height: number, left: number, bottom: number, plot: number) {
  const end = Date.parse(view.period.to) + 86400000
  const span = Math.max(365, 2 * spanDays(view)) * 86400000
  const start = end - span
  const band = Math.min(170, Math.max(90, plot * 0.2))
  const gap = 14
  const field = Math.max(10, plot - band - gap)
  const fieldX = (time: number) => left + band + gap + ((time - start) / span) * field
  const y = (authority: number) => 8 + ((100 - authority) / 100) * (height - bottom - 16)
  const radius = (links: number) => Math.min(9, 2.6 + Math.sqrt(links) * 0.9)
  const placed: { cx: number; cy: number; r: number }[] = []
  const center = left + band / 2
  const dots: Dot[] = view.map
    .filter((d) => d.authority !== null)
    .toSorted((a, b) => b.links - a.links)
    .map((d) => {
      const r = radius(d.links)
      const cy = y(d.authority ?? 0)
      const time = d.first ? Date.parse(d.first) : NaN
      if (Number.isFinite(time) && time >= start) return { ...d, cx: fieldX(time), cy }
      let cx = center
      for (let i = 1; i < 200; i++) {
        const offset = Math.ceil(i / 2) * 2 * (i % 2 ? 1 : -1)
        if (Math.abs(offset) > band / 2 - r) break
        const at = center + (i === 1 ? 0 : offset)
        if (placed.every((o) => Math.hypot(o.cx - at, o.cy - cy) >= o.r + r + 0.5)) {
          cx = at
          break
        }
      }
      placed.push({ cx, cy, r })
      return { ...d, cx, cy }
    })
  return { band, gap, start, span, fieldX, y, radius, dots }
}

type Dot = BacklinkView['map'][number] & { cx: number; cy: number }
export function LinkMap({ view, open }: { view: BacklinkView; open: (domain: string) => void }) {
  const { t, locale } = usePage()
  const { ref, width, height: frame } = useWidth<HTMLDivElement>(700)
  const [hover, setHover] = useState<Dot>()
  const height = Math.max(320, frame)
  const left = 34
  const bottom = 22
  const plot = Math.max(10, width - left - 10)
  const { band, gap, start, span, fieldX, y, radius, dots } = useMemo(
    () => mapLayout(view, height, left, bottom, plot),
    [view, height, plot],
  )
  const periodX = fieldX(Date.parse(view.period.from))
  // As many months as fit beside each other and beside "today".
  const months = Math.min(4, Math.max(1, Math.floor((plot - band - gap) / 56) - 1))
  const ticks = Array.from({ length: months }, (_, i) => start + ((i + 1) * span) / (months + 1))
  const tickLabel = (time: number) =>
    new Date(time).toLocaleDateString(locale, { month: 'short', year: '2-digit', timeZone: 'UTC' })
  const counts = {
    active: view.map.filter((d) => d.state === 'active' && !d.spam).length,
    new: view.map.filter((d) => d.state === 'new').length,
    lost: view.map.filter((d) => d.state === 'lost').length,
    spam: view.map.filter((d) => d.spam).length,
  }
  function nearest(px: number, py: number) {
    let best: Dot | undefined
    let distance = 16
    for (const d of dots) {
      const dx = d.cx - px
      const dy = d.cy - py
      const r = Math.hypot(dx, dy)
      if (r < distance) {
        distance = r
        best = d
      }
    }
    return best
  }
  const shape = (d: Dot, cx: number, cy: number) => {
    const r = radius(d.links)
    if (d.state === 'lost')
      return (
        <path
          d={`M${cx - r} ${cy - r}L${cx + r} ${cy + r}M${cx + r} ${cy - r}L${cx - r} ${cy + r}`}
          stroke="var(--viz-down)"
          strokeWidth={2}
          strokeLinecap="round"
        />
      )
    if (d.spam)
      return <rect x={cx - r} y={cy - r} width={2 * r} height={2 * r} rx={1.5} fill="var(--viz-bad)" />
    if (d.state === 'new')
      return (
        <path
          d={`M${cx} ${cy - r * 1.2}L${cx + r * 1.1} ${cy + r * 0.8}L${cx - r * 1.1} ${cy + r * 0.8}Z`}
          fill="var(--viz-up)"
        />
      )
    return (
      <circle
        cx={cx}
        cy={cy}
        r={r}
        fill="var(--viz-source-backlinks)"
        fillOpacity={0.5}
        stroke="var(--viz-source-backlinks)"
        strokeOpacity={0.8}
      />
    )
  }
  return (
    <Card
      title={t('b2Map')}
      note={
        view.map.length > dots.length
          ? t('b2MapUnrated', {
              count: view.map.length - dots.length,
              value: number(view.map.length - dots.length, locale),
            })
          : t('b2MapNote', { count: view.map.length })
      }
      className="bl2-map"
      foot={
        <div className="bl2-legend">
          <span>
            <Mark kind="active" /> {t('b2Active')} · {number(counts.active, locale)}
          </span>
          <span>
            <Mark kind="new" /> {t('b2NewInPeriod')} · {number(counts.new, locale)}
          </span>
          <span>
            <Mark kind="lost" /> {t('b2LostInPeriod')} · {number(counts.lost, locale)}
          </span>
          <span>
            <Mark kind="spam" /> {t('b2SpamSignal')} · {number(counts.spam, locale)}
          </span>
          <span className="sub">{t('b2SizeLinks')}</span>
        </div>
      }
    >
      <div className="bl2-map-frame" ref={ref}>
        <svg
          width="100%"
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={t('b2MapAria', { count: dots.length })}
          onPointerMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect()
            setHover(nearest(e.clientX - box.left, e.clientY - box.top))
          }}
          onPointerLeave={() => setHover(undefined)}
          onClick={() => hover && open(hover.domain)}
          className={hover ? 'pick' : undefined}
        >
          <rect
            x={left}
            y={4}
            width={band}
            height={height - bottom - 4}
            rx={6}
            fill="var(--viz-neutral-soft)"
            opacity={0.45}
          />
          <rect
            x={periodX}
            y={4}
            width={Math.max(0, left + plot - periodX)}
            height={height - bottom - 4}
            fill="var(--viz-up-soft)"
            opacity={0.8}
          />
          <text x={left + plot - 4} y={18} textAnchor="end" className="bl2-axis bl2-axis-strong">
            {t('b2PeriodFrom', { date: longDay(view.period.from, locale) })}
          </text>
          {[0, 30, 60, 100].map((v) => (
            <g key={v}>
              <line
                x1={left + band + gap}
                x2={left + plot}
                y1={y(v)}
                y2={y(v)}
                stroke="var(--viz-grid)"
              />
              <text x={left - 6} y={y(v) + 4} textAnchor="end" className="bl2-axis">
                {v}
              </text>
            </g>
          ))}
          <text x={left + band / 2} y={height - 6} textAnchor="middle" className="bl2-axis">
            {t('b2OlderThan', { date: tickLabel(start) })}
          </text>
          {ticks.map((time) => (
            <text key={time} x={fieldX(time)} y={height - 6} textAnchor="middle" className="bl2-axis">
              {tickLabel(time)}
            </text>
          ))}
          <text x={left + plot} y={height - 6} textAnchor="end" className="bl2-axis">
            {t('b2Today')}
          </text>
          {dots.map((d) => (
            <g key={d.domain + d.state} opacity={hover && hover !== d ? 0.75 : 1}>
              {shape(d, d.cx, d.cy)}
            </g>
          ))}
          {hover && (
            <circle
              cx={hover.cx}
              cy={hover.cy}
              r={radius(hover.links) + 4}
              fill="none"
              stroke="var(--viz-hover)"
            />
          )}
        </svg>
        {hover && (
          <Tip
            x={hover.cx}
            y={hover.cy + (hover.cy < height / 2 ? 14 : -14)}
            frame={width}
            height={height}
            className={hover.cy < height / 2 ? 'bl2-map-tip' : 'bl2-map-tip above'}
            title={hover.domain}
            lines={[
              {
                text:
                  t('b2Authority') +
                  ' · ' +
                  (hover.authority ?? '–') +
                  (hover.authority === null ? '' : ' · ' + t(toneWord[authorityTone(hover.authority)])),
              },
              { text: t('b2Links') + ' · ' + number(hover.links, locale) },
              { text: t('b2FirstSeen') + ' · ' + (hover.first ? longDay(hover.first, locale) : '–') },
              {
                text:
                  t('b2State') +
                  ' · ' +
                  t(
                    hover.spam
                      ? 'b2SpamSignal'
                      : hover.state === 'new'
                        ? 'b2NewInPeriod'
                        : hover.state === 'lost'
                          ? 'b2Lost'
                          : 'b2Active',
                  ),
                ...(hover.state === 'new'
                  ? { mark: 'new' as const }
                  : hover.state === 'lost'
                    ? { mark: 'lost' as const }
                    : {}),
              },
            ]}
          />
        )}
      </div>
    </Card>
  )
}

// ---------------------------------------------------------------- rivals

export function RivalsCard({ view, gap }: { view: BacklinkView; gap: ReactNode }) {
  const { t, locale } = usePage()
  const days = [...new Set(view.rivals.flatMap((r) => r.points.map((p) => p.date)))].toSorted()
  const line = (rival: BacklinkView['rivals'][number]) => {
    const values = new Map(rival.points.map((p) => [p.date, p.domains]))
    return {
      label: rival.domain,
      points: days.map((date) => ({ date, value: values.get(date) ?? null })),
    }
  }
  const own = view.rivals.find((r) => r.own)
  const others = view.rivals.filter((r) => !r.own)
  const growth = (rival: BacklinkView['rivals'][number]) => {
    const known = rival.points.filter((p) => p.domains !== null)
    const first = known[0]?.domains
    const last = known.at(-1)?.domains
    return first && last !== undefined && last !== null && known.length > 1
      ? (last - first) / first
      : null
  }
  const months = days.length
  return (
    <Card title={t('b2Rivals')} note={t('b2RivalsNote', { months })} className="bl2-rivals" foot={gap}>
      {/* The chart keeps its place while competitor histories arrive. */}
      <div className="bl2-rival-chart">
        {own && days.length > 1 && (
          <TimeChart
            title={t('b2Rivals')}
            series={line(own)}
            others={others.map(line)}
            display={(v) => Math.round(v).toLocaleString(locale)}
            tick={(day) => monthName(day, locale)}
            source="backlinks"
            floor={scaleFloor(view.rivals.flatMap((r) => r.points.map((p) => p.domains)))}
            height={150}
            legend={false}
            rows={() => null}
          />
        )}
      </div>
      <ul className="bl2-rival-list">
        {view.rivals.map((rival) => {
          const last = rival.points.filter((p) => p.domains !== null).at(-1)?.domains
          const change = growth(rival)
          return (
            <li key={rival.domain} className={rival.own ? 'own' : undefined}>
              <span className={'bl2-swatch ' + (rival.own ? 'own' : 'other')} aria-hidden="true" />
              <span className="bl2-rival-name">{rival.domain}</span>
              {rival.date ? (
                <>
                  <b className="bl2-num">{last == null ? '–' : number(last, locale)}</b>
                  {change === null ? (
                    <span className="sub">–</span>
                  ) : (
                    <span className={'bl2-delta ' + (change > 0 ? 'up' : change < 0 ? 'down' : 'flat')}>
                      <Mark kind={change >= 0 ? 'up' : 'down'} />
                      {percent(Math.abs(change), 1, locale)}
                    </span>
                  )}
                </>
              ) : (
                <span className="sub bl2-span2">
                  {t(
                    view.failed.some((f) => f.domain === rival.domain)
                      ? 'b2FailedShort'
                      : 'b2NotFetched',
                  )}
                </span>
              )}
            </li>
          )
        })}
      </ul>
    </Card>
  )
}
