import type { MarketExport } from '@crawlfoundry/contracts/domain-profile'
import type { Locale } from './messages.ts'

// One export for every area. An area describes its columns and what a customer
// document says about its rows. Dialog, files and pages are shared.
export type Cell = string | number | null
export type ColumnKind = 'text' | 'number' | 'date'
export type ExportColumn<R> = {
  // Stable header of the CSV file. Other programs rely on it.
  key: string
  // Header for people, in the language of the app.
  label: string
  kind: ColumnKind
  width: number
  // Dates are ISO instants or days. The CSV file keeps codes, people read `shown`.
  value: (row: R) => Cell
  shown?: (row: R) => Cell
}
export type Source = { what: string; source: string; date: string }
export type ExportArea<R> = {
  title: string
  file: string
  // The analysed website when it is not the one of the workspace.
  domain?: string
  columns: ExportColumn<R>[]
  checks: (rows: R[]) => MarketExport[]
  sources: (rows: R[]) => Source[]
  content: (rows: R[], limit: number) => DocumentContent
  // Why the check may refuse this list and what helps. Without it the general reason.
  refused?: string
  // The rows for programs, with fixed names and lists as lists.
  json?: (rows: R[]) => unknown
}

export type PageRow = { id: string; cells: Record<string, Cell> }
export type PageColumn = {
  key: string
  label: string
  unit?: string
  kind: 'text' | 'path' | 'number' | 'position' | 'change' | 'bar'
  // Width in px of an A4 page at 96 dpi. The whole table has 682.
  width: number
}
export type Tone = 0 | 1 | 2 | 3 | 4 | 5
export type Chart = {
  title: string
  unit: string
  kind: 'bars' | 'steps'
  items: { label: string; value: number; tone?: Tone }[]
}
export type Figure = { label: string; value: string; note: string }
export type Statement = { title: string; text: string }
export type RowGroup = { name: string; note: string; rows: PageRow[] }
export type DocumentContent = {
  title: string
  scope: string
  figures: Figure[]
  statements: Statement[]
  charts: Chart[]
  lead: { title: string; rows: PageRow[] } | null
  list: { title: string; note: string; columns: PageColumn[]; rows: PageRow[] }
  groups: { columns: PageColumn[]; items: RowGroup[] }
  // Set when the document shows fewer rows than it counts.
  more: string | null
  explain: Statement[]
  sources: Source[]
}

// The day of an instant in the reader's time zone. A plain day stays as it is.
export function localDay(instant: string) {
  if (/^\d{4}-\d\d-\d\d$/.test(instant)) return instant
  const at = new Date(instant)
  return [at.getFullYear(), at.getMonth() + 1, at.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-')
}
export function dataRows<R>(columns: ExportColumn<R>[], rows: R[]) {
  return rows.map((row) => columns.map((column) => (column.shown ?? column.value)(row)))
}
export function csvTable<R>(columns: ExportColumn<R>[], rows: R[]) {
  return [
    columns.map((column) => column.key),
    ...rows.map((row) => columns.map((column) => column.value(row))),
  ]
}
// Tab separated for the clipboard. A pasted text must never run as a formula,
// and numbers need the decimal sign of the reader's spreadsheet.
export function clipboardTable<R>(columns: ExportColumn<R>[], rows: R[], locale: Locale) {
  const number = new Intl.NumberFormat(locale, { useGrouping: false, maximumFractionDigits: 10 })
  const day = new Intl.DateTimeFormat(locale, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'UTC',
  })
  const text = (value: string) =>
    (/^[\s\uFEFF]*[=\-+@]/u.test(value) ? "'" + value : value).replace(/[\t\r\n]+/g, ' ')
  const cell = (value: Cell, kind: ColumnKind) => {
    if (value === null) return ''
    if (typeof value === 'number') return number.format(value)
    return kind === 'date' ? day.format(new Date(localDay(value))) : text(value)
  }
  return [
    columns.map((column) => text(column.label)),
    ...dataRows(columns, rows).map((cells) =>
      cells.map((value, index) => cell(value, columns[index]?.kind ?? 'text')),
    ),
  ]
    .map((cells) => cells.join('\t'))
    .join('\n')
}

// Lines a text takes in a cell. Paths break anywhere, other texts between words.
export function lineCount(
  text: string,
  width: number,
  measure: (text: string) => number,
  anywhere = false,
) {
  // Leave out one narrow letter, because a line never fills to the last pixel.
  const room = width - 4
  if (anywhere) return Math.max(1, Math.ceil(measure(text) / room))
  let lines = 1
  let used = 0
  for (const word of text.match(/[^\s-]*[\s-]?/g) ?? []) {
    const size = measure(word.trimEnd())
    if (used && used + size > room) {
      lines++
      used = 0
    }
    if (size > room) {
      const extra = Math.ceil(size / room) - 1
      lines += extra
      used = size - extra * room
    } else used += measure(word)
  }
  return lines
}
export type RowHeight = (row: PageRow) => number
export function rowHeight(
  columns: PageColumn[],
  measure: (text: string) => number,
  base: number,
  line: number,
): RowHeight {
  const texts = columns.filter((column) => column.kind === 'text' || column.kind === 'path')
  return (row) => {
    const lines = texts.map((column) =>
      lineCount(String(row.cells[column.key] ?? ''), column.width - 8, measure, column.kind === 'path'),
    )
    return base + (Math.max(1, ...lines) - 1) * line
  }
}
// The leading rows that fit. A page with a fixed layout must not overflow.
export function fitting(rows: PageRow[], height: RowHeight, room: number) {
  let used = 0
  const end = rows.findIndex((row) => (used += height(row)) > room)
  return end < 0 ? rows : rows.slice(0, end)
}
export type PagePart = RowGroup & { again: boolean }
// Rows on fixed pages. A group never starts at the end of a page without rows,
// and a group that continues repeats its heading. Beside a heading in the margin
// a group keeps at least the height of that heading.
export function paginate(groups: RowGroup[], height: RowHeight, room: number, head: number, least = 0) {
  const pages: PagePart[][] = []
  let page: PagePart[] | undefined
  let used = 0
  for (const group of groups) {
    const first = group.rows.slice(0, 3).reduce((sum, row) => sum + height(row), 0)
    const start = head + Math.max(first, least)
    if (!page || used + start > room) {
      page = []
      pages.push(page)
      used = 0
    }
    let part: PagePart = { ...group, rows: [], again: false }
    page.push(part)
    used += head
    let body = 0
    for (const row of group.rows) {
      const size = height(row)
      if (used + size > room && part.rows.length) {
        part = { ...group, rows: [], again: true }
        page = [part]
        pages.push(page)
        used = head
        body = 0
      }
      part.rows.push(row)
      used += size
      body += size
    }
    used += Math.max(0, least - body)
  }
  return pages
}
