import { useId, useState, type ReactNode } from 'react'
import { Button, ChartFrame, Placed, Share } from '@crawlfoundry/ui'
import { useWidth } from './backlinks-charts.tsx'
import { niceRange } from './competitors-chart.tsx'
import { OpenList } from './keyword-window.tsx'

// Charts of the domain overview. Every chart fills the height its card leaves,
// keeps its text at the drawn size, scales its axis to the values and reads all
// series of the hovered spot in one shared tooltip.

export type Plot = {
  key: string
  label: string
  color: string
  values: (number | null)[]
  dashed?: boolean
  area?: boolean
  bar?: boolean
  // Bars only: striped, for the second half of a pair in one colour.
  hatched?: boolean | undefined
  // Bars only: a colour by value, such as red below zero.
  colorOf?: (value: number) => string
}

function ticksOf(low: number, high: number, count = 4) {
  return Array.from({ length: count + 1 }, (_, i) => low + ((high - low) * i) / count)
}
// For columns on both sides of zero: even steps, one of them at zero.
function aroundZero(values: number[]) {
  const [most, least] = [Math.max(0, ...values), Math.max(0, ...values.map((v) => -v))]
  for (let size = 1; ; size *= 10)
    for (const step of [size, 2 * size, 5 * size]) {
      const [up, down] = [Math.ceil(most / step) || 1, Math.ceil(least / step)]
      if (up + down <= 5) return { low: 0 - down * step, high: up * step, count: up + down }
    }
}
function marksOf(n: number, width: number) {
  const room = Math.max(1, Math.floor(width / 80))
  const step = Math.max(1, Math.ceil(n / room))
  const marks: number[] = []
  for (let i = 0; i < n; i += step) if (n - 1 - i >= step / 2 || i === 0) marks.push(i)
  if (n > 1 && marks.at(-1) !== n - 1) marks.push(n - 1)
  return marks
}

function Tip({
  x,
  width,
  title,
  rows,
  note,
}: {
  x: number
  width: number
  title: string
  rows: TipRow[]
  note?: string | undefined
}) {
  return (
    <Placed
      x={width ? x / width : 0}
      y={0}
      className={'dv-tip ' + (x > width / 2 ? 'left' : 'right')}
      role="status"
    >
      <b>{title}</b>
      {rows.map((row) => (
        <span key={row.label}>
          {row.color && <Swatch color={row.color} hatched={row.hatched} />}
          {row.label}
          <b>{row.text}</b>
        </span>
      ))}
      {note && <small>{note}</small>}
    </Placed>
  )
}
export type TipRow = {
  label: string
  text: string
  color?: string | undefined
  hatched?: boolean | undefined
}

// Columns on top of each other: gains rise from zero, losses hang below it.
function piles(bars: Plot[]) {
  const sums = { up: [] as number[], down: [] as number[] }
  return bars.map(({ values }) =>
    values.map((v, i) => {
      if (v === null) return null
      const side = sums[v < 0 ? 'down' : 'up']
      const from = side[i] ?? 0
      side[i] = from + v
      return { from, to: from + v }
    }),
  )
}
function Stripes({ id, color }: { id: string; color: string }) {
  return (
    <pattern id={id} width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <rect width="4" height="4" fill={color} opacity="0.3" />
      <rect width="2" height="4" fill={color} />
    </pattern>
  )
}
function Piled({
  bars,
  spans,
  x,
  y,
  width,
  at,
}: {
  bars: Plot[]
  spans: ReturnType<typeof piles>
  x: (i: number) => number
  y: (v: number) => number
  width: number
  at: number | undefined
}) {
  const id = useId()
  return bars.map((p, k) => (
    <g key={p.key}>
      {p.hatched && <Stripes id={id + p.key} color={p.color} />}
      {spans[k]!.map((span, i) =>
        span && span.from !== span.to ? (
          <rect
            key={i}
            x={x(i) - width / 2}
            y={Math.min(y(span.from), y(span.to)) + 0.5}
            width={width}
            height={Math.max(1, Math.abs(y(span.to) - y(span.from)) - 1)}
            rx={1.5}
            fill={p.hatched ? `url(#${id + p.key})` : p.color}
            opacity={at === undefined || at === i ? 1 : 0.55}
          />
        ) : null,
      )}
    </g>
  ))
}

// Lines, areas and columns over days or months with one shared reading.
export function TimeChart({
  days,
  plots,
  format,
  dayText,
  label,
  height = 180,
  zero = false,
  stacked = false,
  piled = false,
  note,
}: {
  // A remark for the tooltip, such as monthly points in a short period.
  note?: string | undefined
  days: string[]
  plots: Plot[]
  format: (value: number) => string
  dayText: (day: string, long?: boolean) => string
  label: string
  height?: number
  // Columns and signed values need zero on the axis.
  zero?: boolean
  // Stacked areas: each plot lies on the ones before.
  stacked?: boolean
  // One column per day with all bars on top of each other, losses below zero.
  piled?: boolean
}) {
  const id = useId()
  const { ref, width, height: room } = useWidth<HTMLDivElement>(480)
  const h = Math.max(height, room)
  const [at, setAt] = useState<number>()
  const sums = stacked ? days.map((_, i) => plots.reduce((s, p) => s + (p.values[i] ?? 0), 0)) : []
  const bars = plots.filter((p) => p.bar)
  const spans = piled ? piles(bars) : undefined
  const all = spans
    ? spans.flat().flatMap((span) => (span ? [span.to] : []))
    : stacked
      ? sums
      : plots.flatMap((p) => p.values.filter((v): v is number => v !== null))
  const values = zero || plots.some((p) => p.bar) || stacked ? [...all, 0] : all
  const [from, to] = niceRange(values.length ? values : [0, 1])
  const { low, high, count } = piled ? aroundZero(all) : { low: from, high: to, count: 4 }
  const left = Math.min(70, 14 + Math.max(...[low, high].map((v) => format(v).length)) * 6.2)
  const top = 8
  const bottom = 22
  const right = 8
  const n = days.length
  const slot = (width - left - right) / Math.max(1, n)
  const x = (i: number) =>
    bars.length
      ? left + slot * (i + 0.5)
      : left + ((width - left - right) * (n > 1 ? i : 0.5)) / Math.max(1, n - 1)
  const y = (v: number) => top + (h - top - bottom) * (1 - (v - low) / (high - low || 1))
  const path = (vals: (number | null)[]) => {
    let d = ''
    let pen = false
    vals.forEach((v, i) => {
      if (v === null) return void (pen = false)
      d += (pen ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(v).toFixed(1)
      pen = true
    })
    return d
  }
  const area = (vals: (number | null)[], base?: (number | null)[]) => {
    const known = vals.flatMap((v, i) => (v === null ? [] : [i]))
    if (known.length < 2) return ''
    const upper = known.map((i) => `${x(i).toFixed(1)} ${y(vals[i]!).toFixed(1)}`)
    const lower = [...known]
      .reverse()
      .map((i) => `${x(i).toFixed(1)} ${y(base?.[i] ?? Math.max(low, 0)).toFixed(1)}`)
    return 'M' + upper.join('L') + 'L' + lower.join('L') + 'Z'
  }
  const cumulative: (number | null)[][] = []
  if (stacked)
    plots.forEach((p, k) =>
      cumulative.push(p.values.map((v, i) => (v === null ? null : (cumulative[k - 1]?.[i] ?? 0) + v))),
    )
  const pick = (clientX: number, box: DOMRect) => {
    const rel = ((clientX - box.left) / box.width) * width
    const i = bars.length
      ? Math.floor((rel - left) / slot)
      : Math.round(((rel - left) / (width - left - right)) * Math.max(1, n - 1))
    setAt(Math.max(0, Math.min(n - 1, i)))
  }
  const barWidth = Math.max(2, Math.min(28, (slot * 0.7) / Math.max(1, bars.length)))
  return (
    <ChartFrame className="dv-fig" ref={ref} minHeight={height}>
      <svg
        viewBox={`0 0 ${width} ${h}`}
        width={width}
        height={h}
        role="img"
        aria-labelledby={id}
        onPointerMove={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect())}
        onPointerLeave={() => setAt(undefined)}
      >
        <title id={id}>{label}</title>
        {ticksOf(low, high, count).map((v) => (
          <g key={v}>
            <line className="dv-grid" x1={left} x2={width - right} y1={y(v)} y2={y(v)} />
            <text className="dv-tick" x={left - 6} y={y(v) + 3.5} textAnchor="end">
              {format(v)}
            </text>
          </g>
        ))}
        {marksOf(n, width - left - right).map((i) => (
          <text
            key={i}
            className="dv-tick"
            x={x(i)}
            y={h - 6}
            textAnchor={bars.length ? 'middle' : i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}
          >
            {dayText(days[i]!)}
          </text>
        ))}
        {spans && (
          <Piled
            {...{ bars, spans, x, y, at }}
            width={Math.max(3, Math.min(22, Math.round(slot * 0.66)))}
          />
        )}
        {(spans ? [] : bars).map((p, k) =>
          p.values.map((v, i) =>
            v === null ? null : (
              <rect
                key={p.key + i}
                x={x(i) - (barWidth * bars.length) / 2 + k * barWidth}
                y={Math.min(y(v), y(Math.max(low, 0)))}
                width={barWidth - 1}
                height={Math.max(1, Math.abs(y(v) - y(Math.max(low, 0))))}
                rx={2}
                fill={p.colorOf ? p.colorOf(v) : p.color}
                opacity={at === undefined || at === i ? 1 : 0.55}
              />
            ),
          ),
        )}
        {plots.map((p, k) =>
          p.bar ? null : stacked ? (
            <path
              key={p.key}
              d={area(cumulative[k]!, cumulative[k - 1])}
              fill={p.color}
              opacity={0.85}
            />
          ) : (
            <g key={p.key}>
              {p.area && <path d={area(p.values)} fill={p.color} className="dv-area" />}
              <path
                d={path(p.values)}
                className={'dv-line' + (p.dashed ? ' dashed' : '')}
                stroke={p.color}
              />
            </g>
          ),
        )}
        {at !== undefined && (
          <line className="dv-cursor" x1={x(at)} x2={x(at)} y1={top} y2={h - bottom} />
        )}
        {at !== undefined &&
          !stacked &&
          plots.map((p) => {
            const v = p.values[at]
            return p.bar || v == null ? null : (
              <circle key={p.key} cx={x(at)} cy={y(v)} r={3.5} fill={p.color} className="dv-dot" />
            )
          })}
      </svg>
      {at !== undefined && days[at] && (
        <Tip
          x={x(at)}
          width={width}
          title={dayText(days[at], true)}
          note={note}
          rows={[...plots].reverse().map((p) => ({
            label: p.label,
            color: p.color,
            hatched: p.hatched,
            text: p.values[at] == null ? '–' : format(p.values[at]),
          }))}
        />
      )}
    </ChartFrame>
  )
}

// Columns of categories with their value on top.
export function Columns({
  items,
  format,
  label,
  height = 150,
}: {
  // `open` shows the list behind the column.
  items: {
    label: string
    value: number
    color: string
    tip?: string
    open?: (() => void) | undefined
  }[]
  format: (value: number) => string
  label: string
  height?: number
}) {
  const id = useId()
  const { ref, width, height: room } = useWidth<HTMLDivElement>(320)
  const h = Math.max(height, room)
  const [at, setAt] = useState<number>()
  const max = Math.max(1, ...items.map((i) => i.value))
  const [, high] = niceRange([0, max])
  const top = 16
  const bottom = 20
  const left = 4
  const slot = (width - left * 2) / Math.max(1, items.length)
  const bar = Math.min(48, slot * 0.66)
  const y = (v: number) => top + (h - top - bottom) * (1 - v / (high || 1))
  return (
    <ChartFrame className="dv-fig kw-columns" ref={ref} minHeight={height}>
      <svg
        viewBox={`0 0 ${width} ${h}`}
        width={width}
        height={h}
        role="img"
        aria-labelledby={id}
        onPointerLeave={() => setAt(undefined)}
      >
        <title id={id}>{label}</title>
        <line className="dv-grid" x1={left} x2={width - left} y1={y(0)} y2={y(0)} />
        {items.map((item, i) => {
          const cx = left + slot * (i + 0.5)
          return (
            <g key={item.label} onPointerEnter={() => setAt(i)}>
              <rect
                x={cx - slot / 2}
                y={top}
                width={slot}
                height={h - top - bottom}
                fill="transparent"
              />
              <rect
                x={cx - bar / 2}
                y={y(item.value)}
                width={bar}
                height={Math.max(item.value > 0 ? 2 : 0, y(0) - y(item.value))}
                rx={3}
                fill={item.color}
                opacity={at === undefined || at === i ? 1 : 0.6}
              />
              <text className="dv-value" x={cx} y={y(item.value) - 4} textAnchor="middle">
                {format(item.value)}
              </text>
              <text className="dv-tick" x={cx} y={h - 5} textAnchor="middle">
                {item.label}
              </text>
            </g>
          )
        })}
      </svg>
      {items.some((item) => item.open) && (
        <div className="kw-column-hits">
          {items.map((item, i) =>
            item.open ? (
              <Button
                key={item.label}
                variant="ghost"
                aria-label={[item.label, item.tip, format(item.value)].filter(Boolean).join(' · ')}
                onPointerEnter={() => setAt(i)}
                onPointerLeave={() => setAt(undefined)}
                onClick={item.open}
              />
            ) : (
              <span key={item.label} />
            ),
          )}
        </div>
      )}
      {at !== undefined && items[at]?.tip && (
        <Tip
          x={left + slot * (at + 0.5)}
          width={width}
          title={items[at].label}
          rows={[{ label: items[at].tip, text: format(items[at].value), color: items[at].color }]}
        />
      )}
    </ChartFrame>
  )
}

// Steps of 1, 2 and 5 inside a logarithmic range, at most about six.
function logTicks(a: number, b: number) {
  const out: number[] = []
  for (let e = Math.floor(Math.log10(a)); e <= Math.ceil(Math.log10(b)); e++)
    for (const m of [1, 2, 5]) {
      const v = m * 10 ** e
      if (v >= a && v <= b) out.push(v)
    }
  const step = Math.max(1, Math.ceil(out.length / 6))
  return out.filter((_, i) => i % step === 0)
}

// Bubbles on two axes, optionally logarithmic, with shaded zones on x.
export type Dot = {
  key: string
  x: number
  y: number
  r: number
  color: string
  label?: string | undefined
  self?: boolean
  tip: TipRow[]
  title: string
}
export function Scatter({
  dots,
  logX = false,
  logY = false,
  invertX = false,
  xRange,
  zones = [],
  xLabel,
  yLabel,
  format,
  formatX = format,
  label,
  height = 240,
  select,
}: {
  dots: Dot[]
  logX?: boolean
  logY?: boolean
  invertX?: boolean
  xRange?: [number, number]
  zones?: { from: number; to: number; color: string; label: string }[]
  xLabel: string
  yLabel: string
  format: (value: number) => string
  formatX?: (value: number) => string
  label: string
  height?: number
  select?: (key: string) => void
}) {
  const id = useId()
  const { ref, width, height: room } = useWidth<HTMLDivElement>(480)
  const h = Math.max(height, room)
  const [at, setAt] = useState<string>()
  const xs = dots.map((d) => d.x)
  const ys = dots.map((d) => d.y)
  const bounds = (values: number[], log: boolean): [number, number] => {
    const positive = values.filter((v) => v > 0)
    // A logarithmic axis keeps a little room around the values, not whole decades.
    if (log && positive.length) return [Math.min(...positive) / 1.8, Math.max(...positive) * 1.8]
    return niceRange(values.length ? values : [0, 1])
  }
  const [x0, x1] = xRange ?? bounds(xs, logX)
  const [y0, y1] = bounds(ys, logY)
  const left = Math.min(64, 16 + Math.max(format(y0).length, format(y1).length) * 6.2)
  const top = 24
  const bottom = 34
  const right = 14
  const scale = (v: number, a: number, b: number, log: boolean) =>
    log
      ? (Math.log10(Math.max(v, a)) - Math.log10(a)) / (Math.log10(b) - Math.log10(a) || 1)
      : (v - a) / (b - a || 1)
  const x = (v: number) => {
    const s = scale(v, x0, x1, logX)
    return left + (width - left - right) * (invertX ? 1 - s : s)
  }
  const y = (v: number) => top + (h - top - bottom) * (1 - scale(v, y0, y1, logY))
  const ticks = (a: number, b: number, log: boolean) => (log ? logTicks(a, b) : ticksOf(a, b))
  const hovered = dots.find((d) => d.key === at)
  const ordered = [...dots].sort((a, b) => b.r - a.r)
  return (
    <ChartFrame className="dv-fig" ref={ref} minHeight={height}>
      <svg viewBox={`0 0 ${width} ${h}`} width={width} height={h} role="img" aria-labelledby={id}>
        <title id={id}>{label}</title>
        {zones.map((z) => {
          const a = x(z.from)
          const b = x(z.to)
          return (
            <g key={z.label}>
              <rect
                x={Math.min(a, b)}
                y={top}
                width={Math.abs(b - a)}
                height={h - top - bottom}
                fill={z.color}
                className="dv-zone"
              />
            </g>
          )
        })}
        {ticks(y0, y1, logY).map((v) => (
          <g key={'y' + v}>
            <line className="dv-grid" x1={left} x2={width - right} y1={y(v)} y2={y(v)} />
            <text className="dv-tick" x={left - 6} y={y(v) + 3.5} textAnchor="end">
              {format(v)}
            </text>
          </g>
        ))}
        {ticks(x0, x1, logX).map((v) => (
          <text key={'x' + v} className="dv-tick" x={x(v)} y={h - 20} textAnchor="middle">
            {formatX(v)}
          </text>
        ))}
        <text className="dv-axis" x={(left + width - right) / 2} y={h - 4} textAnchor="middle">
          {xLabel}
        </text>
        <text className="dv-axis" x={4} y={12} textAnchor="start">
          {yLabel}
        </text>
        {ordered.map((d) => (
          <g key={d.key}>
            <circle
              cx={x(d.x)}
              cy={y(d.y)}
              r={d.r}
              fill={d.color}
              className={'dv-bubble' + (d.self ? ' self' : '') + (at === d.key ? ' on' : '')}
              stroke={d.color}
              tabIndex={select ? 0 : undefined}
              role={select ? 'button' : undefined}
              aria-label={d.title}
              onPointerEnter={() => setAt(d.key)}
              onPointerLeave={() => setAt(undefined)}
              onFocus={() => setAt(d.key)}
              onBlur={() => setAt(undefined)}
              onClick={select ? () => select(d.key) : undefined}
              onKeyDown={(event) => {
                if (!select || (event.key !== 'Enter' && event.key !== ' ')) return
                event.preventDefault()
                select(d.key)
              }}
            />
            {d.label && (
              <text
                className={'dv-bubble-label' + (d.self ? ' self' : '')}
                x={x(d.x) + d.r + 4}
                y={y(d.y) + 4}
              >
                {d.label}
              </text>
            )}
          </g>
        ))}
      </svg>
      {hovered && <Tip x={x(hovered.x)} width={width} title={hovered.title} rows={hovered.tip} />}
    </ChartFrame>
  )
}

// Rows of a label, a bar and figures. The bar scales to the largest value.
export type ListRow = {
  key: string
  label: ReactNode
  value: number
  text: string
  sub?: ReactNode
  // The same count of another supplier, as a thinner pair of bars.
  second?: number | undefined
  color?: string | undefined
  tone?: string | undefined
  title?: string | undefined
  // Shows the list behind the row, then the whole row is its button.
  open?: (() => void) | undefined
}
// `slots` keeps room for that many rows, so a switch never moves the card.
export function BarList({ rows, max, slots = 0 }: { rows: ListRow[]; max?: number; slots?: number }) {
  const top = max ?? Math.max(1, ...rows.flatMap((r) => [r.value, r.second ?? 0]))
  const share = (value: number) => Math.max(value > 0 ? 1.5 : 0, Math.min(100, (value / top) * 100))
  return (
    <ul className="dv-bars">
      {rows.map((row) => (
        <li key={row.key} title={row.title} className={row.open && 'kw-row'}>
          <span className="dv-bars-label">
            {row.open ? (
              <OpenList cover open={row.open}>
                {row.label}
              </OpenList>
            ) : (
              row.label
            )}
          </span>
          {row.second === undefined ? (
            <svg className="dv-meter" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true">
              <rect className="dv-meter-track" width="100" height="6" rx="3" />
              <rect width={share(row.value)} height="6" rx="3" fill={row.color ?? 'var(--viz-info)'} />
            </svg>
          ) : (
            <svg
              className="dv-meter two"
              viewBox="0 0 100 15"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <rect width={share(row.value)} height="6" rx="1" fill="var(--viz-info)" />
              <rect y="9" width={share(row.second)} height="6" rx="1" fill="var(--viz-domain-5)" />
            </svg>
          )}
          <b className={'dv-num ' + (row.tone ?? '')}>{row.text}</b>
          {row.sub !== undefined && <span className="dv-bars-sub">{row.sub}</span>}
        </li>
      ))}
      {Array.from({ length: Math.max(0, slots - rows.length) }, (_, i) => (
        <li key={'empty' + i} className="dv-bars-empty" aria-hidden="true" />
      ))}
    </ul>
  )
}

// One bar of parts, each a share of the whole.
export function Stack({
  parts,
  label,
}: {
  parts: { key: string; value: number; color: string; title: string }[]
  label: string
}) {
  const total = parts.reduce((s, p) => s + p.value, 0)
  const shown = parts.filter((p) => p.value > 0)
  // A small gap between parts, taken from the width they share.
  const room = 100 - Math.max(0, shown.length - 1) * 0.6
  let x = 0
  return (
    <svg
      className="dv-stack"
      viewBox="0 0 100 10"
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
    >
      {shown.map((p) => {
        const w = Math.max(0.8, (p.value / (total || 1)) * room)
        const rect = (
          <rect key={p.key} x={x} width={w} height="10" fill={p.color}>
            <title>{p.title}</title>
          </rect>
        )
        x += w + 0.6
        return rect
      })}
    </svg>
  )
}

// A score from 0 to 100 as a ring with the number in its tone.
export function Ring({ value, tone, title }: { value: number | null; tone: string; title: string }) {
  const r = 26
  const c = 2 * Math.PI * r
  return (
    <svg className={'dv-ring ' + tone} viewBox="0 0 64 64" role="img" aria-label={title}>
      <title>{title}</title>
      <circle cx="32" cy="32" r={r} className="dv-ring-track" />
      {value !== null && (
        <circle
          cx="32"
          cy="32"
          r={r}
          className="dv-ring-value"
          strokeDasharray={`${(c * value) / 100} ${c}`}
          transform="rotate(-90 32 32)"
        />
      )}
      <text x="32" y="38" textAnchor="middle">
        {value ?? '–'}
      </text>
    </svg>
  )
}

// `second` is the course of another supplier at the same points, dashed on the same scale.
export function Spark({
  values,
  color,
  second = [],
}: {
  values: (number | null)[]
  color: string
  second?: (number | null)[] | undefined
}) {
  const own = values.filter((v): v is number => v !== null)
  if (own.length < 2) return <span className="dv-spark" aria-hidden="true" />
  const known = [...own, ...second.filter((v): v is number => v !== null)]
  const w = 92
  const h = 32
  const lo = Math.min(...known)
  const hi = Math.max(...known)
  const n = values.length - 1
  const points = (list: (number | null)[]) =>
    list.flatMap((v, i) =>
      v === null
        ? []
        : [[2 + ((w - 6) * i) / n, 3 + (h - 6) * (1 - (v - lo) / (hi - lo || 1))] as const],
    )
  const line = (list: ReturnType<typeof points>) =>
    'M' + list.map(([px, py]) => px.toFixed(1) + ' ' + py.toFixed(1)).join('L')
  const pts = points(values)
  const other = points(second)
  const d = line(pts)
  const last = pts.at(-1)!
  return (
    <svg className="dv-spark" viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      <path
        d={d + `L${last[0].toFixed(1)} ${h}L${pts[0]![0].toFixed(1)} ${h}Z`}
        fill={color}
        className="dv-area"
      />
      <path d={d} stroke={color} className="dv-line" />
      {other.length > 1 && (
        <path d={line(other)} stroke="var(--viz-domain-5)" className="dv-line dashed" />
      )}
      <circle cx={last[0]} cy={last[1]} r={2.4} fill={color} />
    </svg>
  )
}

// Values of the field on one axis: the domain marked, the median as a tick.
export function Strip({
  values,
  median,
  log = true,
  title,
}: {
  values: { domain: string; self: boolean; value: number }[]
  median: number | null
  log?: boolean
  title: string
}) {
  const positive = values.map((v) => v.value).filter((v) => v > 0)
  if (!values.length) return null
  const lo = log && positive.length ? Math.min(...positive) : Math.min(...values.map((v) => v.value))
  const hi = Math.max(...values.map((v) => v.value), lo + 1)
  const at = (v: number) =>
    4 +
    92 *
      (log && v > 0 && lo > 0
        ? (Math.log10(v) - Math.log10(lo)) / (Math.log10(hi) - Math.log10(lo) || 1)
        : (v - lo) / (hi - lo || 1))
  return (
    <svg
      className="dv-strip"
      viewBox="0 0 100 16"
      preserveAspectRatio="none"
      role="img"
      aria-label={title}
    >
      <line x1="2" x2="98" y1="8" y2="8" className="dv-strip-line" />
      {median !== null && (
        <line x1={at(median)} x2={at(median)} y1="2" y2="14" className="dv-strip-median" />
      )}
      {values
        .filter((v) => !v.self)
        .map((v) => (
          <circle key={v.domain} cx={at(v.value)} cy="8" r="2.6" className="dv-strip-dot" />
        ))}
      {values
        .filter((v) => v.self)
        .map((v) => (
          <circle key={v.domain} cx={at(v.value)} cy="8" r="3.8" className="dv-strip-self" />
        ))}
    </svg>
  )
}

// Gained to the right, lost to the left, around a common middle.
export function Diverge({ lost, gained, max }: { lost: number; gained: number; max: number }) {
  const w = (v: number) => (max ? Math.max(v > 0 ? 1.5 : 0, (v / max) * 49) : 0)
  return (
    <svg className="dv-diverge" viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true">
      <rect className="dv-meter-track" width="100" height="10" rx="2" />
      <rect x={49.5 - w(lost)} width={w(lost)} height="10" rx="2" fill="var(--viz-down)" />
      <rect x="50.5" width={w(gained)} height="10" rx="2" fill="var(--viz-up)" />
    </svg>
  )
}

// A colour mark for legends and labels. Dashed marks a line of estimates.
export function Swatch({
  color,
  dashed = false,
  hatched = false,
}: {
  color: string
  dashed?: boolean | undefined
  hatched?: boolean | undefined
}) {
  const id = useId()
  return (
    <svg className={'dv-swatch' + (dashed ? ' line' : '')} viewBox="0 0 12 12" aria-hidden="true">
      {dashed ? (
        <line x1="0" x2="12" y1="6" y2="6" stroke={color} strokeWidth="2.4" strokeDasharray="3 2" />
      ) : (
        <>
          {hatched && <Stripes id={id} color={color} />}
          <rect x="1" y="1" width="10" height="10" rx="3" fill={hatched ? `url(#${id})` : color} />
        </>
      )}
    </svg>
  )
}

// A thin bar behind a number in a table cell.
export function CellBar({ share, text }: { share: number; text: string }) {
  return (
    <span className="dv-cellbar">
      <Share value={share * 100} className="dv-cellbar-fill" />
      {text}
    </span>
  )
}

// Placeholder columns of a block without data.
export function Ghost({ heights, wide = false }: { heights: number[]; wide?: boolean }) {
  return (
    <span className={'dv-ghost' + (wide ? ' wide' : '')} aria-hidden="true">
      {heights.map((h, i) => (
        <Share key={i} value={h} size="height" />
      ))}
    </span>
  )
}
