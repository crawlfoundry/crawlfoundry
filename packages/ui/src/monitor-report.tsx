import { useLayoutEffect, useRef, useState } from 'react'

export type ChartEvents = { label: string; byDay: ReadonlyMap<string, string> }
// `note` says why a day has no value, such as a day the source has not delivered yet.
export type SeriesPoint = { date: string; value: number | null; note?: string | undefined }
type Series = { label: string; points: SeriesPoint[] }

// Use four equal intervals. With discrete counts even the smallest scale has
// integer ticks, so 0 and 1 never get duplicated on a quiet day.
function chartCeiling(peak: number, fractional: boolean) {
  const max = Math.max(peak, fractional ? 0.4 : 4)
  const power = 10 ** Math.floor(Math.log10(max))
  const ceiling = ([1, 2, 4, 5, 8, 10].find((k) => k * power >= max) ?? 10) * power
  return fractional ? ceiling : Math.ceil(ceiling / 4) * 4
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
  floor,
  hover: shared,
  legend = true,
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
}) {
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
  const lines = previous && previous.points.length === length ? [series, previous] : [series]
  const extra = others.filter((s) => s.points.length === length)
  const max = chartCeiling(
    Math.max(0, ...[...lines, ...extra].flatMap((s) => s.points.map((p) => p.value ?? 0))),
    fractional,
  )
  const low = floor ?? 0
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
  const pointHeight = y(series.points[index]?.value ?? previous?.points[index]?.value ?? 0)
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
  const note = events?.byDay.get(series.points[index]?.date ?? '')
  return (
    <div className="daily-plot monitor-chart">
      <div className="daily-scale" aria-hidden="true">
        {ticks.map((v) => (
          <span key={v}>{display(v)}</span>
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
            <line key={v} x1={0} x2={width} y1={y(v)} y2={y(v)} stroke="var(--line)" />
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
            <line x1={x(index)} x2={x(index)} y1={0} y2={height} stroke="var(--sub)" opacity={0.45} />
          )}
          {extra.map((s, k) => (
            <path
              key={'o' + k}
              className={'other other-' + (k + 1)}
              d={path(s)}
              stroke="currentColor"
              fill="none"
              strokeWidth={1.25}
              opacity={0.85}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          ))}
          {lines.map((s, k) => (
            <g key={k} className={k ? 'compare' : 'current'}>
              {area && k === 0 && length > 1 && s.points.every((p) => p.value !== null) && (
                <path
                  d={path(s) + ' L' + width + ' ' + y(0) + ' L0 ' + y(0) + ' Z'}
                  fill="currentColor"
                  opacity={0.1}
                />
              )}
              <path
                d={path(s)}
                stroke="currentColor"
                fill="none"
                strokeWidth={k ? 1.5 : 2}
                strokeDasharray={k ? '4 4' : undefined}
                opacity={k ? 0.75 : 1}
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
              const box = e.currentTarget.getBoundingClientRect()
              const point = ((e.clientX - box.left) * (length - 1)) / Math.max(1, box.width)
              setHover(Math.max(0, Math.min(length - 1, Math.round(point))))
            }}
          />
        )}
        {active && (
          <div
            className={'monitor-tooltip' + (pointHeight < height / 2 ? ' below' : '')}
            role="tooltip"
            style={{ left: 'clamp(0px, ' + x(index) + 'px - 110px, 100% - 220px)' }}
          >
            {descriptions.map((label, k) => (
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
                {k >= lines.length && extra[k - lines.length]?.label + ' · '}
                {label}
              </span>
            ))}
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
