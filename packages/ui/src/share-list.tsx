import type { ReactNode } from 'react'

// A value with its share of the largest row as a bar before the number.
export function BarValue({
  value,
  max,
  label,
  muted = false,
  title,
}: {
  value: number
  max: number
  label: ReactNode
  // The comparison value of an earlier period.
  muted?: boolean
  title?: string | undefined
}) {
  return (
    <span className={'mv-bar' + (muted ? ' mv-before' : '')} title={title}>
      <span className="mv-bar-track" aria-hidden="true">
        <i style={{ width: (max > 0 && value > 0 ? Math.max(2, (100 * value) / max) : 0) + '%' }} />
      </span>
      <span>{label}</span>
    </span>
  )
}

// The parts of a whole as one stacked bar. Tones follow the row order.
export function ShareStack({ label, values }: { label: string; values: number[] }) {
  return (
    <div className="mv-stack" role="img" aria-label={label}>
      {values.map((value, index) => (
        <i key={index} className={'tone-' + (index + 1)} style={{ flexGrow: value }} />
      ))}
    </div>
  )
}

export type ShareRow = {
  id: string
  name: ReactNode
  title?: string | undefined
  // The colour of the row's mark, matching a stacked bar or chart (1 to 7).
  tone?: number | undefined
  cells: ReactNode[]
}

// A dense list inside a card: a name and a few right-aligned values per row.
export function ShareList({
  caption,
  showCaption = false,
  head,
  showHead = false,
  rows,
  wide = [],
  className = '',
}: {
  caption: string
  showCaption?: boolean
  // The titles of the name column and of every value column.
  head: string[]
  showHead?: boolean
  rows: ShareRow[]
  // Value columns (from 0) that hold a bar and need more room.
  wide?: number[]
  className?: string
}) {
  return (
    <table className={('mv-list ' + className).trim()}>
      <caption className={showCaption ? undefined : 'sr'}>{caption}</caption>
      <thead className={showHead ? undefined : 'sr'}>
        <tr>
          {head.map((title, index) => (
            <th
              key={index}
              scope="col"
              className={index > 0 && wide.includes(index - 1) ? 'wide' : undefined}
            >
              {index === 0 && showHead ? <span className="sr">{title}</span> : title}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.id}>
            <th scope="row" title={row.title}>
              {row.tone !== undefined && <i className={'tone-' + row.tone} aria-hidden="true" />}
              {row.name}
            </th>
            {row.cells.map((cell, index) => (
              <td key={index} className={wide.includes(index) ? 'wide' : undefined}>
                {cell}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}
