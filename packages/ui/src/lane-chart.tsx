import type { CSSProperties } from 'react'
import { Icon, type SymbolName } from './primitives.tsx'

// Several kinds of data on one time axis, one lane each. A day is a cell of the axis: a block covers
// the days something was seen on, a hatched one the days in which it changed without a known day.
// Days nobody looked at are open. Nothing is ever drawn as zero because it is missing.

export type LaneBlock = {
  // First and last day, counted from the first day of the axis.
  from: number
  to: number
  look: 'seen' | 'hatched' | 'open' | 'mark' | 'faded'
  text?: string | undefined
  // Stands at the end of the block and says what follows.
  then?: string | undefined
  title?: string | undefined
}
type Point = { at: number; value: number | null; title: string }
export type ChartLane = {
  id: string
  name: string
  icon: SymbolName
  // The whole lane in words.
  label: string
} & (
  | {
      // Places from the top. A point without a value ends on the lowest line as an open dot.
      kind: 'line'
      points: readonly Point[]
      // The text beside the last point.
      now?: string | undefined
    }
  | {
      kind: 'lines'
      items: readonly { name: string; note: string; points: readonly Point[] }[]
      blocks?: readonly LaneBlock[]
    }
  | {
      kind: 'blocks'
      blocks: readonly LaneBlock[]
      // A text beside the day a mark begins on.
      note?: { at: number; text: string; more?: string | undefined; title: string } | undefined
    }
  | {
      kind: 'bars'
      bars: readonly {
        from: number
        to: number
        value: number
        text: string
        more?: string | undefined
        title: string
      }[]
      blocks: readonly LaneBlock[]
    }
)

type Axis = { days: number }
const start = ({ days }: Axis, day: number) => (100 * day) / days
const middle = (axis: Axis, day: number) => start(axis, day + 0.5)
const clip = (value: number) => Math.min(100, Math.max(0, value))
const width = (axis: Axis, { from, to }: { from: number; to: number }) =>
  Math.max(0, clip(start(axis, to + 1)) - clip(start(axis, from)))
const span = (axis: Axis, cell: { from: number; to: number }): CSSProperties => ({
  left: clip(start(axis, cell.from)) + '%',
  width: width(axis, cell) + '%',
})

export function LaneChart({
  label,
  days,
  ticks,
  band,
  lanes,
}: {
  label: string
  days: number
  ticks: readonly { at: number; text: string }[]
  // A marked time across every lane, from the middle of its first day to that of its last one.
  band?: { from: number; to: number; text: string } | undefined
  lanes: readonly ChartLane[]
}) {
  const axis = { days }
  const [from, to] = band ? [middle(axis, band.from), middle(axis, band.to)] : [0, 0]
  return (
    <section className="lanes" aria-label={label}>
      {lanes.map((lane, i) => (
        <div key={lane.id} className={'lane lane-' + lane.kind}>
          <span className="lane-name" aria-hidden="true">
            <Icon name={lane.icon} />
            {lane.name}
          </span>
          <div className="lane-plot" role="img" aria-label={lane.name + ': ' + lane.label}>
            {band && <i className="lane-band" style={{ left: from + '%', width: to - from + '%' }} />}
            <Plot lane={lane} axis={axis} />
            {band && i === 0 && (
              <span
                className="lane-band-text"
                style={from > 50 ? { right: 100 - from + '%' } : { left: to + '%' }}
              >
                {band.text}
              </span>
            )}
          </div>
        </div>
      ))}
      <div className="lane lane-axis" aria-hidden="true">
        <span className="lane-name" />
        <div className="lane-plot">
          {ticks.map((tick) => (
            <span key={tick.at} style={{ left: start(axis, tick.at) + '%' }}>
              {tick.text}
            </span>
          ))}
        </div>
      </div>
    </section>
  )
}

function Plot({ lane, axis }: { lane: ChartLane; axis: Axis }) {
  switch (lane.kind) {
    case 'line':
      return <Places points={lane.points} now={lane.now} axis={axis} />
    case 'lines':
      return (
        <>
          <Blocks blocks={lane.blocks ?? []} axis={axis} />
          {lane.items.map((item, i) => (
            <div
              key={item.name}
              className="lane-item"
              style={{ color: `var(--viz-domain-${(i % 10) + 1})` }}
            >
              <span className="lane-item-text">
                <bdi>{item.name}</bdi>
                <span>{item.note}</span>
              </span>
              <SmallLine points={item.points} axis={axis} />
            </div>
          ))}
        </>
      )
    case 'blocks':
      return (
        <>
          <Blocks blocks={lane.blocks} axis={axis} />
          {lane.note && <Note note={lane.note} axis={axis} />}
        </>
      )
    case 'bars': {
      const most = Math.max(...lane.bars.map(({ value }) => value), 0.001)
      return (
        <>
          <Blocks blocks={lane.blocks} axis={axis} />
          {lane.bars.map((bar) => (
            <span key={bar.from} className="lane-bar" style={span(axis, bar)} title={bar.title}>
              <i style={{ height: (100 * bar.value) / most + '%' }} />
              {width(axis, bar) > 22 && (
                <span>
                  {bar.text}
                  {bar.more && <small>{bar.more}</small>}
                </span>
              )}
            </span>
          ))}
        </>
      )
    }
  }
}

// A text only stands in a block with room for some letters. The title always has it.
function Blocks({ blocks, axis }: { blocks: readonly LaneBlock[]; axis: Axis }) {
  return blocks.map((block) => {
    const size = width(axis, block)
    if (size <= 0) return null
    return (
      <span
        key={block.from}
        className={'lane-block ' + block.look}
        style={span(axis, block)}
        title={block.title}
      >
        {block.text && size > 10 && <bdi>{block.text}</bdi>}
        {block.then && size > 24 && <b>{block.then}</b>}
      </span>
    )
  })
}
// Beside the day it names, on the side with more room.
function Note({
  note,
  axis,
}: {
  note: { at: number; text: string; more?: string | undefined; title: string }
  axis: Axis
}) {
  const left = clip(start(axis, note.at))
  return (
    <span
      className="lane-note"
      title={note.title}
      style={left < 45 ? { left: `calc(${left}% + 14px)` } : { right: `calc(${100 - left}% + 8px)` }}
    >
      {note.text}
      {note.more && <small>{note.more}</small>}
    </span>
  )
}

const steps = [1, 5, 10, 20, 50, 100]
function Places({
  points,
  now,
  axis,
}: {
  points: readonly Point[]
  now: string | undefined
  axis: Axis
}) {
  const worst = Math.max(...points.map(({ value }) => value ?? 1), 10)
  const lost = points.some(({ value }) => value === null)
  const low = steps.find((value) => value >= worst) ?? 100
  // Up to twenty places evenly, beyond that the first ones get more room.
  const y = (rank: number) =>
    (lost ? 84 : 100) * ((Math.min(rank, low) - 1) / (low - 1)) ** (low > 20 ? 0.5 : 1)
  const dots = points.flatMap((point) => {
    const x = middle(axis, point.at)
    return x < 0 || x > 100 ? [] : [{ ...point, x, y: point.value === null ? 100 : y(point.value) }]
  })
  const last = dots.at(-1)
  return (
    <div className="lane-places">
      {steps
        .filter((value) => value <= low)
        .map((value) => (
          <span key={value} className="lane-grid" style={{ top: y(value) + '%' }}>
            <span>{value}</span>
          </span>
        ))}
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        {dots.slice(1).map((dot, i) => {
          const before = dots[i]!
          return (
            <line
              key={dot.at}
              className={dot.value === null || before.value === null ? 'lost' : undefined}
              {...{ x1: before.x, y1: before.y, x2: dot.x, y2: dot.y }}
            />
          )
        })}
      </svg>
      {dots.map((dot) => (
        <i
          key={dot.at}
          className={
            'lane-dot' +
            (dot.value === null ? ' lost' : '') +
            (dots.length > 45 && dot !== last ? ' small' : '')
          }
          style={{ left: dot.x + '%', top: dot.y + '%' }}
          title={dot.title}
        />
      ))}
      {last && now && (
        <b
          className={
            'lane-now' + (last.x < 30 ? ' after' : last.y < (dots.at(-2)?.y ?? 0) ? ' above' : '')
          }
          style={{ left: last.x + '%', top: last.y + '%' }}
        >
          {now}
        </b>
      )}
    </div>
  )
}

// A day without a value interrupts the line, so nobody reads a place into it.
function SmallLine({ points, axis }: { points: readonly Point[]; axis: Axis }) {
  const worst = Math.max(...points.map(({ value }) => value ?? 1), 10)
  const dots = points.map((point) => ({
    ...point,
    x: middle(axis, point.at),
    y: point.value === null ? null : 10 + (80 * (point.value - 1)) / (worst - 1),
  }))
  return (
    <span
      className="lane-item-line"
      title={dots
        .slice(-12)
        .map((dot) => dot.title)
        .join('\n')}
    >
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        {dots.slice(1).map((dot, i) => {
          const before = dots[i]!
          return before.y === null || dot.y === null ? null : (
            <line key={dot.at} {...{ x1: before.x, y1: before.y, x2: dot.x, y2: dot.y }} />
          )
        })}
      </svg>
      {dots.map(
        ({ at, x, y }, i) =>
          y !== null &&
          (dots[i - 1]?.y ?? null) === null &&
          (dots[i + 1]?.y ?? null) === null && (
            <i key={at} className="lane-dot" style={{ left: x + '%', top: y + '%' }} />
          ),
      )}
    </span>
  )
}
