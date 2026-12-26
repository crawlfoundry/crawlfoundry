import { useMemo, type ReactNode } from 'react'
import { Button } from './primitives.tsx'

// How much goes from the rows on the left to the rows on the right, such as visits from a channel
// to a first page. On a narrow screen the two lists stand above each other without the bands.
export type FlowSource = {
  id: string
  name: string
  note: ReactNode
  // Missing for a row that stands for several others.
  choose?: (() => void) | undefined
}
export type FlowTarget = { id: string; name: ReactNode; cells: ReactNode[] }
export type FlowLink = { from: string; to: string; value: number; title: string }

// Heights of both sides. They share one scale, and every row keeps room for its text.
const least = 38
const gap = 10
type Node = { slot: number; bar: number; start: number }
function nodes(left: readonly number[], right: readonly number[], height: number) {
  const needed = (values: readonly number[], scale: number) =>
    values.reduce((sum, value) => sum + Math.max(least, value * scale + gap), 0)
  const total = Math.max(1, ...[left, right].map((side) => side.reduce((a, b) => a + b, 0)))
  let scale = 0
  for (let step = height / total / 2, round = 0; round < 30; step /= 2, round++)
    if (needed(left, scale + step) <= height && needed(right, scale + step) <= height) scale += step
  const side = (values: readonly number[]): Node[] => {
    const free = values.length ? (height - needed(values, scale)) / values.length : 0
    let top = 0
    return values.map((value) => {
      const bar = value * scale
      const slot = Math.max(least, bar + gap) + free
      const node = { slot, bar, start: top + (slot - bar) / 2 }
      top += slot
      return node
    })
  }
  return { scale, left: side(left), right: side(right) }
}
export function flowLayout(
  sources: readonly string[],
  targets: readonly string[],
  links: readonly FlowLink[],
  height: number,
) {
  const sum = (rows: readonly FlowLink[]) => rows.reduce((total, { value }) => total + value, 0)
  const found = nodes(
    sources.map((id) => sum(links.filter(({ from }) => from === id))),
    targets.map((id) => sum(links.filter(({ to }) => to === id))),
    height,
  )
  const leaving = found.left.map(({ start }) => start)
  const bands = targets.flatMap((to, target) => {
    let arriving = found.right[target]?.start ?? 0
    return sources.flatMap((from, source) => {
      const link = links.find((one) => one.from === from && one.to === to)
      if (!link?.value) return []
      const size = link.value * found.scale
      const [a, b] = [leaving[source] ?? 0, arriving]
      leaving[source] = a + size
      arriving = b + size
      const path =
        `M0 ${a}C50 ${a} 50 ${b} 100 ${b}` + `V${b + size}C50 ${b + size} 50 ${a + size} 0 ${a + size}Z`
      return [{ ...link, path }]
    })
  })
  return { ...found, bands }
}

export function FlowChart({
  label,
  caption,
  head,
  sources,
  targets,
  links,
  chosen,
  height,
}: {
  // The names of both sides.
  label: string
  caption: string
  // Titles of the right side: its name and every cell.
  head: string[]
  sources: FlowSource[]
  targets: FlowTarget[]
  links: FlowLink[]
  // The source whose bands stand out.
  chosen?: string | undefined
  // The caller keeps it the same for every choice, so nothing jumps.
  height: number
}) {
  const { left, right, bands } = useMemo(
    () =>
      flowLayout(
        sources.map(({ id }) => id),
        targets.map(({ id }) => id),
        links,
        height,
      ),
    [sources, targets, links, height],
  )
  return (
    <div className="flow-chart">
      <ul className="flow-sources" aria-label={label}>
        {sources.map(({ id, name, note, choose }, index) => {
          const node = left[index]
          const faded = chosen !== undefined && chosen !== id ? 'faded' : ''
          const text = (
            <>
              <span>
                <strong title={name}>{name}</strong>
                <small>{note}</small>
              </span>
              <i style={{ height: node?.bar }} aria-hidden="true" />
            </>
          )
          return (
            <li key={id} style={{ height: node?.slot }}>
              {choose ? (
                <Button
                  variant="ghost"
                  className={faded}
                  aria-pressed={chosen === id}
                  onClick={() => choose()}
                >
                  {text}
                </Button>
              ) : (
                <div className={faded}>{text}</div>
              )}
            </li>
          )
        })}
      </ul>
      <svg
        className="flow-bands"
        height={height}
        viewBox={`0 0 100 ${height}`}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        {bands.map(({ from, to, title, path }) => (
          <path
            key={from + '/' + to}
            d={path}
            className={chosen === undefined ? undefined : from === chosen ? 'chosen' : 'faded'}
          >
            <title>{title}</title>
          </path>
        ))}
      </svg>
      <table className="flow-targets">
        <caption className="sr">{caption}</caption>
        <thead>
          <tr>
            {head.map((title) => (
              <th key={title} scope="col">
                {title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {targets.map(({ id, name, cells }, index) => (
            <tr key={id} style={{ height: right[index]?.slot }}>
              <th scope="row">
                <span>
                  <i style={{ height: right[index]?.bar }} aria-hidden="true" />
                  {name}
                </span>
              </th>
              {cells.map((cell, column) => (
                <td key={column}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
