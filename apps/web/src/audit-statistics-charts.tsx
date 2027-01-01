import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Button, ChartFrame, Pinned } from '@crawlfoundry/ui'
import { useSessionPage as usePage } from './context.ts'

// A tone rates a value: teal good, amber medium, red poor, blue information.
export type Tone = 'teal' | 'blue' | 'amber' | 'red' | 'neutral' | 'purple'
// The parts of a whole that are no rating take steps of the audit colour.
export type PartTone = Tone | 'part1' | 'part2' | 'part3' | 'part4'
// Pages two and three clicks from the homepage, both near like those one click away.
export type DepthTone = Tone | 'near2' | 'near3'
export type Point = { time: number; value: number; note?: string | undefined }

const shortDate = (time: number, locale: string) =>
  new Intl.DateTimeFormat(locale, { day: '2-digit', month: 'short' }).format(time)
function ticks(max: number) {
  if (max <= 4) return [0, 1, 2, 3, 4]
  const raw = max / 4
  const power = Math.pow(10, Math.floor(Math.log10(raw)))
  const factor = raw / power
  const step = (factor <= 1 ? 1 : factor <= 2 ? 2 : factor <= 5 ? 5 : 10) * power
  return [0, step, step * 2, step * 3, step * 4]
}

// One hover card for every chart: title, then a colour mark, name and value per
// series. It follows the pointer or the focused element and stays inside its host.
export type TipRow = { label: string; value: string; tone?: PartTone | DepthTone | undefined }
export type TipContent = { title: string; rows: TipRow[] }
type TipState = TipContent & { x: number; y: number }
export type Tip = ReturnType<typeof useTip>
export function useTip() {
  const host = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<TipState | null>(null)
  // Client coordinates of the anchor, usually the hovered point or bar top.
  const show = (content: TipContent, x: number, y: number) => {
    const box = host.current?.getBoundingClientRect()
    if (box) setState({ ...content, x: x - box.left, y: y - box.top })
  }
  const showAt = (content: TipContent, element: Element) => {
    const box = element.getBoundingClientRect()
    show(content, box.left + box.width / 2, box.top)
  }
  const hide = () => setState(null)
  // Hover and focus handlers for one bar, segment or dot.
  const target = (content: TipContent) => ({
    onPointerEnter: (event: { currentTarget: Element }) => showAt(content, event.currentTarget),
    onPointerLeave: hide,
    onFocus: (event: { currentTarget: Element }) => showAt(content, event.currentTarget),
    onBlur: hide,
  })
  return { host, state, show, showAt, hide, target }
}
export function ChartTip({ tip }: { tip: Tip }) {
  const card = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null)
  const state = tip.state
  useLayoutEffect(() => {
    const node = card.current
    const host = tip.host.current
    if (!state || !node || !host) return setPlace(null)
    const [width, height] = [node.offsetWidth, node.offsetHeight]
    const [room, floor] = [host.clientWidth, host.clientHeight]
    let left = state.x + 12
    if (left + width > room) left = state.x - 12 - width
    let top = state.y - height - 10
    if (top < 0) top = state.y + 12
    setPlace({
      left: Math.max(0, Math.min(left, room - width)),
      top: Math.max(0, Math.min(top, Math.max(0, floor - height))),
    })
  }, [state, tip.host])
  if (!state) return null
  return (
    <Pinned ref={card} className="as-tip" at={place}>
      <strong>{state.title}</strong>
      {state.rows.map((row) => (
        <span key={row.label} className="as-tip-row">
          <i className={'as-tip-mark ' + (row.tone ?? 'neutral')} />
          <span>{row.label}</span>
          <b>{row.value}</b>
        </span>
      ))}
    </Pinned>
  )
}
// Hover over a series chart: the nearest index to the pointer, arrow keys while
// focused. `at` gives an index's anchor in the chart's own units.
function useSeriesTip(
  count: number,
  at: (index: number) => [number, number],
  content: (index: number) => TipContent,
  view?: [number, number],
) {
  const tip = useTip()
  const svg = useRef<SVGSVGElement>(null)
  const [active, setActive] = useState<number | null>(null)
  const place = (index: number) => {
    const node = svg.current
    if (!node || count === 0) return
    const box = node.getBoundingClientRect()
    const [vw, vh] = view ?? viewOf(node, box)
    const [ux, uy] = at(index)
    tip.show(content(index), box.left + (ux * box.width) / vw, box.top + (uy * box.height) / vh)
    setActive(index)
  }
  const clear = () => {
    tip.hide()
    setActive(null)
  }
  const handlers = {
    tabIndex: 0,
    onPointerMove: (event: { clientX: number }) => {
      const node = svg.current
      if (!node) return
      const box = node.getBoundingClientRect()
      const [vw] = view ?? viewOf(node, box)
      const ux = ((event.clientX - box.left) * vw) / box.width
      let best = 0
      for (let i = 1; i < count; i++) if (Math.abs(at(i)[0] - ux) < Math.abs(at(best)[0] - ux)) best = i
      place(best)
    },
    onPointerLeave: clear,
    onBlur: clear,
    onFocus: () => place(active ?? count - 1),
    onKeyDown: (event: KeyboardEvent) => {
      const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
      if (!step) return
      event.preventDefault()
      place(Math.max(0, Math.min(count - 1, (active ?? count - 1) + step)))
    },
  }
  return { tip, svg, active, handlers }
}
function viewOf(node: SVGSVGElement, box: DOMRect): [number, number] {
  const view = node.viewBox.baseVal
  return view && view.width ? [view.width, view.height] : [box.width, box.height]
}
const when = (time: number, locale: string) =>
  new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(time)

// Area chart over runs, oldest left. Values are counts of one run each.
export function RunChart({
  points,
  tone,
  label,
  name,
  max,
}: {
  points: Point[]
  tone: Tone
  label: string
  // Series name in the hover card, the label when absent.
  name?: string
  // A fixed axis top, such as 100 for a score. Counts scale to their largest value.
  max?: number
}) {
  const { locale } = usePage()
  const gradient = useId()
  const hover = useSeriesTip(
    points.length,
    (i) => [x(i), y(points[i]?.value ?? 0)],
    (i) => ({
      title: [when(points[i]!.time, locale), points[i]!.note].filter(Boolean).join(' · '),
      rows: [{ label: name ?? label, value: points[i]!.value.toLocaleString(locale), tone }],
    }),
  )
  if (points.length < 2) return null
  const scale = max
    ? [0, max / 4, max / 2, (max * 3) / 4, max]
    : ticks(Math.max(...points.map((p) => p.value)))
  const top = scale.at(-1) || 1
  // The right inset keeps the last point and its end-anchored label inside the card.
  const [w, h, left, bottom, right] = [320, 112, 30, 18, 10]
  const x = (i: number) => left + ((w - left - right) * i) / (points.length - 1)
  const day = (time: number) => new Date(time).toDateString()
  const sameDay = points.every((p) => day(p.time) === day(points[0]!.time))
  // Runs of one day differ only by time, so the axis shows the time instead of the date.
  const mark = (time: number) =>
    sameDay
      ? new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(time)
      : shortDate(time, locale)
  const y = (v: number) => 6 + (h - bottom - 6) * (1 - v / top)
  const line = points.map((p, i) => x(i).toFixed(1) + ',' + y(p.value).toFixed(1)).join(' ')
  const middle = Math.floor((points.length - 1) / 2)
  const active = hover.active === null ? null : points[hover.active]
  return (
    <div ref={hover.tip.host} className="as-tip-host">
      <svg
        ref={hover.svg}
        className={'as-chart ' + tone}
        viewBox={`0 0 ${w} ${h}`}
        role="img"
        aria-label={label}
        {...hover.handlers}
      >
        <defs>
          <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="currentColor" stopOpacity="0.42" />
            <stop offset="1" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
        </defs>
        {scale.map((v) => (
          <g key={v} className="as-gridline">
            <line x1={left} x2={w - right} y1={y(v)} y2={y(v)} />
            <text x={left - 6} y={y(v) + 3} textAnchor="end">
              {v.toLocaleString(locale, { notation: 'compact' })}
            </text>
          </g>
        ))}
        <polygon
          points={`${x(0)},${y(0)} ${line} ${x(points.length - 1)},${y(0)}`}
          fill={`url(#${gradient})`}
        />
        <polyline
          points={line}
          fill="none"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        {active && (
          <line
            className="as-guide"
            x1={x(hover.active!)}
            x2={x(hover.active!)}
            y1={6}
            y2={h - bottom}
          />
        )}
        {points.map((p, i) => (
          <circle
            key={p.time + '/' + i}
            className={i === hover.active ? 'as-point active' : 'as-point'}
            cx={x(i)}
            cy={y(p.value)}
            r={i === hover.active || p.note ? 4 : 2.4}
            fill="currentColor"
          />
        ))}
        {[0, middle, points.length - 1]
          .filter((i, n, all) => all.indexOf(i) === n)
          .map((i) => (
            <text
              key={i}
              className="as-axis"
              x={x(i)}
              y={h - 3}
              textAnchor={i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle'}
            >
              {mark(points[i]!.time)}
            </text>
          ))}
      </svg>
      <ChartTip tip={hover.tip} />
    </div>
  )
}

export function Meter({ value, total, tone }: { value: number; total: number; tone: PartTone }) {
  const share = total > 0 ? Math.min(100, (100 * value) / total) : 0
  return (
    <svg
      className={'as-meter ' + tone}
      viewBox="0 0 100 6"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <rect className="track" width="100" height="6" rx="3" />
      {share > 0 && <rect width={Math.max(share, 2)} height="6" rx="3" />}
    </svg>
  )
}

export type Slice = {
  key: string
  label: string
  value: number
  tone: Tone
  open?: (() => void) | undefined
  // Axis label of a column when the full label does not fit below it.
  short?: string | undefined
}
// Rows with dot, label, share, count and bar. Each count opens its pages.
export function Breakdown({
  rows,
  total,
  bars = true,
  links = false,
  unmeasured,
}: {
  rows: Slice[]
  total: number
  bars?: boolean
  // Why none of the rows has a value.
  unmeasured?: string | undefined
  // Counts of link occurrences instead of pages.
  links?: boolean
}) {
  const { t, locale } = usePage()
  return (
    <ul className={'as-breakdown' + (bars ? ' bars' : '')}>
      {rows.map((row) => (
        <li key={row.key} title={unmeasured}>
          <span className={'as-dot ' + row.tone} aria-hidden="true" />
          <span className="as-label" title={row.label}>
            {row.label}
          </span>
          {bars && <Meter value={row.value} total={total} tone={row.tone} />}
          <span className="as-share">{unmeasured ? '' : percent(row.value, total, locale)}</span>
          <span className="as-count">
            {unmeasured ? (
              '–'
            ) : row.open && row.value > 0 ? (
              <Button
                variant="link"
                aria-label={t(links ? 'asOpenLinks' : 'asOpenPages', {
                  label: row.label,
                  count: row.value,
                })}
                onClick={row.open}
              >
                {row.value.toLocaleString(locale)}
              </Button>
            ) : (
              row.value.toLocaleString(locale)
            )}
          </span>
        </li>
      ))}
    </ul>
  )
}

// Ring of shares with the leading figure in its centre. Segments open the same
// pages as the legend rows, the legend stays the keyboard and screen reader path.
export function Donut({
  rows,
  total,
  figure,
  caption,
  label,
  links = false,
}: {
  rows: Slice[]
  total: number
  figure: string
  caption: string
  label: string
  links?: boolean
}) {
  const { locale } = usePage()
  const tip = useTip()
  const parts = rows.filter((row) => row.value > 0)
  let start = 0
  return (
    <div ref={tip.host} className="as-donut-figure as-tip-host">
      <div className="as-donut">
        {/* A group of named parts: each focusable part is a button or an image of its own. */}
        <svg viewBox="0 0 42 42" role="group" aria-label={label}>
          <title>{label}</title>
          <circle className="as-donut-track" cx="21" cy="21" r="15.915" />
          {total > 0 &&
            parts.map((row) => {
              const share = (100 * row.value) / total
              const gap = parts.length > 1 ? Math.min(0.8, share / 3) : 0
              const offset = 25 - start
              start += share
              return (
                <circle
                  key={row.key}
                  className={'as-donut-part ' + row.tone + (row.open ? ' open' : '')}
                  cx="21"
                  cy="21"
                  r="15.915"
                  strokeDasharray={`${Math.max(share - gap, 0.4)} ${100 - Math.max(share - gap, 0.4)}`}
                  strokeDashoffset={offset}
                  tabIndex={0}
                  role={row.open ? 'button' : 'img'}
                  aria-label={row.label + ' · ' + row.value.toLocaleString(locale)}
                  onClick={row.open}
                  onKeyDown={(event) => {
                    if (!row.open || (event.key !== 'Enter' && event.key !== ' ')) return
                    event.preventDefault()
                    row.open()
                  }}
                  {...tip.target({
                    title: label,
                    rows: [
                      {
                        label: row.label,
                        value:
                          row.value.toLocaleString(locale) + ' · ' + percent(row.value, total, locale),
                        tone: row.tone,
                      },
                    ],
                  })}
                />
              )
            })}
        </svg>
        {/* Only the figure sits in the ring; its caption is below, always whole. */}
        <span className="as-donut-centre" aria-hidden="true">
          <strong>{figure}</strong>
        </span>
        <small className="as-donut-caption" aria-hidden="true">
          {caption}
        </small>
      </div>
      <Breakdown rows={rows} total={total} links={links} />
      <ChartTip tip={tip} />
    </div>
  )
}

// Vertical bars for an ordered distribution such as click depth or page size.
export function Columns({ rows, total, label }: { rows: Slice[]; total: number; label: string }) {
  const { t, locale } = usePage()
  const tip = useTip()
  const top = Math.max(1, ...rows.map((row) => row.value))
  return (
    <div ref={tip.host} className="as-columns as-tip-host" role="list" aria-label={label}>
      {rows.map((row) => {
        const text =
          row.label +
          ' · ' +
          row.value.toLocaleString(locale) +
          ' · ' +
          percent(row.value, total, locale)
        const height = row.value ? Math.max(2, (100 * row.value) / top) : 0
        const hint = tip.target({
          title: label,
          rows: [
            {
              label: row.label,
              value: row.value.toLocaleString(locale) + ' · ' + percent(row.value, total, locale),
              tone: row.tone,
            },
          ],
        })
        const body = (
          <>
            <strong>{row.value.toLocaleString(locale)}</strong>
            <svg
              className="as-column-bar"
              viewBox="0 0 10 100"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <rect className="track" x="0" y="0" width="10" height="100" />
              <rect x="0" y={100 - height} width="10" height={height} />
            </svg>
            <small>{row.short ?? row.label}</small>
          </>
        )
        return (
          <span role="listitem" key={row.key} className={'as-column ' + row.tone}>
            {row.open && row.value > 0 ? (
              // The name starts with the visible figures (WCAG 2.5.3), the action follows for screen readers.
              <Button variant="ghost" onClick={row.open} {...hint}>
                {body}
                <span className="sr">{t('asOpenPages', { label: row.label, count: row.value })}</span>
              </Button>
            ) : (
              <span className="as-column-static" tabIndex={0} {...hint}>
                <span className="sr">{text}</span>
                <span aria-hidden="true" className="as-column-body">
                  {body}
                </span>
              </span>
            )}
          </span>
        )
      })}
      <ChartTip tip={tip} />
    </div>
  )
}

// Horizontal bars with one stacked segment per severity, for example findings
// per category. Each segment opens its own target when one is given.
export type StackedRow = {
  key: string
  label: string
  open?: (() => void) | undefined
  parts: {
    key: string
    label: string
    value: number
    tone: DepthTone
    open?: (() => void) | undefined
  }[]
}
export function StackedBars({ rows, label }: { rows: StackedRow[]; label: string }) {
  const { locale } = usePage()
  const sum = (row: StackedRow) => row.parts.reduce((all, part) => all + part.value, 0)
  const top = Math.max(1, ...rows.map(sum))
  const tip = useTip()
  return (
    <div ref={tip.host} className="as-tip-host">
      <ul className="as-stacked" aria-label={label}>
        {rows.map((row) => {
          const total = sum(row)
          let x = 0
          return (
            <li key={row.key}>
              {row.open ? (
                <Button variant="link" className="as-label" title={row.label} onClick={row.open}>
                  {row.label}
                </Button>
              ) : (
                <span className="as-label" title={row.label}>
                  {row.label}
                </span>
              )}
              <svg className="as-stacked-bar" viewBox="0 0 100 10" preserveAspectRatio="none">
                <rect className="track" width="100" height="10" rx="2" />
                {row.parts
                  .filter((part) => part.value > 0)
                  .map((part) => {
                    const width = Math.max(0.8, (100 * part.value) / top)
                    const left = x
                    x += width
                    const text =
                      row.label + ' · ' + part.label + ' · ' + part.value.toLocaleString(locale)
                    const open = part.open
                    return (
                      <rect
                        key={part.key}
                        className={'as-stacked-part ' + part.tone + (open ? ' open' : '')}
                        x={left}
                        width={width}
                        height="10"
                        tabIndex={0}
                        {...tip.target({
                          title: row.label,
                          rows: [
                            {
                              label: part.label,
                              value: part.value.toLocaleString(locale),
                              tone: part.tone,
                            },
                          ],
                        })}
                        {...(open
                          ? {
                              role: 'button',
                              'aria-label': text,
                              onClick: open,
                              onKeyDown: (event: KeyboardEvent) => {
                                if (event.key !== 'Enter' && event.key !== ' ') return
                                event.preventDefault()
                                open()
                              },
                            }
                          : { 'aria-label': text })}
                      />
                    )
                  })}
              </svg>
              <span className="as-count">{total.toLocaleString(locale)}</span>
            </li>
          )
        })}
      </ul>
      <ChartTip tip={tip} />
    </div>
  )
}

export function percent(value: number, total: number, locale: string) {
  return total > 0
    ? (value / total).toLocaleString(locale, { style: 'percent', maximumFractionDigits: 0 })
    : '–'
}

// Signed change against the previous run. Lower is better unless positive.
export function Change({
  value,
  positive = false,
}: {
  value: number | null
  positive?: boolean | undefined
}) {
  const { t, locale } = usePage()
  if (value === null) return null
  const text = value ? value.toLocaleString(locale, { signDisplay: 'always' }) : '±0'
  const tone = value === 0 ? 'neutral' : value > 0 === positive ? 'teal' : 'red'
  return (
    <span className={'as-change ' + tone}>
      <span className="sr">{t('asChangeLabel', { delta: text })}</span>
      <span aria-hidden="true">
        {value ? (value > 0 ? '↗ ' : '↘ ') : ''}
        {text}
      </span>
    </span>
  )
}

// Axis mark of a run: the time when all runs share one day, the date otherwise.
export function runMarks(times: number[], locale: string) {
  const day = (time: number) => new Date(time).toDateString()
  const sameDay = times.every((time) => day(time) === day(times[0] ?? 0))
  const format = sameDay
    ? new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' })
    : new Intl.DateTimeFormat(locale, { day: '2-digit', month: 'short' })
  return (time: number) => format.format(time)
}

// Measures its box so a chart can fill a card of any size without distortion.
function useBox() {
  const [box, setBox] = useState<{ width: number; height: number } | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const node = ref.current
    if (!node) return
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return
      const { width, height } = entry.contentRect
      setBox((old) =>
        old && Math.abs(old.width - width) < 1 && Math.abs(old.height - height) < 1
          ? old
          : { width: Math.round(width), height: Math.round(height) },
      )
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return [ref, box] as const
}

// Two counts per run as areas over the full card, oldest left, for example
// errors in front of warnings. A click on the chart opens the hovered run.
export function RunAreas({
  runs,
  label,
  names,
  open,
}: {
  runs: { id: string; time: number; first: number; second: number }[]
  label: string
  names: [string, string]
  open?: (id: string) => void
}) {
  const { locale } = usePage()
  const [ref, box] = useBox()
  const width = box?.width ?? 0
  const height = box?.height ?? 0
  const [left, right, upper, bottom] = [36, 12, 8, 20]
  const scale = ticks(Math.max(...runs.map((r) => Math.max(r.first, r.second))))
  const top = scale.at(-1) || 1
  const x = (i: number) => left + ((width - left - right) * i) / Math.max(1, runs.length - 1)
  const y = (v: number) => upper + (height - bottom - upper) * (1 - v / top)
  const hover = useSeriesTip(
    runs.length,
    (i) => [x(i), y(Math.max(runs[i]?.first ?? 0, runs[i]?.second ?? 0))],
    (i) => ({
      title: when(runs[i]!.time, locale),
      rows: [
        { label: names[0], value: runs[i]!.first.toLocaleString(locale), tone: 'red' },
        { label: names[1], value: runs[i]!.second.toLocaleString(locale), tone: 'amber' },
      ],
    }),
    [width || 1, height || 1],
  )
  const mark = runMarks(
    runs.map((r) => r.time),
    locale,
  )
  const series = (pick: (r: (typeof runs)[number]) => number) =>
    runs.map((r, i) => x(i).toFixed(1) + ',' + y(pick(r)).toFixed(1)).join(' ')
  const area = (line: string) => `${x(0)},${y(0)} ${line} ${x(runs.length - 1)},${y(0)}`
  const second = series((r) => r.second)
  const first = series((r) => r.first)
  const every = Math.max(1, Math.ceil(runs.length / Math.max(1, Math.floor(width / 70))))
  const active = hover.active
  const choose = () => {
    if (open && active !== null && runs[active]) open(runs[active].id)
  }
  return (
    <div ref={ref} className="as-fill">
      <div ref={hover.tip.host} className="as-tip-host as-fill-host">
        {box && width > 0 && height > 0 && (
          <svg
            ref={hover.svg}
            className={'as-areas' + (open ? ' open' : '')}
            width={width}
            height={height}
            role="img"
            aria-label={label}
            {...hover.handlers}
            onClick={choose}
            onKeyDown={(event) => {
              hover.handlers.onKeyDown(event)
              if (event.key === 'Enter') choose()
            }}
          >
            {scale.map((v) => (
              <g key={v} className="as-gridline">
                <line x1={left} x2={width - right} y1={y(v)} y2={y(v)} />
                <text x={left - 6} y={y(v) + 3} textAnchor="end">
                  {v.toLocaleString(locale, { notation: 'compact' })}
                </text>
              </g>
            ))}
            <polygon className="second" points={area(second)} />
            <polyline className="second" points={second} />
            <polygon className="first" points={area(first)} />
            <polyline className="first" points={first} />
            {active !== null && (
              <line className="as-guide" x1={x(active)} x2={x(active)} y1={upper} y2={height - bottom} />
            )}
            {runs.map((r, i) => (
              <g key={r.id}>
                <circle className="second" cx={x(i)} cy={y(r.second)} r={i === active ? 5 : 3.2} />
                <circle className="first" cx={x(i)} cy={y(r.first)} r={i === active ? 5 : 3.2} />
                {(i % every === 0 || i === runs.length - 1) && (
                  <text
                    className="as-axis"
                    x={x(i)}
                    y={height - 4}
                    textAnchor={i === 0 ? 'start' : i === runs.length - 1 ? 'end' : 'middle'}
                  >
                    {mark(r.time)}
                  </text>
                )}
              </g>
            ))}
          </svg>
        )}
        <ChartTip tip={hover.tip} />
      </div>
    </div>
  )
}

// Several series over shared times, for example response time median and P90
// or crawl progress. Areas are drawn for series marked so, lines for all.
export type Series = {
  key: string
  name: string
  tone: PartTone
  values: (number | null)[]
  area?: boolean
}
export function LineSeries({
  times,
  series,
  label,
  format,
  mark,
  title = mark,
  height = 140,
}: {
  times: number[]
  series: Series[]
  label: string
  format: (value: number) => string
  mark: (time: number) => string
  title?: (time: number) => string
  height?: number
}) {
  // Drawn in pixels of its box, so text keeps its size and the chart fills its card.
  const [box, size] = useBox()
  const w = Math.max(1, size?.width ?? 0)
  const h = Math.max(height, size?.height ?? 0)
  const values = series.flatMap((s) => s.values.flatMap((v) => (v === null ? [] : [v])))
  const scale = ticks(Math.max(1, ...values))
  const top = scale.at(-1) || 1
  const [left, bottom, right] = [44, 20, 10]
  const x = (i: number) => left + ((w - left - right) * i) / Math.max(1, times.length - 1)
  const y = (v: number) => 6 + (h - bottom - 6) * (1 - v / top)
  const hover = useSeriesTip(
    times.length,
    (i) => [x(i), y(Math.max(0, ...series.map((s) => s.values[i] ?? 0)))],
    (i) => ({
      title: title(times[i]!),
      rows: series.map((s) => ({
        label: s.name,
        value: s.values[i] == null ? '–' : format(s.values[i]),
        tone: s.tone,
      })),
    }),
    [w, h],
  )
  const points = (s: Series) =>
    s.values.flatMap((v, i) => (v === null ? [] : [x(i).toFixed(1) + ',' + y(v).toFixed(1)]))
  const active = hover.active
  const marks = [0, Math.floor((times.length - 1) / 2), times.length - 1].filter(
    (i, n, all) => all.indexOf(i) === n && times[i] !== undefined,
  )
  return (
    <ChartFrame ref={box} className="as-line-box" minHeight={height}>
      <div ref={hover.tip.host} className="as-tip-host as-fill-host">
        {size && (
          <svg
            ref={hover.svg}
            className="as-chart as-multi"
            width={w}
            height={h}
            viewBox={`0 0 ${w} ${h}`}
            role="img"
            aria-label={label}
            {...hover.handlers}
          >
            {[scale[0]!, scale[2]!, scale[4]!].map((v) => (
              <g key={v} className="as-gridline">
                <line x1={left} x2={w - right} y1={y(v)} y2={y(v)} />
                <text x={left - 5} y={y(v) + 3} textAnchor="end">
                  {format(v)}
                </text>
              </g>
            ))}
            {series.map((s) => {
              const line = points(s)
              if (!line.length) return null
              return (
                <g key={s.key} className={'as-series ' + s.tone}>
                  {s.area && line.length > 1 && (
                    <polygon
                      className="as-series-area"
                      points={`${line[0]!.split(',')[0]},${y(0)} ${line.join(' ')} ${line.at(-1)!.split(',')[0]},${y(0)}`}
                    />
                  )}
                  <polyline className="as-series-line" points={line.join(' ')} />
                </g>
              )
            })}
            {active !== null && (
              <>
                <line className="as-guide" x1={x(active)} x2={x(active)} y1={6} y2={h - bottom} />
                {series.map((s) =>
                  s.values[active] == null ? null : (
                    <circle
                      key={s.key}
                      className={'as-series-dot ' + s.tone}
                      cx={x(active)}
                      cy={y(s.values[active])}
                      r="3.6"
                    />
                  ),
                )}
              </>
            )}
            {marks.map((i) => (
              <text
                key={i}
                className="as-axis"
                x={x(i)}
                y={h - 3}
                textAnchor={i === 0 ? 'start' : i === times.length - 1 ? 'end' : 'middle'}
              >
                {mark(times[i]!)}
              </text>
            ))}
          </svg>
        )}
        <ChartTip tip={hover.tip} />
      </div>
    </ChartFrame>
  )
}
