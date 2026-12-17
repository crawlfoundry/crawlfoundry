import { useState } from 'react'

export type StackColumn = { date: string; values: number[] }

// Shares over time as stacked columns, one tone per part (tone-1 … tone-n).
// Hover or focus shows the parts of one column.
export function StackChart({
  title,
  columns,
  parts,
  tick,
  display,
}: {
  title: string
  columns: StackColumn[]
  parts: string[]
  tick: (date: string) => string
  display: (value: number) => string
}) {
  const [hover, setHover] = useState<number>()
  const width = 600
  const height = 160
  const n = columns.length
  const step = n ? width / n : width
  const gap = Math.min(4, step * 0.25)
  const active = hover !== undefined ? columns[hover] : undefined
  const every = Math.max(1, Math.ceil(n / 6))
  return (
    <div className="stack-chart">
      <svg
        role="img"
        aria-label={title}
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        onPointerLeave={() => setHover(undefined)}
      >
        {columns.map((column, i) => {
          const total = column.values.reduce((a, b) => a + b, 0) || 1
          let y = height
          return (
            <g
              key={column.date}
              className={i === hover ? 'active' : undefined}
              onPointerEnter={() => setHover(i)}
            >
              {column.values.map((value, k) => {
                const h = (value / total) * height
                y -= h
                return (
                  <rect
                    key={k}
                    className={'tone-' + (k + 1)}
                    x={i * step + gap / 2}
                    y={y}
                    width={Math.max(1, step - gap)}
                    height={h}
                  />
                )
              })}
            </g>
          )
        })}
      </svg>
      <div className="stack-chart-marks" aria-hidden="true">
        {columns.map((column, i) => (
          <span key={column.date}>{i % every === (n - 1) % every ? tick(column.date) : ''}</span>
        ))}
      </div>
      {n > 0 && (
        <input
          type="range"
          className="sr"
          min={0}
          max={n - 1}
          value={hover ?? n - 1}
          aria-label={title}
          aria-valuetext={
            tick((active ?? columns[n - 1])!.date) +
            ': ' +
            parts.map((p, k) => p + ' ' + display((active ?? columns[n - 1])!.values[k] ?? 0)).join(', ')
          }
          onChange={(e) => setHover(e.currentTarget.valueAsNumber)}
          onBlur={() => setHover(undefined)}
        />
      )}
      {active && (
        <div className="stack-chart-tip" role="tooltip">
          <strong>{tick(active.date)}</strong>
          {parts.map((p, k) => (
            <span key={p} className={'tone-' + (k + 1)}>
              <i aria-hidden="true" />
              {p} <b>{display(active.values[k] ?? 0)}</b>
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
