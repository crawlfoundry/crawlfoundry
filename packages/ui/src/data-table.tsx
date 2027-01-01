import {
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
} from '@tanstack/react-table'
import { Fragment, useMemo, useState, type ReactNode } from 'react'
import { Button, Icon } from './primitives.tsx'

export type Column<T> = {
  id: string
  title: string
  display: (row: T) => ReactNode
  sort?: (row: T) => number | string
  // Rows without a value stay last in both directions.
  unknown?: (row: T) => boolean
  header?: ReactNode
  sortLabel?: string
  mobile?: boolean
  numeric?: boolean
}
export function DataTable<T>({
  caption,
  rows,
  columns,
  identify,
  empty,
  detail,
  serverSort,
  page,
  marked,
  pick,
  foot,
  heads,
}: {
  detail?: (row: T) => ReactNode
  // A last row that keeps its place in every order, such as a total.
  foot?: (column: Column<T>) => ReactNode
  // A row that needs attention now, such as a running job.
  marked?: (row: T) => boolean
  // A click anywhere in the row does what a button inside it does for the keyboard.
  pick?: (row: T) => void
  // A first line that names groups of neighbouring columns.
  heads?: { id: string; title: ReactNode; span: number }[] | undefined
  page?: { number: number; size: number }
  serverSort?: {
    column: string
    descending: boolean
    change: (column: string, descending: boolean) => void
  }
  caption: string
  rows: T[]
  columns: Column<T>[]
  identify: (item: T) => string
  empty: ReactNode
}) {
  const [sorting, setSorting] = useState<SortingState>([])
  const definitions = useMemo<ColumnDef<T>[]>(
    () =>
      columns.map((col) => ({
        id: col.id,
        header: col.title,
        accessorFn: (row) => (col.unknown?.(row) ? undefined : (col.sort?.(row) ?? '')),
        enableSorting: Boolean(col.sort),
        sortUndefined: 'last',
      })),
    [columns],
  )
  const table = useReactTable({
    data: rows,
    columns: definitions,
    getRowId: identify,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    manualSorting: Boolean(serverSort),
    // A second click on the same column flips the direction, never clears it.
    enableSortingRemoval: false,
    state: { sorting: serverSort ? [{ id: serverSort.column, desc: serverSort.descending }] : sorting },
    onSortingChange: serverSort
      ? (update) => {
          const next =
            typeof update === 'function'
              ? update([{ id: serverSort.column, desc: serverSort.descending }])
              : update
          const first = next[0]
          if (first) serverSort.change(first.id, first.desc)
        }
      : setSorting,
  })
  function styles(index: number) {
    const column = columns[index]
    // col-<id> lets an area drop its less important columns where room is short.
    return [
      column ? 'col-' + column.id : '',
      column?.mobile ? '' : 'wide-cell',
      column?.numeric ? 'number' : '',
    ].join(' ')
  }
  if (!rows.length) return <>{empty}</>
  const ordered = table.getRowModel().rows
  const shown = page ? ordered.slice((page.number - 1) * page.size, page.number * page.size) : ordered
  return (
    <Table caption={caption}>
      <thead>
        {heads && (
          <tr className="table-heads">
            {heads.map(({ id, title, span }) => (
              <th key={id} className={'col-' + id} scope="colgroup" colSpan={span}>
                {title}
              </th>
            ))}
          </tr>
        )}
        {table.getHeaderGroups().map((group) => (
          <tr key={group.id}>
            {group.headers.map((header, i) => {
              const sorted = header.column.getIsSorted()
              const label =
                columns[i]?.header ?? flexRender(header.column.columnDef.header, header.getContext())
              return (
                <th
                  scope="col"
                  className={styles(i)}
                  key={header.id}
                  aria-sort={
                    sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined
                  }
                >
                  {header.column.getCanSort() ? (
                    <Button
                      variant="ghost"
                      title={columns[i]?.sortLabel}
                      aria-label={columns[i]?.sortLabel}
                      onClick={header.column.getToggleSortingHandler()}
                    >
                      {label}
                      <Icon name={sorted === 'asc' ? 'up' : sorted === 'desc' ? 'down' : 'sort'} />
                    </Button>
                  ) : (
                    label
                  )}
                </th>
              )
            })}
          </tr>
        ))}
      </thead>
      <tbody>
        {shown.map((row) => {
          const extra = detail?.(row.original)
          return (
            <Fragment key={row.id}>
              <tr
                className={marked?.(row.original) ? 'row-marked' : undefined}
                onClick={
                  pick &&
                  ((event) => {
                    const inside = event.target instanceof Element ? event.target : undefined
                    if (!inside?.closest('a, button, input, label, form')) pick(row.original)
                  })
                }
              >
                {row.getVisibleCells().map((cell, i) => (
                  <td key={cell.id} className={styles(i)}>
                    {columns[i]?.display(row.original)}
                  </td>
                ))}
              </tr>
              {extra != null && extra !== false && (
                <tr className="row-detail">
                  <td colSpan={columns.length}>{extra}</td>
                </tr>
              )}
            </Fragment>
          )
        })}
      </tbody>
      {foot && (
        <tfoot>
          <tr>
            {columns.map((column, i) => (
              <td key={column.id} className={styles(i)}>
                {foot(column)}
              </td>
            ))}
          </tr>
        </tfoot>
      )}
    </Table>
  )
}

export function Table({ caption, children }: { caption: string; children: ReactNode }) {
  return (
    <table>
      <caption className="sr">{caption}</caption>
      {children}
    </table>
  )
}
