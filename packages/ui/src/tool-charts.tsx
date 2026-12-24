import { useState } from 'react'
import { Dot, Tap } from './tool-parts.tsx'

export function Spark({ values, label }: { values: number[]; label: string }) {
  if (values.length < 2) return null
  const top = Math.max(...values)
  const low = Math.min(...values, top * 0.6)
  const points = values
    .map(
      (value, i) =>
        `${(90 * i) / (values.length - 1)} ${(32 - (28 * (value - low)) / (top - low || 1)).toFixed(1)}`,
    )
    .join('L')
  return (
    <svg
      className="tl-spark"
      viewBox="0 0 90 34"
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
    >
      <path className="area" d={`M${points}L90 34L0 34Z`} />
      <path className="line" d={'M' + points} vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

export type PlaceColumn = { label: string; weight: number }
export type PlaceRow = { name: string; own: boolean; places: number[]; end: string }
// Which website takes which place in which answer. Columns are answers, the bar
// above shows how much each one weighs.
export function PlaceGrid({
  columns,
  rows,
  head,
  end,
  endHint,
  at,
  start,
  cell,
  go,
  hover,
}: {
  columns: PlaceColumn[]
  rows: PlaceRow[]
  head: string
  end: string
  endHint: string
  // Positions count over all pages, `start` is the first column shown here.
  at: number
  start: number
  cell: (row: string, column: string, place: number) => string
  go: (at: number) => void
  hover: (at: number | null) => void
}) {
  const pick = (i: number) => ({
    on: start + i === at,
    onMouseEnter: () => hover(start + i),
    onClick: () => go(start + i),
  })
  return (
    <div className="tl-wide" onMouseLeave={() => hover(null)}>
      <div
        className="tc-map"
        style={{
          gridTemplateColumns: `minmax(9.5rem,1.4fr) repeat(${columns.length},minmax(0,1fr)) 5.4rem`,
        }}
      >
        <span className="head">{head}</span>
        {columns.map((column, i) => (
          <Tap key={i} className="column" aria-label={column.label} {...pick(i)}>
            <i style={{ height: 6 + 38 * Math.sqrt(column.weight) }} />
          </Tap>
        ))}
        <span className="head end" title={endHint}>
          {end}
        </span>
        {rows.flatMap((row) => [
          <span key={row.name} className={'name' + (row.own ? ' own' : '')}>
            <Dot name={row.name} own={row.own} />
            <bdi>{row.name}</bdi>
          </span>,
          ...columns.map((column, i) => {
            const place = row.places[start + i] ?? 0
            return (
              <Tap
                key={row.name + i}
                tabIndex={-1}
                className={'cell' + (place ? ' p' + Math.min(place, 4) : '') + (row.own ? ' own' : '')}
                aria-label={cell(row.name, column.label, place)}
                {...pick(i)}
              >
                {place || ''}
              </Tap>
            )
          }),
          <strong key={row.name + '%'} className="end">
            {row.end}
          </strong>,
        ])}
      </div>
    </div>
  )
}

const height = 170
// A single line over months with the value under the pointer.
export function Course({
  label,
  points,
  number,
}: {
  label: string
  points: { label: string; value: number }[]
  number: (value: number) => string
}) {
  const [hover, setHover] = useState<number | null>(null)
  const last = points.length - 1
  if (last < 1) return null
  const peak = Math.max(1, ...points.map((point) => point.value))
  const step = 10 ** Math.floor(Math.log10(peak)) / 2
  const top = Math.max(4, Math.ceil(peak / step) * step)
  const x = (i: number) => (640 * i) / last
  const y = (value: number) => height - 12 - ((height - 34) * value) / top
  const line = points.map((point, i) => `${x(i)} ${y(point.value)}`).join('L')
  const at = Math.min(hover ?? last, last)
  const left = (100 * at) / last
  const name = (i: number) => points[i]!.label + ' ' + number(points[i]!.value)
  return (
    <div
      className="tk-course"
      onPointerLeave={() => setHover(null)}
      onPointerMove={(event) => {
        const box = event.currentTarget.getBoundingClientRect()
        setHover(
          Math.max(0, Math.min(last, Math.round((last * (event.clientX - box.left)) / box.width))),
        )
      }}
    >
      <svg
        viewBox={`0 0 640 ${height}`}
        preserveAspectRatio="none"
        height={height}
        role="img"
        aria-label={`${label}: ${name(0)}, ${name(last)}`}
      >
        {[0, top / 2, top].map((value) => (
          <line
            key={value}
            x1="0"
            x2="640"
            y1={y(value)}
            y2={y(value)}
            vectorEffect="non-scaling-stroke"
          />
        ))}
        <path className="area" d={`M${line}L640 ${y(0)}L0 ${y(0)}Z`} />
        <path className="line" d={'M' + line} vectorEffect="non-scaling-stroke" />
      </svg>
      {[top / 2, top].map((value) => (
        <span key={value} className="scale" style={{ top: y(value) }}>
          {number(value)}
        </span>
      ))}
      <span className="point" style={{ left: left + '%', top: y(points[at]!.value) }} />
      {hover !== null && (
        <span className="tip" style={{ left: Math.min(86, Math.max(14, left)) + '%' }}>
          <strong>{number(points[at]!.value)}</strong> {points[at]!.label}
        </span>
      )}
      <div className="axis">
        <span>{points[0]!.label}</span>
        <span>{points[last]!.label}</span>
      </div>
    </div>
  )
}

export function StepBars({
  axis,
  hint,
  steps,
}: {
  axis: string
  hint: string
  steps: { label: string; value: number; text: string; good: boolean }[]
}) {
  const top = Math.max(1, ...steps.map((step) => step.value))
  return (
    <div>
      <div className="tk-steps">
        {steps.map((step) => (
          <div key={step.label}>
            <b>{step.text}</b>
            <i className={step.good ? 'good' : ''} style={{ height: 4 + (100 * step.value) / top }} />
            <span>{step.label}</span>
          </div>
        ))}
      </div>
      <p className="tk-axis sub" title={hint}>
        {axis}
      </p>
    </div>
  )
}
