import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Button, Icon, Segments, Share, SourcedValue, spokenTip, TimeChart } from '@crawlfoundry/ui'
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
  scoreTone,
  shortDay,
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
const originLetters = { links: 'L', search: 'S', visits: 'B' } as const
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

export function Meter({ value, tone }: { value: number; tone: Tone | 'none' }) {
  return (
    <span className={'bl2-meter ' + tone} aria-hidden="true">
      <Share value={tone === 'none' ? 0 : Math.max(2, value)} />
    </span>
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
    const { totals, before, changes } = view
    const counted = (value: number | null | undefined) => (value == null ? '–' : number(value, locale))
    const delta = (now: number | null | undefined, then: number | null | undefined) =>
      now === null || now === undefined || then === null || then === undefined ? null : now - then
    // A change names what it compares with: the state before the period.
    const sinceDay =
      before &&
      (course?.unit === 'month' || before.date.endsWith('-01')
        ? monthName(before.date, locale)
        : shortDay(before.date, locale))
    const change = (key: 'domains' | 'links' | 'authority') => delta(totals?.[key], before?.[key])
    const since = (key: 'domains' | 'links') =>
      change(key) !== null && sinceDay && <span className="sub">{t('b2Since', { date: sinceDay })}</span>
    const cells: {
      id: Metric
      label: string
      value: ReactNode
      change?: number | null
      foot: ReactNode
      ready: boolean
    }[] = [
      {
        id: 'domains',
        label: t('b2Domains'),
        value: totals?.domains == null ? '–' : number(totals.domains, locale),
        ...{ change: change('domains'), foot: since('domains') },
        ready: !!course?.points.some((p) => p.domains !== null),
      },
      {
        id: 'links',
        label: t('b2Backlinks'),
        value: totals ? number(totals.links, locale) : '–',
        ...{ change: change('links'), foot: since('links') },
        ready: !!course?.points.some((p) => p.links !== null),
      },
      {
        id: 'authority',
        label: t('b2Authority'),
        value: '–',
        ...{ change: change('authority'), foot: <span className="sub">{t('b2OfHundred')}</span> },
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
            {changes?.until && !foreign
              ? shortDay(changes.since ?? view.period.from, locale) +
                ' – ' +
                shortDay(changes.until, locale)
              : changes?.since && !foreign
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
  const drawn = !!course?.points.length
  const compared = drawn && course.previous.length === course.points.length
  const now = line.label(t('b2CurrentPeriod'))
  const earlier = line.label(t('b2PreviousPeriod'))
  const note = foreign ? undefined : fill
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
          const value =
            tile && cell.id === 'authority' ? (
              <span className={'bl2-num ' + authorityTone(tile.amount)}>{tile.value}</span>
            ) : tile ? (
              tile.value
            ) : (
              cell.value
            )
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
              <span className="bl2-cell-label">{cell.label}</span>
              <span className="bl2-cell-value">
                {value}
                {!tile?.foreign && <Delta value={cell.change || null} />}
              </span>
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
      {course && course.points.length > 0 ? (
        <div className="bl2-chart">
          <TimeChart
            title={line.title ?? t(titles[shown])}
            series={series(course.points, now)}
            previous={compared ? series(course.previous, earlier) : undefined}
            display={(v) => Math.round(v).toLocaleString(locale)}
            tick={tick}
            date={(day) => (course.unit === 'month' ? monthName(day, locale) : longDay(day, locale))}
            source="backlinks"
            floor={floor}
            height={180}
            legend={false}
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
          {note || <p className="bl2-empty sub">{t('b2NoCourse')}</p>}
        </div>
      )}
      {/* Always there and equally high, so nothing moves when days or a supplier arrive. */}
      <footer className="ln-course-foot">
        {course && course.points.length > 0 && note ? (
          note
        ) : (
          <span className="ln-keys">
            {drawn && <span className="line">{now}</span>}
            {drawn && compared && <span className="line before">{earlier}</span>}
            {bars && (
              <>
                <span>
                  <Mark kind="new" /> {t('b2New')}
                </span>
                <span>
                  <Mark kind="lost" /> {t('b2Lost')}
                </span>
              </>
            )}
          </span>
        )}
        <span className="ln-course-tools">
          <LinksSlot second={second} />
          {scaled && (
            <Segments
              label={t('b2CourseScale')}
              value={scale}
              options={[
                { value: 'day', label: t('b2CourseDays') },
                { value: 'month', label: t('b2CourseMonths') },
              ]}
              change={(unit) => {
                setHover(undefined)
                setScale(unit)
              }}
            />
          )}
        </span>
      </footer>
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

const scoreParts = [
  ['strength', 'b2PartStrength', 40, 'b2PartStrengthHint', 'lnWeakStrength'],
  ['quality', 'b2PartQuality', 25, 'b2PartQualityHint', 'lnWeakQuality'],
  ['momentum', 'b2PartMomentum', 20, 'b2PartMomentumHint', 'lnWeakMomentum'],
  ['diversity', 'b2PartDiversity', 15, 'b2PartDiversityHint', 'lnWeakDiversity'],
] as const
const toneLabels = { good: 'lnToneGood', warn: 'lnToneWarn', bad: 'lnToneBad' } as const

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
  const [title, hint] = score ? actionLabels[score.action] : (['b2Strength', 'b2NotMeasured'] as const)
  // The weakest measured part says in one sentence what holds the score back.
  const weakest = scoreParts
    .flatMap(([id, , , , text]) => {
      const value = score?.parts[id] ?? null
      return value === null ? [] : [{ value, text }]
    })
    .toSorted((a, b) => a.value - b.value)[0]
  return (
    <section className="panel bl2-card bl2-score">
      <header className="panel-title">
        <h2>
          <CardTitle title={useCardTitle(t('b2Strength'))} />
        </h2>
      </header>
      <div className="bl2-body">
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
            <span className="ln-tone">
              <b className={'bl2-num' + (score ? ' ' + tone : '')}>
                {t(score ? toneLabels[tone] : 'b2NotMeasured')}
              </b>
              <Delta value={score?.change || null} />
            </span>
            {weakest && (
              <span className="sub">
                {t(scoreTone(weakest.value) === 'good' ? 'lnWeakNone' : weakest.text)}
              </span>
            )}
          </div>
        </div>
        <dl className="bl2-parts">
          {scoreParts.map(([id, label, weight, hint]) => {
            const value = score?.parts[id] ?? null
            return (
              <div key={id} title={t('lnPartWeight', { hint: t(hint), weight: String(weight) })}>
                <dt>{t(label)}</dt>
                <dd className={'bl2-num' + (value === null ? '' : ' ' + scoreTone(value))}>
                  {value ?? '–'}
                </dd>
                <dd>
                  <Meter value={value ?? 0} tone={value === null ? 'none' : scoreTone(value)} />
                </dd>
              </div>
            )
          })}
        </dl>
        <Button
          variant="ghost"
          className="ln-next"
          disabled={!score}
          onClick={() => score && act(score.action)}
        >
          <span className="ln-row-text">
            <b>{t(title)}</b>
            <small className="sub">{t(hint)}</small>
          </span>
          <Icon name="right" />
        </Button>
      </div>
    </section>
  )
}
