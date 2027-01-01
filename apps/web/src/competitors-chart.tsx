import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { shortHost, type Shape, type Side } from './competitors-data.ts'

// The shape of a domain as second channel beside its colour.
export function Mark({
  side,
  size = 10,
}: {
  side: Pick<Side, 'color' | 'shape' | 'own'>
  size?: number
}) {
  return (
    <svg
      className={'ca-mark' + (side.own ? ' own' : '')}
      width={size}
      height={size}
      viewBox="0 0 10 10"
      aria-hidden="true"
    >
      <Glyph shape={side.shape} color={side.color} x={5} y={5} r={4} />
    </svg>
  )
}

export function Glyph({
  shape,
  color,
  x,
  y,
  r,
  className,
}: {
  shape: Shape
  color: string
  x: number
  y: number
  r: number
  className?: string
}) {
  const fill = { fill: color, className }
  const line = { stroke: color, strokeWidth: r / 2.2, fill: 'none', className }
  switch (shape) {
    case 'circle':
      return <circle cx={x} cy={y} r={r} {...fill} />
    case 'square':
      return <rect x={x - r * 0.85} y={y - r * 0.85} width={r * 1.7} height={r * 1.7} {...fill} />
    case 'triangle':
      return <path d={`M${x} ${y - r}L${x + r} ${y + r * 0.8}L${x - r} ${y + r * 0.8}Z`} {...fill} />
    case 'diamond':
      return <path d={`M${x} ${y - r}L${x + r} ${y}L${x} ${y + r}L${x - r} ${y}Z`} {...fill} />
    case 'plus':
      return <path d={`M${x - r} ${y}H${x + r}M${x} ${y - r}V${y + r}`} {...line} />
    case 'ring':
      return <circle cx={x} cy={y} r={r * 0.75} {...line} />
    case 'cross':
      return (
        <path
          d={`M${x - r * 0.8} ${y - r * 0.8}L${x + r * 0.8} ${y + r * 0.8}M${x + r * 0.8} ${y - r * 0.8}L${x - r * 0.8} ${y + r * 0.8}`}
          {...line}
        />
      )
    case 'star': {
      const p = Array.from({ length: 10 }, (_, i) => {
        const a = (Math.PI / 5) * i - Math.PI / 2
        const d = i % 2 ? r * 0.45 : r
        return `${x + Math.cos(a) * d} ${y + Math.sin(a) * d}`
      })
      return <path d={'M' + p.join('L') + 'Z'} {...fill} />
    }
    case 'hexagon': {
      const p = Array.from({ length: 6 }, (_, i) => {
        const a = (Math.PI / 3) * i
        return `${x + Math.cos(a) * r} ${y + Math.sin(a) * r}`
      })
      return <path d={'M' + p.join('L') + 'Z'} {...fill} />
    }
    case 'bar':
      return <rect x={x - r} y={y - r * 0.45} width={r * 2} height={r * 0.9} {...fill} />
    case 'chevron':
      return (
        <path d={`M${x - r} ${y - r * 0.6}L${x} ${y + r * 0.6}L${x + r} ${y - r * 0.6}`} {...line} />
      )
  }
}

// Round bounds around the values: the axis follows the range of the data, not zero.
export function niceRange(values: number[], invert = false): [number, number] {
  if (!values.length) return [0, 1]
  let low = Math.min(...values)
  let high = Math.max(...values)
  if (low === high) {
    const pad = Math.max(1, Math.abs(low) * 0.1)
    low -= pad
    high += pad
  }
  const step = 10 ** Math.floor(Math.log10((high - low) / 2))
  low = Math.floor(low / step) * step
  high = Math.ceil(high / step) * step
  if (invert) low = Math.max(1, low)
  else if (Math.min(...values) >= 0) low = Math.max(0, low)
  return [low, high]
}

// The names at the end of the lines from top to bottom, none on top of another.
const endHeight = 14
function endsOf(lines: Line[], newest: number, y: (value: number) => number, lowest: number) {
  const ends = lines
    .flatMap((line) => {
      const value = line.values[newest]
      return value == null ? [] : [{ line, value, text: y(value) }]
    })
    .sort((a, b) => a.text - b.text)
  let least = -Infinity
  for (const end of ends) least = (end.text = Math.max(end.text, least)) + endHeight
  let most = lowest
  for (const end of ends.toReversed()) most = (end.text = Math.min(end.text, most)) - endHeight
  return ends
}
const shortened = (name: string) => (name.length > 18 ? name.slice(0, 17) + '…' : name)

export type Line = { key: string; side: Side; values: (number | null)[] }
// Where a value stops being good or becomes poor.
export type Limit = { value: number; label: string; tone: 'good' | 'bad' }

// The drawn width of an element, so the chart keeps its text at its real size.
function useWidth(initial: number) {
  const [width, setWidth] = useState(initial)
  const ref = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    const update = () => {
      const w = Math.round(node.getBoundingClientRect().width)
      if (w > 0) setWidth(w)
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return [ref, width] as const
}

// Lines over days or months with an axis scaled to the values and a hover
// reading of every line. Text keeps its size: the view box follows the drawn width.
export function LineChart({
  days,
  lines,
  format,
  dayText,
  dayHint = dayText,
  invert = false,
  log = false,
  height = 120,
  width: initial = 280,
  axis,
  ends = false,
  blank,
  label,
  limits = [],
  active,
}: {
  days: string[]
  lines: Line[]
  format: (value: number) => string
  dayText: (day: string) => string
  dayHint?: (day: string) => string
  // Positions: smaller is better and sits on top.
  invert?: boolean
  // Logarithmic axis for values of very different size, zero sits one step below the positive range.
  log?: boolean
  height?: number
  // First guess of the drawn width before it is measured.
  width?: number
  // Fixed bounds and marks, so another choice of lines never moves the scale.
  axis?: { low: number; high: number; ticks: number[] } | undefined
  // Writes the name at the end of each line. Its room is the same for every choice.
  ends?: boolean
  // Days nobody measured stand on a grey ground, so a gap in a line is not mistaken for one.
  blank?: { days: boolean[]; text: string } | undefined
  label: string
  limits?: Limit[]
  // The line that stands out while all others step back.
  active?: string | undefined
}) {
  const id = useId()
  const [at, setAt] = useState<number>()
  const [ref, width] = useWidth(initial)
  const all = lines.flatMap((l) => l.values.filter((v): v is number => v !== null))
  const useLog = log && !axis && all.some((v) => v > 0) && all.every((v) => v >= 0)
  const zero = useLog && all.includes(0)
  const positive = all.filter((v) => v > 0)
  const start = positive.length ? Math.floor(Math.log10(Math.min(...positive))) : 0
  const [low, high] = axis
    ? [axis.low, axis.high]
    : useLog
      ? [10 ** start, 10 ** Math.max(start + 1, Math.ceil(Math.log10(Math.max(...positive))))]
      : niceRange(all, invert)
  const left = Math.min(
    64,
    12 + Math.max(...(axis?.ticks ?? [low, high]).map((v) => format(v).length)) * 6.4,
  )
  const top = 10
  const bottom = 22
  const named = ends && width >= 560
  const right = named ? 132 : 10
  const n = Math.max(1, days.length - 1)
  const x = (i: number) => left + ((width - left - right) * (days.length > 1 ? i : 0.5)) / n
  const scale = (v: number) =>
    useLog
      ? v === 0
        ? 0
        : (Math.log10(v) - start + Number(zero)) / (Math.log10(high) - start + Number(zero) || 1)
      : (v - low) / (high - low || 1)
  const y = (v: number) => top + (height - top - bottom) * (invert ? scale(v) : 1 - scale(v))
  const ticks =
    axis?.ticks ??
    (useLog
      ? [
          ...(zero ? [0] : []),
          ...Array.from(
            { length: Math.round(Math.log10(high) - Math.log10(low)) + 1 },
            (_, i) => low * 10 ** i,
          ),
        ]
      : [low, low + (high - low) / 4, (low + high) / 2, low + ((high - low) * 3) / 4, high])
  const path = (values: (number | null)[]) => {
    let d = ''
    let pen = false
    values.forEach((v, i) => {
      if (v === null) {
        pen = false
        return
      }
      d += (pen ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(v).toFixed(1)
      pen = true
    })
    return d
  }
  const pick = (clientX: number, box: DOMRect) => {
    const rel = ((clientX - box.left) / box.width) * width
    setAt(
      Math.max(0, Math.min(days.length - 1, Math.round(((rel - left) / (width - left - right)) * n))),
    )
  }
  // Labels below: first, last and up to four between, never overlapping.
  const room = Math.max(1, Math.floor((width - left - right) / 90))
  const step = Math.max(1, Math.ceil(n / room))
  const marks = days.map((_, i) => i).filter((i) => i % step === 0 && n - i >= step / 2)
  if (days.length > 1) marks.push(days.length - 1)
  const ordered = [...lines].sort((a, b) => Number(a.side.own) - Number(b.side.own))
  // The best first, a missing value last.
  const worth = (line: Line) => {
    const value = at === undefined ? null : line.values[at]
    return value == null ? -Infinity : invert ? -value : value
  }
  const reading =
    at === undefined ? [] : [...lines].sort((a, b) => worth(b) - worth(a) || a.key.localeCompare(b.key))
  const newest = Math.max(-1, ...lines.map((l) => l.values.findLastIndex((v) => v !== null)))
  const half = (width - left - right) / n / 2
  return (
    <figure className="ca-chart" aria-labelledby={id} ref={ref}>
      <figcaption id={id} className="ca-hidden">
        {label}
      </figcaption>
      <svg
        className="ca-plot"
        viewBox={`0 0 ${width} ${height}`}
        width={width}
        height={height}
        role="img"
        aria-label={label}
        onPointerMove={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect())}
        onPointerLeave={() => setAt(undefined)}
      >
        {days.map((day, i) => {
          if (!blank?.days[i]) return null
          const from = Math.max(left, x(i) - half)
          const to = Math.min(width - right, x(i) + half)
          return (
            <rect
              key={day}
              className="ca-blank"
              x={from}
              y={top}
              width={to - from}
              height={height - top - bottom}
            />
          )
        })}
        {ticks.map((v) => (
          <g key={v}>
            <line x1={left} x2={width - right} y1={y(v)} y2={y(v)} className="ca-grid" />
            <text x={left - 6} y={y(v) + 3.5} className="ca-tick" textAnchor="end">
              {format(v)}
            </text>
          </g>
        ))}
        {marks.map((i) => (
          <text
            key={i}
            x={x(i)}
            y={height - 5}
            className="ca-tick"
            textAnchor={i === 0 ? 'start' : i === days.length - 1 ? 'end' : 'middle'}
          >
            {dayText(days[i]!)}
          </text>
        ))}
        {ordered.map((l) => (
          <path
            key={l.key}
            d={path(l.values)}
            className={
              'ca-line' +
              ((active ? l.key === active : l.side.own) ? ' own' : '') +
              (active && l.key !== active ? ' back' : '')
            }
            stroke={l.side.color}
          />
        ))}
        {limits
          .filter(({ value }) => value > low && value < high)
          .map(({ value, label, tone }) => (
            <g key={label} className={'ca-limit ' + tone}>
              <line x1={left} x2={width - right} y1={y(value)} y2={y(value)} />
              <text x={width - right} y={y(value) - 5} textAnchor="end">
                {label}
              </text>
            </g>
          ))}
        {ordered.flatMap((l) =>
          // A value without a neighbour has no line: its mark stands alone.
          l.values.flatMap((v, i) =>
            v === null || l.values[i - 1] != null || l.values[i + 1] != null ? (
              []
            ) : (
              <Glyph
                key={'one' + l.key + i}
                shape={l.side.shape}
                color={l.side.color}
                x={x(i)}
                y={y(v)}
                r={3.4}
              />
            ),
          ),
        )}
        {named &&
          endsOf(ordered, newest, y, height - bottom).map(({ line, value, text }) => (
            <g key={'end' + line.key} aria-hidden="true">
              <Glyph
                shape={line.side.shape}
                color={line.side.color}
                x={x(newest)}
                y={y(value)}
                r={3.4}
              />
              <text x={x(newest) + 10} y={text + 4} className={'ca-end' + (line.side.own ? ' own' : '')}>
                {shortened(shortHost(line.side.host))}
              </text>
            </g>
          ))}
        {at !== undefined && (
          <line x1={x(at)} x2={x(at)} y1={top} y2={height - bottom} className="ca-cursor" />
        )}
        {at !== undefined &&
          ordered.map((l) => {
            const v = l.values[at]
            return v == null ? null : (
              <Glyph
                key={l.key}
                shape={l.side.shape}
                color={l.side.color}
                x={x(at)}
                y={y(v)}
                r={l.side.own ? 4.2 : 3.4}
              />
            )
          })}
      </svg>
      {at !== undefined && days[at] && (
        <div className={'ca-tip ' + (x(at) > width / 2 ? 'start' : 'end')} role="status">
          <b>{dayHint(days[at])}</b>
          {blank?.days[at] && <span>{blank.text}</span>}
          {!blank?.days[at] &&
            reading.map((l) => (
              <span key={l.key} className={l.side.own ? 'own' : undefined}>
                <Mark side={l.side} />
                <bdi>{shortHost(l.side.host)}</bdi>
                <b>{l.values[at] == null ? '–' : format(l.values[at])}</b>
              </span>
            ))}
        </div>
      )}
    </figure>
  )
}

// One value and its bar right below, the bar scaled to the largest value of the column.
export function ValueBar({
  value,
  max,
  side,
  text,
  invert = false,
}: {
  value: number | null | undefined
  max: number
  side: Side
  text: ReactNode
  // For positions: a smaller value fills more.
  invert?: boolean
}) {
  const share =
    value == null || !max
      ? 0
      : invert
        ? Math.max(0.04, (101 - value) / 100)
        : Math.max(0.02, value / max)
  return (
    <span className="ca-value">
      <span className="ca-num">{text}</span>
      <Meter parts={[{ share, color: side.color }]} />
    </span>
  )
}

// A thin bar of one or more parts, as SVG so every width and colour stays an attribute.
export function Meter({
  parts,
  flip = false,
  className = '',
}: {
  parts: { share: number; color?: string; className?: string }[]
  // Grows from the right, for the left side of a comparison.
  flip?: boolean
  className?: string
}) {
  let x = 0
  return (
    <svg
      className={'ca-meter ' + (flip ? 'flip ' : '') + className}
      viewBox="0 0 100 4"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <rect className="ca-meter-track" width="100" height="4" />
      {parts.map((part, i) => {
        const w = Math.max(0, Math.min(100 - x, part.share * 100))
        const rect = (
          <rect key={i} x={x} width={w} height="4" fill={part.color} className={part.className} />
        )
        x += w
        return w > 0 ? rect : null
      })}
    </svg>
  )
}

// A small trend line of one domain for a table row, without axes.
export function Sparkline({
  values,
  side,
  invert = false,
  label,
}: {
  values: (number | null)[]
  side: Side
  invert?: boolean
  label: string
}) {
  const width = 72
  const height = 22
  const known = values.filter((v): v is number => v !== null)
  if (known.length < 2) return <span className="ca-spark empty" aria-hidden="true" />
  const low = Math.min(...known)
  const high = Math.max(...known)
  const n = Math.max(1, values.length - 1)
  const x = (i: number) => 2 + ((width - 6) * i) / n
  const y = (v: number) => {
    const share = (v - low) / (high - low || 1)
    return 3 + (height - 6) * (invert ? share : 1 - share)
  }
  let d = ''
  let pen = false
  let last: [number, number] | undefined
  values.forEach((v, i) => {
    if (v === null) {
      pen = false
      return
    }
    d += (pen ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(v).toFixed(1)
    pen = true
    last = [x(i), y(v)]
  })
  return (
    <svg className="ca-spark" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label}>
      <path d={d} className={'ca-line' + (side.own ? ' own' : '')} stroke={side.color} />
      {last && <circle cx={last[0]} cy={last[1]} r={2.2} fill={side.color} />}
    </svg>
  )
}

// Change within the period: arrow, sign and the good or bad tone.
export function Delta({
  value,
  text,
  invert = false,
}: {
  value: number | null | undefined
  text: string
  // For positions: a falling number is an improvement.
  invert?: boolean
}) {
  if (value == null) return <span className="ca-delta flat">–</span>
  const good = invert ? value < 0 : value > 0
  const tone = value === 0 ? 'flat' : good ? 'up' : 'down'
  return (
    <span className={'ca-delta ' + tone}>
      {value !== 0 && <span aria-hidden="true">{good ? '▲' : '▼'}</span>}
      {text}
    </span>
  )
}
