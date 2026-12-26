import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'

export type CloudPoint = {
  id: string
  // Where it stands: 0 to 100 from left to right, and a number that grows tenfold per line.
  x: number
  y: number
  tone: 'plain' | 'bad'
  // The whole sentence for a screen reader and the tooltip.
  title: string
}
type Axis = { left: string; bottom: string; format: (value: number) => string }
type Placed = CloudPoint & { left: number; top: number }

const edge = { top: 28, right: 24, bottom: 46, left: 74 }
const compactEdge = { ...edge, left: 60, right: 14 }
const lineHeight = 17
const floor = 100

// Names stand beside their point, on the side with room. One without room is left out, its
// point still says it on hover and in the list next to the cloud.
function named(points: Placed[], width: number) {
  const taken: { x: number; y: number; w: number }[] = []
  const free = (x: number, y: number, w: number) =>
    x > 4 &&
    x + w < width - 4 &&
    taken.every((box) => x > box.x + box.w || x + w < box.x || Math.abs(y - box.y) > lineHeight)
  return points.flatMap(({ id, left, top }) => {
    const w = id.length * 6.7 + 4
    const spot = [
      [left + 11, top + 4],
      [left - 11 - w, top + 4],
      [left - w / 2, top + 22],
      [left - w / 2, top - 13],
    ].find(([x = 0, y = 0]) => free(x, y, w))
    if (!spot) return []
    const [x = 0, y = 0] = spot
    taken.push({ x, y, w })
    return [{ id, x, y }]
  })
}

// Many domains or pages between two figures. The zone marks what is worth a look. One stop for
// the keyboard: arrows go from point to point, Enter or space chooses.
export function TargetCloud({
  label,
  points,
  chosen,
  toggle,
  zone,
  axis,
  height,
}: {
  label: string
  // The most important one first, the order of the arrow keys.
  points: CloudPoint[]
  chosen: ReadonlySet<string>
  toggle: (id: string) => void
  // From these values on.
  zone: { x: number; y: number }
  axis: Axis
  height: number
}) {
  const frame = useRef<HTMLDivElement>(null)
  const prefix = useId()
  const [width, setWidth] = useState(0)
  const [at, setAt] = useState(0)
  useEffect(() => {
    const node = frame.current
    if (!node) return
    const measure = () => setWidth(node.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  const room = width < 520 ? compactEdge : edge
  const across = Math.max(1, width - room.left - room.right)
  const down = height - room.top - room.bottom
  const furthest = Math.max(80, Math.ceil(Math.max(0, ...points.map(({ x }) => x)) / 20) * 20)
  const most = Math.max(100_000, ...points.map(({ y }) => y))
  const powers = Math.log10(most / floor) * 1.08
  const leftOf = (x: number) => room.left + (across * Math.min(x, furthest)) / furthest
  const topOf = (y: number) => room.top + down - (down * Math.log10(Math.max(floor, y) / floor)) / powers
  const placed: Placed[] = points.map((point) => ({
    ...point,
    left: leftOf(point.x),
    top: topOf(point.y),
  }))
  const lines = Array.from({ length: Math.floor(powers) + 1 }, (_, i) => floor * 10 ** i)
  const steps = Array.from({ length: furthest / 20 + 1 }, (_, i) => i * 20)
  const picked = placed.filter(({ id }) => chosen.has(id))
  const others = placed.filter(({ id }) => !chosen.has(id))
  const current = points[Math.min(at, points.length - 1)]
  const idOf = (id: string) => prefix + points.findIndex((point) => point.id === id)

  function press(event: KeyboardEvent) {
    const move = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
    const last = points.length - 1
    if (move) setAt(Math.max(0, Math.min(last, Math.min(at, last) + move)))
    else if (event.key === 'Home') setAt(0)
    else if (event.key === 'End') setAt(last)
    else if ((event.key === 'Enter' || event.key === ' ') && current) toggle(current.id)
    else return
    event.preventDefault()
  }
  const dot = ({ id, left, top, tone, title }: Placed) => {
    const on = chosen.has(id)
    return (
      <g
        key={id}
        id={idOf(id)}
        role="option"
        aria-selected={on}
        aria-label={title}
        className={['cloud-point', tone, on && 'on', id === current?.id && 'current']
          .filter(Boolean)
          .join(' ')}
        onClick={() => {
          setAt(points.findIndex((point) => point.id === id))
          toggle(id)
        }}
      >
        <title>{title}</title>
        {/* Easier to hit than what is drawn. */}
        <circle className="reach" cx={left} cy={top} r={11} />
        <circle className="dot" cx={left} cy={top} r={on ? 7.5 : 4.5} />
      </g>
    )
  }
  const [zoneLeft, zoneTop] = [leftOf(zone.x), topOf(zone.y)]
  return (
    <div className="cloud" ref={frame}>
      {width > 0 && (
        <svg width={width} height={height}>
          <g aria-hidden="true">
            <rect
              className="cloud-zone"
              x={zoneLeft}
              y={room.top - 12}
              width={Math.max(0, room.left + across - zoneLeft)}
              height={Math.max(0, zoneTop - room.top + 12)}
              rx={8}
            />
            {lines.map((value) => (
              <g key={value} className="cloud-line">
                <line x1={room.left} x2={room.left + across} y1={topOf(value)} y2={topOf(value)} />
                <text x={room.left - 9} y={topOf(value) + 4} textAnchor="end">
                  {axis.format(value)}
                </text>
              </g>
            ))}
            {steps.map((value) => (
              <text key={value} x={leftOf(value)} y={height - room.bottom + 18} textAnchor="middle">
                {value}
              </text>
            ))}
            <text x={room.left} y={height - 10}>
              {axis.left}
            </text>
            <text x={room.left + across} y={height - 10} textAnchor="end">
              {axis.bottom}
            </text>
          </g>
          <g
            role="listbox"
            aria-label={label}
            aria-multiselectable="true"
            aria-activedescendant={current && idOf(current.id)}
            tabIndex={0}
            className="cloud-points"
            onKeyDown={press}
          >
            {others.map(dot)}
            {picked.map(dot)}
          </g>
          <g aria-hidden="true" className="cloud-names">
            {named(picked, width).map(({ id, x, y }) => (
              <text key={id} x={x} y={y}>
                {id}
              </text>
            ))}
          </g>
        </svg>
      )}
    </div>
  )
}
