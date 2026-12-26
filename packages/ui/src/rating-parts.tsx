import { useEffect, useRef, useState } from 'react'
import { Button } from './primitives.tsx'

const star = 'M8 1.6l1.95 4 4.4.6-3.2 3.06.78 4.36L8 11.5l-3.93 2.12.78-4.36L1.65 6.2l4.4-.6z'
const five = [0, 1, 2, 3, 4]
// A rating from 0 to 5 as filled stars, halves included.
export function Stars({ value, label }: { value: number; label: string }) {
  return (
    <span className="stars" role="img" aria-label={label} title={label}>
      <svg viewBox="0 0 84 16" aria-hidden="true">
        {five.map((n) => {
          const part = Math.max(0, Math.min(1, value - n))
          return (
            <g key={n} transform={`translate(${n * 17} 0)`}>
              <path className="empty" d={star} />
              {part > 0 && <path d={star} style={{ clipPath: `inset(0 ${100 - part * 100}% 0 0)` }} />}
            </g>
          )
        })}
      </svg>
    </span>
  )
}

export type WordBar = {
  id: string
  name: string
  count: number
  // The number as it is shown, and the whole row in words.
  value: string
  label: string
}
// Rows that compare one number as bars. With pick every row is a button that stays pressed.
export function WordBars({
  label,
  rows,
  pressed,
  pick,
}: {
  label: string
  rows: WordBar[]
  pressed?: string | undefined
  pick?: ((id: string) => void) | undefined
}) {
  const most = Math.max(1, ...rows.map(({ count }) => count))
  return (
    <ul className="word-bars" aria-label={label}>
      {rows.map(({ id, name, count, value, label: whole }) => {
        const cells = (
          <>
            <bdi>{name}</bdi>{' '}
            <span className="track" aria-hidden="true">
              <i style={{ width: (count ? Math.max(1.5, (100 * count) / most) : 0) + '%' }} />
            </span>
            <span className="value">{value}</span>
          </>
        )
        return (
          <li key={id}>
            {pick ? (
              <Button
                variant="ghost"
                title={whole}
                aria-pressed={id === pressed}
                onClick={() => pick(id)}
              >
                {cells}
              </Button>
            ) : (
              <div role="img" aria-label={whole}>
                {cells}
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}

export type RatingPoint = { at: number; value: number; day: string }
const [left, right, top, bottom] = [30, 8, 10, 24]
// A rating over time. The scale shows only the part it moves in, and says so with its numbers.
export function RatingCourse({
  label,
  points,
  format,
}: {
  label: string
  // Oldest first.
  points: RatingPoint[]
  format: (value: number) => string
}) {
  const frame = useRef<HTMLDivElement>(null)
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 })
  useEffect(() => {
    const node = frame.current
    if (!node) return
    const measure = () => setSize({ width: node.clientWidth, height: node.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  const values = points.map(({ value }) => value)
  const middle = (Math.min(...values) + Math.max(...values)) / 2
  const reach = Math.max(0.4, Math.ceil((Math.max(...values) - Math.min(...values)) * 6) / 10)
  const high = Math.min(5, Math.round((middle + reach) * 10) / 10)
  const low = Math.max(1, Math.round((high - reach * 2) * 10) / 10)
  const [first, last] = [points[0], points.at(-1)]
  const span = first && last ? last.at - first.at : 0
  const x = (at: number) =>
    span ? left + ((width - left - right) * (at - (first?.at ?? 0))) / span : (left + width - right) / 2
  const y = (value: number) => top + ((height - top - bottom) * (high - value)) / (high - low)
  return (
    <div className="rating-course" ref={frame}>
      {width > 0 && height > 0 && first && last && (
        <svg width={width} height={height} role="img" aria-label={label}>
          {[high, (high + low) / 2, low].map((value) => (
            <g key={value}>
              <line x1={left} x2={width - right} y1={y(value)} y2={y(value)} />
              <text x={left - 8} y={y(value) + 4} textAnchor="end">
                {format(value)}
              </text>
            </g>
          ))}
          <path
            className="line"
            d={'M' + points.map(({ at, value }) => `${x(at)} ${y(value)}`).join('L')}
          />
          {points.map(({ at, value, day }) => (
            <circle key={at} cx={x(at)} cy={y(value)} r={points.length > 12 ? 2 : 3.5}>
              <title>{day + ': ' + format(value)}</title>
            </circle>
          ))}
          <text x={span ? left : x(first.at)} y={height - 4} textAnchor={span ? 'start' : 'middle'}>
            {first.day}
          </text>
          {span > 0 && (
            <text x={width - right} y={height - 4} textAnchor="end">
              {last.day}
            </text>
          )}
        </svg>
      )}
    </div>
  )
}
