import type { ReactNode } from 'react'

export type BillColumn<T extends string> = { id: T; name: ReactNode }
export type BillRow<T extends string> = {
  id: string
  name: ReactNode
  // A sum closes what stands above it, the total is the last word of the bill.
  tone?: 'sum' | 'total' | undefined
} & ({ cells: Record<T, ReactNode> } | { wide: ReactNode })

// A bill with one line per item and one column per channel. The last column is the sum of the
// others. A narrow page shows one column, the page names which.
export function BillTable<T extends string>({
  caption,
  columns,
  shown,
  rows,
  more,
}: {
  caption: string
  columns: readonly BillColumn<T>[]
  shown: T
  rows: readonly BillRow<T>[]
  // What belongs to the bill without being part of its sum.
  more: readonly BillRow<T>[]
}) {
  const last = columns.length - 1
  const part = (index: number) => (index === last ? 'all' : undefined)
  const line = (row: BillRow<T>) => (
    <tr key={row.id} className={row.tone}>
      <th scope="row">{row.name}</th>
      {'wide' in row ? (
        <td colSpan={columns.length} className="wide">
          {row.wide}
        </td>
      ) : (
        columns.map(({ id }, index) => (
          <td key={id} data-part={part(index)} data-shown={id === shown || undefined}>
            {row.cells[id]}
          </td>
        ))
      )}
    </tr>
  )
  return (
    <table className="bill-table">
      <caption className="sr">{caption}</caption>
      <thead>
        <tr>
          <td />
          {columns.map(({ id, name }, index) => (
            <th key={id} scope="col" data-part={part(index)}>
              {name}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>{rows.map(line)}</tbody>
      <tbody className="more">{more.map(line)}</tbody>
    </table>
  )
}
