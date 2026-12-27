import './local-rankings.css'
import './local-rankings-map.css'
import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react'
import { Button, Icon, Placed } from '@crawlfoundry/ui'
import { offsetCoordinate, type Coordinate } from '@crawlfoundry/contracts/documents'
import { AreaBasemap } from './area-basemap.tsx'
import { circleOf, positionOnMap, type Inset } from './area-projection.ts'
import { miniDots, toneOf, type Reading } from './area-view.ts'
import { usePage } from './context.ts'

export type Pin = {
  key: string
  at: Coordinate
  // One of the colours of the legend, or a plain spot.
  tone: 'first' | 'ten' | 'low' | 'out' | 'gap' | 'wait' | 'up' | 'down' | 'flat' | 'spot' | 'letter'
  text?: ReactNode
  // Read out and shown as the tooltip.
  label: string
  // Text wider than a number.
  word?: boolean
  // Outside the chosen part of the area.
  quiet?: boolean
}
const sizeOf = (count: number) => (count > 60 ? 'small' : count > 30 ? 'medium' : 'normal')

// The streets, the circle and the points of a grid. Everything else lies on top as children.
export function GridMap({
  label,
  center,
  radiusM,
  pins,
  ring = true,
  chosen,
  pick,
  inset,
  move,
  className = '',
  children,
}: {
  label: string
  center: Coordinate
  radiusM: number
  pins: readonly Pin[]
  ring?: boolean
  chosen?: string | undefined
  pick?: ((key: string) => void) | undefined
  inset?: ((width: number) => Inset) | undefined
  // The middle can be dragged, or moved with the arrow keys.
  move?: ((center: Coordinate) => void) | undefined
  className?: string
  children?: ReactNode
}) {
  const { t } = usePage()
  const frame = useRef<HTMLDivElement>(null)
  const under = useRef<HTMLDivElement>(null)
  const from = useRef<{ x: number; y: number }>(undefined)
  const [{ width, height }, resize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const node = frame.current
    if (!node) return
    const measure = () => resize({ width: node.clientWidth, height: node.clientHeight })
    // Before the first paint, so another map never starts empty.
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  const body = { center, radiusM, ...(inset && width && { inset: inset(width) }) }
  const circle = circleOf(body, width, height)
  const shift = (x: number, y: number) => {
    const metres = radiusM / circle.r
    return offsetCoordinate(center, -x * metres, y * metres)
  }
  const drag = (event: PointerEvent) =>
    from.current && { x: event.clientX - from.current.x, y: event.clientY - from.current.y }
  const slide = (by?: { x: number; y: number }) => {
    if (under.current) under.current.style.translate = by ? `${by.x}px ${by.y}px` : ''
  }
  const drop = (event: PointerEvent) => {
    const by = drag(event)
    from.current = undefined
    if (!by) return
    slide()
    if (Math.hypot(by.x, by.y) > 4) move?.(shift(by.x, by.y))
  }
  function step(event: KeyboardEvent) {
    const way = { ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowLeft: [1, 0], ArrowRight: [-1, 0] }[
      event.key
    ]
    const [x, y] = way ?? []
    if (x === undefined || y === undefined) return
    event.preventDefault()
    move?.(shift((x * circle.r) / 10, (y * circle.r) / 10))
  }
  return (
    <div
      ref={frame}
      className={['lr-map', className].join(' ')}
      role="group"
      aria-label={label}
      data-size={sizeOf(pins.length)}
      data-move={!!move}
      {...(move && {
        onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
          const inside = event.target instanceof Element && event.target
          if (event.button || !inside || inside.closest('button:not(.lr-middle), a, input, .lr-on-map'))
            return
          from.current = { x: event.clientX, y: event.clientY }
          event.currentTarget.setPointerCapture(event.pointerId)
        },
        onPointerMove: (event: PointerEvent) => slide(drag(event)),
        onPointerUp: drop,
        onPointerCancel: () => {
          from.current = undefined
          slide()
        },
      })}
    >
      <div className="lr-under" ref={under}>
        <AreaBasemap body={body} width={width} height={height} />
      </div>
      {width > 0 && height > 0 && (
        <>
          {ring && (
            <svg className="lr-ring" aria-hidden="true">
              <circle cx={circle.x} cy={circle.y} r={circle.r} />
            </svg>
          )}
          {pins.map((pin) => {
            const { left, top } = positionOnMap(body, pin.at, width, height)
            const look = ['lr-pin', pin.tone, pin.word && 'word', pin.quiet && 'quiet']
            return (
              <Placed key={pin.key} x={left / 100} y={top / 100} className="lr-at">
                {pick ? (
                  <Button
                    variant="ghost"
                    className={look.filter(Boolean).join(' ')}
                    aria-label={pin.label}
                    title={pin.label}
                    aria-pressed={pin.key === chosen}
                    onClick={() => pick(pin.key)}
                  >
                    {pin.text}
                  </Button>
                ) : (
                  <span className={look.filter(Boolean).join(' ')} title={pin.label}>
                    {pin.text}
                  </span>
                )}
              </Placed>
            )
          })}
          {move && (
            <Placed x={0.5} y={circle.y / height} className="lr-at">
              <Button
                variant="ghost"
                className="lr-pin lr-middle"
                aria-label={t('lrMoveKeys')}
                title={t('lrMoveHint')}
                onKeyDown={step}
              />
            </Placed>
          )}
        </>
      )}
      {children}
    </div>
  )
}

// Before a place is chosen: the shape of a grid without a map.
export function GhostRing({ children }: { children?: ReactNode }) {
  return (
    <div className="lr-map lr-ghosted">
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle cx="50" cy="50" r="38" />
        <circle cx="50" cy="50" r="19" className="dash" />
        {miniDots(9, false).map(({ x, y }) => (
          <circle key={x + ':' + y} className="dot" cx={x} cy={y} r="3.5" />
        ))}
      </svg>
      {children && <p>{children}</p>}
    </div>
  )
}

// A grid in a table row: every point one colour. The numbers beside it say the same.
export function MiniGrid({
  points,
  square,
  look = '',
}: {
  points: readonly Reading[]
  square: boolean
  look?: string
}) {
  const dots = miniDots(points.length, square)
  return (
    <svg className={['lr-mini', look].join(' ')} viewBox="0 0 100 100" aria-hidden="true">
      {points.map((point, i) => {
        const dot = dots[i]
        return dot && <circle key={i} className={toneOf(point)} cx={dot.x} cy={dot.y} r={dot.r} />
      })}
    </svg>
  )
}

export const Cross = () => <Icon name="close" />
