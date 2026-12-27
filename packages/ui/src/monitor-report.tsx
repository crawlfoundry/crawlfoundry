import { useId, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'

export type ChartEvents = { label: string; byDay: ReadonlyMap<string, string> }
// `note` says why a day has no value, such as a day the source has not delivered yet.
export type SeriesPoint = { date: string; value: number | null; note?: string | undefined }
type Series = { label: string; points: SeriesPoint[] }
// What the main line measures. It fixes the colour of the chart.
export type ChartSource = 'visitors' | 'search' | 'bing' | 'rankings' | 'backlinks' | 'audit' | 'ai'

// A part of the days to look at: drag across the chart or move the two ends below it.
export type ChartSection = {
  // Positions of its first and last point. From the first to the last point: nothing chosen.
  from: number
  to: number
  change: (from: number, to: number) => void
  labels: { from: string; to: string }
}

// Use four equal intervals. With discrete counts even the smallest scale has
// integer ticks, so 0 and 1 never get duplicated on a quiet day.
function chartCeiling(peak: number, fractional: boolean) {
  const max = Math.max(peak, fractional ? 0.4 : 4)
  const power = 10 ** Math.floor(Math.log10(max))
  const ceiling = ([1, 2, 4, 5, 8, 10].find((k) => k * power >= max) ?? 10) * power
  return fractional ? ceiling : Math.ceil(ceiling / 4) * 4
}

type Ends = readonly [from: number, to: number]
function positionAt(e: PointerEvent<HTMLInputElement>, length: number) {
  const box = e.currentTarget.getBoundingClientRect()
  const point = ((e.clientX - box.left) * (length - 1)) / Math.max(1, box.width)
  return Math.max(0, Math.min(length - 1, Math.round(point)))
}
// Moves the ends of a section. The caller only learns where they stay.
function useSection(section: ChartSection | undefined, length: number) {
  const drag = useRef<number>(undefined)
  const [draft, setDraft] = useState<Ends>()
  useLayoutEffect(() => setDraft(undefined), [section?.from, section?.to, length])
  const ends: Ends | undefined =
    section && length > 1 ? (draft ?? [section.from, section.to]) : undefined
  const commit = () => {
    if (!section || !draft) return
    if (draft[0] === section.from && draft[1] === section.to) setDraft(undefined)
    else section.change(...draft)
  }
  const start = (e: PointerEvent<HTMLInputElement>) => {
    if (!ends || e.button > 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = positionAt(e, length)
  }
  const move = (point: number) => {
    const first = drag.current
    if (first !== undefined) setDraft([Math.min(first, point), Math.max(first, point)])
  }
  const end = (e: PointerEvent<HTMLInputElement>) => {
    const first = drag.current
    drag.current = undefined
    if (first === undefined) return
    // A click alone chooses nothing.
    if (e.type === 'pointerup' && positionAt(e, length) !== first) commit()
    else setDraft(undefined)
  }
  return { ends, set: setDraft, commit, start, move, end }
}
function SectionCut({
  part,
  last,
  x,
  width,
  height,
}: {
  part: Ends | undefined
  last: number
  x: (index: number) => number
  width: number
  height: number
}) {
  if (!part) return null
  const [from, to] = part
  if (from === 0 && to === last) return null
  return (
    <g className="daily-cut" aria-hidden="true">
      <rect x={0} y={-4} width={x(from)} height={height + 8} />
      <rect x={x(to)} y={-4} width={Math.max(0, width - x(to))} height={height + 8} />
      <line x1={x(from)} x2={x(from)} y1={0} y2={height} />
      <line x1={x(to)} x2={x(to)} y1={0} y2={height} />
    </g>
  )
}
function SectionEnds({
  part: { ends, set, commit },
  section,
  points,
  date,
}: {
  part: ReturnType<typeof useSection>
  section: ChartSection | undefined
  points: SeriesPoint[]
  date: (date: string) => string
}) {
  if (!ends || !section) return null
  const last = points.length - 1
  const [from, to] = ends
  const share = (index: number) => (100 * index) / last + '%'
  return (
    <div className="daily-section">
      <i aria-hidden="true" style={{ left: share(from), right: share(last - to) }} />
      {(['from', 'to'] as const).map((side) => {
        const value = side === 'from' ? from : to
        return (
          <input
            key={side}
            type="range"
            // Where both ends meet at the right edge only the left one can still move.
            className={side === 'from' && value > last / 2 ? 'front' : undefined}
            min={0}
            max={last}
            step={1}
            value={value}
            aria-label={section.labels[side]}
            aria-valuetext={date(points[value]?.date ?? '')}
            onChange={(e) => {
              const next = e.currentTarget.valueAsNumber
              set(side === 'from' ? [Math.min(next, to), to] : [from, Math.max(next, from)])
            }}
            onPointerUp={commit}
            onKeyUp={commit}
            onBlur={commit}
          />
        )
      })}
    </div>
  )
}

// Positions start at 1 and get whole numbers on their scale.
function scaleOf(lines: readonly Series[], low: number, reverse: boolean, fractional: boolean) {
  const peak = Math.max(0, ...lines.flatMap((s) => s.points.map((p) => p.value ?? 0)))
  const ranks = reverse && low === 1
  return { ranks, max: ranks ? 1 + chartCeiling(peak - 1, false) : chartCeiling(peak, fractional) }
}

export function TimeChart({
  title,
  series,
  previous,
  display,
  tick,
  date = tick,
  unavailable = '–',
  reverse = false,
  fractional = false,
  area = false,
  events,
  others = [],
  height = 208,
  floor: low = 0,
  hover: shared,
  legend = true,
  source,
  rows,
  section,
}: {
  title: string
  series: Series
  previous?: Series | undefined
  display: (value: number) => string
  tick: (date: string) => string
  date?: (date: string) => string
  unavailable?: string
  reverse?: boolean
  fractional?: boolean
  area?: boolean
  events?: ChartEvents | undefined
  // Further thin lines on the same scale, such as competitors (class other-1 …).
  others?: Series[]
  height?: number
  // The smallest value of the scale, 1 for positions. Defaults to 0.
  floor?: number
  // One hovered day across several charts of the same days.
  hover?: { index: number | undefined; change: (index: number | undefined) => void }
  // The row naming the lines below the chart.
  legend?: boolean
  source?: ChartSource | undefined
  // Further lines of the one tooltip, such as bars below the chart sharing the hover.
  // With them the tooltip names the day once as its title and each line by its series.
  rows?: ((index: number) => ReactNode) | undefined
  section?: ChartSection | undefined
}) {
  const fill = useId()
  const frame = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(750)
  const [own, setOwn] = useState<number>()
  const hover = shared ? shared.index : own
  const setHover = shared ? shared.change : setOwn
  useLayoutEffect(() => {
    const el = frame.current
    if (!el) return
    const measure = () => setWidth(el.clientWidth)
    measure()
    const resize = new ResizeObserver(measure)
    resize.observe(el)
    return () => resize.disconnect()
  }, [])
  const length = series.points.length
  const part = useSection(section, length)
  const lines = previous && previous.points.length === length ? [series, previous] : [series]
  const extra = others.filter((s) => s.points.length === length)
  const { max, ranks } = scaleOf([...lines, ...extra], low, reverse, fractional)
  const interval = Math.max(1, Math.round(length / 7))
  const room = Math.max(2, Math.floor(width / 62))
  const step = interval * Math.max(1, Math.ceil(length / interval / room))
  const x = (i: number) => (length === 1 ? width / 2 : (i * width) / (length - 1))
  const y = (v: number) => {
    const t = (v - low) / Math.max(1e-9, max - low)
    return height * (reverse ? t : 1 - t)
  }
  const ticks = Array.from({ length: 5 }, (_, i) => low + ((max - low) * (reverse ? i : 4 - i)) / 4)
  const index = Math.min(hover ?? length - 1, length - 1)
  const active = hover !== undefined && index >= 0
  function hoverHeight(i: number) {
    return y(series.points[i]?.value ?? previous?.points[i]?.value ?? 0)
  }
  const pointHeight = hoverHeight(index)
  function path(s: Series) {
    return s.points
      .map(({ value }, i) =>
        value === null ? '' : (s.points[i - 1]?.value == null ? 'M' : 'L') + x(i) + ' ' + y(value),
      )
      .join(' ')
  }
  const descriptions = [...lines, ...extra].map((s) => {
    const point = s.points[index]
    return point
      ? date(point.date) +
          ' · ' +
          (point.value === null ? (point.note ?? unavailable) : display(point.value))
      : ''
  })
  // Under a title each line shows its series and value, the earlier period also its own day.
  const titled = [...lines, ...extra].map((s, k) => {
    const point = s.points[index]
    if (!point) return ''
    const value = point.value === null ? (point.note ?? unavailable) : display(point.value)
    return k === 1 && lines.length === 2
      ? s.label + ' · ' + date(point.date) + ' · ' + value
      : s.label + ' · ' + value
  })
  const note = events?.byDay.get(series.points[index]?.date ?? '')
  // The soft area belongs to the main line alone and never to a comparison of websites.
  // Days at the end that are not delivered yet stay open.
  const end = series.points.findLastIndex((p) => p.value !== null)
  const filled =
    (area || (!reverse && extra.length === 0)) &&
    end > 0 &&
    series.points.every((p, i) => i > end || p.value !== null)
  return (
    <div className={'daily-plot monitor-chart' + (extra.length ? ' versus' : '')} data-viz={source}>
      <div className="daily-scale" aria-hidden="true">
        {ticks.map((v) => (
          <span key={v}>{ranks ? v : display(v)}</span>
        ))}
      </div>
      <div className="daily-frame" ref={frame}>
        <svg
          role="img"
          aria-label={title}
          width="100%"
          height={height}
          viewBox={`0 0 ${Math.max(width, 1)} ${height}`}
        >
          {ticks.map((v) => (
            <line key={v} x1={0} x2={width} y1={y(v)} y2={y(v)} stroke="var(--viz-grid)" />
          ))}
          {events &&
            series.points.map(
              ({ date: day }, i) =>
                events.byDay.has(day) && (
                  <g className="monitor-event" key={day} aria-hidden="true">
                    <line
                      x1={x(i)}
                      x2={x(i)}
                      y1={5}
                      y2={height}
                      stroke="currentColor"
                      strokeDasharray="3 4"
                      opacity=".65"
                    />
                    <circle cx={x(i)} cy={5} r={3.5} fill="currentColor" />
                  </g>
                ),
            )}
          {active && (
            <line
              x1={x(index)}
              x2={x(index)}
              y1={0}
              y2={height}
              stroke="var(--viz-hover)"
              opacity={0.45}
            />
          )}
          {extra.map((s, k) => (
            <path
              key={'o' + k}
              className={'other other-' + (k + 1)}
              d={path(s)}
              stroke="currentColor"
              fill="none"
              strokeWidth={1.6}
              opacity={0.9}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          ))}
          {lines.map((s, k) => (
            <g key={k} className={k ? 'compare' : 'current'}>
              {filled && k === 0 && (
                <defs>
                  <linearGradient id={fill} x1="0" x2="0" y1="0" y2="1">
                    <stop offset="0" stopColor="currentColor" stopOpacity={0.42} />
                    <stop offset="1" stopColor="currentColor" stopOpacity={0} />
                  </linearGradient>
                </defs>
              )}
              {filled && k === 0 && (
                <path
                  d={path(s) + ' L' + x(end) + ' ' + height + ' L0 ' + height + ' Z'}
                  fill={'url(#' + fill + ')'}
                />
              )}
              <path
                d={path(s)}
                stroke="currentColor"
                fill="none"
                strokeWidth={k ? 1.5 : extra.length ? 3.4 : 2.6}
                strokeDasharray={k ? '5 4' : undefined}
                opacity={k ? 0.6 : 1}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              {s.points.map(({ value }, i) =>
                value !== null &&
                (i === hover ||
                  length < 10 ||
                  (s.points[i - 1]?.value == null && s.points[i + 1]?.value == null)) ? (
                  <circle
                    key={i}
                    cx={x(i)}
                    cy={y(value)}
                    r={i === hover ? 4 : 2.5}
                    fill="currentColor"
                  />
                ) : null,
              )}
            </g>
          ))}
          <SectionCut part={part.ends} last={length - 1} x={x} width={width} height={height} />
        </svg>
        {length > 0 && (
          <input
            type="range"
            min={0}
            max={length - 1}
            step={1}
            value={index}
            aria-label={title}
            aria-valuetext={note ? [...descriptions, note].join(', ') : descriptions.join(', ')}
            onChange={(e) => setHover(e.currentTarget.valueAsNumber)}
            onFocus={() => setHover(index)}
            onBlur={() => setHover(undefined)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setHover(undefined)
            }}
            onPointerLeave={(e) => {
              if (e.pointerType === 'mouse') setHover(undefined)
            }}
            onPointerMove={(e) => {
              const point = positionAt(e, length)
              setHover(point)
              part.move(point)
            }}
            onPointerDown={part.start}
            onPointerUp={part.end}
            onPointerCancel={part.end}
          />
        )}
        {active && (
          <div
            className={'monitor-tooltip' + (pointHeight < height / 2 ? ' below' : '')}
            role="tooltip"
            style={{ left: 'clamp(0px, ' + x(index) + 'px - 110px, 100% - 220px)' }}
          >
            {rows && <strong>{date(series.points[index]?.date ?? '')}</strong>}
            {(rows ? titled : descriptions).map((label, k) => (
              <span
                key={k}
                className={
                  k < lines.length
                    ? k
                      ? 'compare'
                      : 'current'
                    : 'other other-' + (k - lines.length + 1)
                }
              >
                {!rows && k >= lines.length && extra[k - lines.length]?.label + ' · '}
                {label}
              </span>
            ))}
            {rows?.(index)}
            {note && <span className="monitor-event">{note}</span>}
          </div>
        )}
        <div className="daily-marks" aria-hidden="true">
          {series.points.map(({ date: day }, i) =>
            i % step === 0 && (i === 0 || i === length - 1 || x(i) < width - 26) ? (
              <span
                key={day}
                style={{ left: length === 1 ? 0 : (100 * i) / (length - 1) + '%' }}
                className={i > 0 && i === length - 1 ? 'last' : undefined}
              >
                {tick(day)}
              </span>
            ) : null,
          )}
        </div>
        <SectionEnds part={part} section={section} points={series.points} date={date} />
      </div>
      {legend && (
        <div className="feature-row daily-labels">
          {lines.map((s, k) => (
            <span key={k} className={k ? 'compare' : 'current'}>
              {s.label}
            </span>
          ))}
          {events && events.byDay.size > 0 && <span className="monitor-event">{events.label}</span>}
        </div>
      )}
    </div>
  )
}
