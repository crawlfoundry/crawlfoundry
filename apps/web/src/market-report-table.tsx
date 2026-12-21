import { useState, type ReactNode } from 'react'
import { Button, DataTable, Field, Notice, Select, type Column } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { Pages } from './documents.tsx'
import { arrangeRows, pageWithin, stackTotal, type TableSort } from './market-report-data.ts'
import type { TableLabel } from './market-report-messages.ts'
import type { Locale, Translate } from './messages.ts'

export const count = (value: number | undefined, locale: Locale) =>
  value === undefined ? '–' : value.toLocaleString(locale, { maximumFractionDigits: 0 })
const monthName = (month: string, locale: Locale) =>
  new Intl.DateTimeFormat(locale, { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
    Date.parse(month.slice(0, 7) + '-01'),
  )

const size = 25
type Find<T> = { label: TableLabel; text: (row: T) => (string | null | undefined)[] }
// Search and order cover every saved row before paging and never load or buy data.
// Monthly series define no `sort` and no search, so they stay chronological.
export function Rows<T>({
  caption,
  rows,
  columns,
  id,
  find,
  selection,
}: {
  caption: string
  rows: T[]
  columns: Column<T>[]
  id: (row: T) => string
  find?: Find<T>
  // Receives the rows on screen. A selection outside this table survives search, order and pages.
  selection?: ((shown: T[]) => ReactNode) | undefined
}) {
  const { t, locale } = usePage()
  const [page, show] = useState(1)
  const [query, search] = useState('')
  const [sort, order] = useState<TableSort>()
  const sortable = columns.filter((column) => column.sort)
  const list = arrangeRows(rows, {
    query,
    ...(find && { text: find.text }),
    key: columns.find((column) => column.id === sort?.column)?.sort,
    descending: sort?.descending ?? false,
    locale,
  })
  const current = pageWithin(page, list.length, size)
  const shown = list.slice((current - 1) * size, current * size)
  const searching = !!find && query.trim() !== ''
  function arrange(next: TableSort | undefined) {
    order(next)
    show(1)
  }
  function lookFor(value: string) {
    search(value)
    show(1)
  }
  return (
    <>
      {rows.length > 1 && (find || sortable.length > 0) && (
        <div className="feature-row mr-rival">
          {find && <Field label={t(find.label)} value={query} maxLength={200} change={lookFor} />}
          {sortable.length > 0 && (
            <Select
              label={t('mrtSort')}
              value={sort ? sort.column + ':' + (sort.descending ? 'desc' : 'asc') : ''}
              options={[
                { value: '', label: t('mrtOriginal') },
                ...sortable.flatMap((column) => [
                  { value: column.id + ':desc', label: t('mrtDown', { name: column.title }) },
                  { value: column.id + ':asc', label: t('mrtUp', { name: column.title }) },
                ]),
              ]}
              change={(value) => {
                const [column = '', direction] = value.split(':')
                arrange(column ? { column, descending: direction === 'desc' } : undefined)
              }}
            />
          )}
          {find && (
            <span className="sub" role="status">
              {searching ? t('mrtHits', { n: list.length, total: rows.length }) : ''}
            </span>
          )}
        </div>
      )}
      {selection?.(shown)}
      <div className="feature-data mr-table">
        <DataTable
          caption={caption}
          rows={shown}
          columns={columns}
          identify={id}
          serverSort={{
            column: sort?.column ?? '',
            descending: sort?.descending ?? false,
            // A new column starts with the largest numbers or with A to Z.
            change: (column, descending) =>
              arrange({
                column,
                descending:
                  column === sort?.column
                    ? descending
                    : !!columns.find((item) => item.id === column)?.numeric,
              }),
          }}
          empty={
            searching ? (
              <Notice
                icon="search"
                title={t('mrtNone')}
                description={t('mrtNoneHint')}
                action={
                  <Button variant="ghost" icon="close" onClick={() => lookFor('')}>
                    {t('mrtClear')}
                  </Button>
                }
              />
            ) : (
              <p className="sub">{t('mlEmpty')}</p>
            )
          }
        />
        {list.length > size && <Pages page={current} total={list.length} limit={size} change={show} />}
      </div>
    </>
  )
}

export function Address({ url }: { url: string }) {
  return (
    <a href={url} target="_blank" rel="noopener noreferrer">
      {url}
    </a>
  )
}

type Month<T> = { month: string; row: T | null }
type Part = { id: string; label: string }
// One bar per month. A missing month stays empty instead of joining its neighbours.
// Stacked parts use the ranking colours and show only known values. Unknown parts stay out.
export function MonthBars<T>({
  name,
  series,
  read,
  parts,
}: {
  name: string
  series: Month<T>[]
  read: (row: T) => readonly (number | undefined)[]
  parts?: readonly Part[]
}) {
  const { t, locale } = usePage()
  const stacks = series.map(({ month, row }) => {
    const values = row ? read(row) : []
    return { month, values, ...stackTotal(values) }
  })
  const top = Math.max(1, ...stacks.map(({ total }) => total ?? 0))
  const first = series[0]
  const last = series.at(-1)
  if (!first || !last) return null
  const filled = stacks.filter(({ total }) => total !== undefined).length
  const partial = stacks.filter((stack) => stack.partial).length
  const coverage = parts
    ? [
        t('mrStackCoverage', { n: filled, total: series.length }),
        partial ? t('mrStackPartial', { n: partial }) : '',
      ]
        .filter(Boolean)
        .join(' ')
    : ''
  const label = [
    t('mrTrend', { name }),
    monthName(first.month, locale) + ' – ' + monthName(last.month, locale),
    parts?.map((part) => part.label).join(', '),
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <>
      <svg
        className="mr-chart"
        viewBox={'0 0 ' + series.length + ' 1'}
        preserveAspectRatio="none"
        role="img"
        aria-label={coverage ? label + '. ' + coverage : label}
      >
        {stacks.map(({ month, values }, i) => {
          let base = 1
          return values.map((n, k) => {
            if (!n) return null
            const height = n / top
            base -= height
            const part = parts?.[k]
            // A path keeps the part colour. Plain bars keep the chart colour.
            return part ? (
              <path
                key={month + part.id}
                className={'rn-' + part.id}
                d={'M' + (i + 0.1) + ' ' + base + 'h0.8v' + height + 'h-0.8z'}
              />
            ) : (
              <rect key={month + k} x={i + 0.1} width={0.8} y={base} height={height} />
            )
          })
        })}
      </svg>
      {parts && (
        <>
          <div role="group" aria-label={name} className="rn-legend sub">
            {parts.map(({ id, label }) => (
              <span key={id}>
                <i className={'rn-' + id} />
                {label}
              </span>
            ))}
          </div>
          <p className="sub">{coverage}</p>
        </>
      )}
    </>
  )
}
export function monthColumn<T>(t: Translate, locale: Locale): Column<Month<T>> {
  return {
    id: 'month',
    title: t('mrMonth'),
    mobile: true,
    display: ({ month, row }) => (
      <>
        {monthName(month, locale)}
        {!row && <span className="sub"> · {t('mrNoValue')}</span>}
      </>
    ),
  }
}
export function value<T>(
  id: string,
  title: string,
  read: (row: T) => number | undefined,
  locale: Locale,
  mobile = false,
): Column<Month<T>> {
  return {
    id,
    title,
    mobile,
    numeric: true,
    display: ({ row }) => (row ? count(read(row), locale) : '–'),
  }
}
