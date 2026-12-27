import type {
  Chart,
  DocumentContent,
  PageColumn,
  PageRow,
  RowGroup,
  Source,
  Tone,
} from './export-data.ts'
import type { MarketTarget } from '@crawlfoundry/contracts/market-target'
import { targetPathText } from '@crawlfoundry/contracts/market-target'
import type { Locale, Translate } from './messages.ts'

// Small readings that several exported areas share.
export const within = (value: number | null, from: number, to: number) =>
  value !== null && value >= from && value <= to
export const cut = (text: string) => (text.length > 48 ? text.slice(0, 47).trimEnd() + '…' : text)
export const share = (part: number, whole: number, locale: Locale) =>
  (whole ? part / whole : 0).toLocaleString(locale, { style: 'percent' })
export const sumOf = <R>(rows: R[], read: (row: R) => number | null) =>
  rows.reduce((sum, row) => sum + (read(row) ?? 0), 0)
export const isoTime = (instant: number | null | undefined) =>
  instant == null ? null : new Date(instant).toISOString()

// The end of a file name for one folder or page, such as "-blog-seo".
export const targetFile = (target: MarketTarget | undefined) =>
  target
    ? '-' +
      (targetPathText(target.path)
        .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 60) || (target.scope === 'host' ? 'host' : 'home'))
    : ''

// The path of the own website. Another host keeps its name.
export function pagePath(url: string | null, domain: string) {
  if (!url || !URL.canParse(url)) return url
  const { hostname, pathname } = new URL(url)
  let path = pathname
  try {
    path = decodeURI(pathname)
  } catch {
    // A malformed escape stays as it is stored.
  }
  return hostname.replace(/^www\./, '') === domain.replace(/^www\./, '') ? path : hostname + path
}

type Band = [string, number, number, Tone]
export const positionBands: Band[] = [
  ['1–3', 1, 3, 1],
  ['4–10', 4, 10, 2],
  ['11–20', 11, 20, 3],
  ['21–50', 21, 50, 4],
  ['51–100', 51, 100, 5],
]
export const bandItems = <R>(bands: Band[], rows: R[], read: (row: R) => number | null) =>
  bands.map(([label, from, to, tone]) => ({
    label,
    tone,
    value: rows.filter((row) => within(read(row), from, to)).length,
  }))
export function positionChart<R>(
  ranked: R[],
  read: (row: R) => number | null,
  t: Translate,
): Chart | undefined {
  if (!ranked.length) return undefined
  return {
    title: t('exkPositions'),
    unit: t('exkCountUnit'),
    kind: 'steps',
    items: [
      ...bandItems(positionBands, ranked, read),
      { label: t('exkUnranked'), tone: 0, value: ranked.filter((row) => read(row) === null).length },
    ],
  }
}

export function groupBy<R, K>(rows: R[], key: (row: R) => K | null | undefined) {
  const groups = new Map<K, R[]>()
  for (const row of rows) {
    const name = key(row)
    if (name == null) continue
    const list = groups.get(name)
    if (list) list.push(row)
    else groups.set(name, [row])
  }
  return groups
}

// From the first to the last day of the values, as one line. A calendar day
// belongs to no time zone, an instant to the one of the reader.
export function dayRange(values: (number | string | null | undefined)[], locale: Locale) {
  const known = values.filter((value) => value != null)
  if (!known.length) return null
  const instants = known.map((value) => (typeof value === 'string' ? Date.parse(value) : value))
  const format = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    ...(typeof known[0] === 'string' && { timeZone: 'UTC' }),
  })
  return format.formatRange(
    instants.reduce((a, b) => Math.min(a, b)),
    instants.reduce((a, b) => Math.max(a, b)),
  )
}
export function source(what: string, name: string, date: string | null): Source[] {
  return date === null ? [] : [{ what, source: name, date }]
}

type Place = { market: string; language: string; device: string; location: string | null }
// One line for one market. Several markets are named as such.
export function marketScope(places: (Place | null)[], locale: Locale, t: Translate) {
  const names = new Set(
    places.map((place) => {
      if (!place) return ''
      const region = new Intl.DisplayNames(locale, { type: 'region' }).of(place.market.toUpperCase())
      const language = new Intl.DisplayNames(locale, { type: 'language' }).of(place.language)
      const device = t(place.device === 'mobile' ? 'kwMobile' : 'kwDesktop')
      return [place.location, region, language, device].filter(Boolean).join(', ')
    }),
  )
  const [only] = names
  return names.size === 1 && only ? only : t('exkManyMarkets')
}

type Listing<R> = {
  // Every chosen row in the order of the document.
  rows: R[]
  limit: number
  page: (row: R) => PageRow
  // The state a row is listed under, in the order of the headings.
  state: (row: R) => string
  states: [string, string][]
  note: (rows: R[]) => string
  title: string
  columns: PageColumn[]
  groupColumns: PageColumn[]
  more: (part: { shown: string; count: string }) => string
  locale: Locale
  t: Translate
}
// The list of a document grouped by state. A heading of a shortened list says
// how much of its group it shows.
export function listing<R>(options: Listing<R>): Pick<DocumentContent, 'list' | 'groups' | 'more'> {
  const { rows, limit, page, state, states, note, title, columns, groupColumns, locale, t } = options
  const n = (value: number) => value.toLocaleString(locale)
  const listed = rows.slice(0, limit)
  const part = { shown: n(listed.length), count: n(rows.length) }
  const items = states.flatMap(([key, name]): RowGroup[] => {
    const all = rows.filter((row) => state(row) === key)
    const some = listed.filter((row) => state(row) === key)
    if (!some.length) return []
    return [
      {
        name,
        rows: some.map(page),
        note:
          some.length < all.length
            ? t('exdPartOf', { shown: n(some.length), count: n(all.length) })
            : note(all),
      },
    ]
  })
  const only = items.length === 1 ? items[0] : undefined
  const cutOff = listed.length < rows.length
  return {
    list: {
      title,
      note: cutOff ? t('exkListNote', part) : n(rows.length),
      columns,
      rows: listed.map(page),
    },
    groups: { columns: groupColumns, items: only ? [{ ...only, name: title }] : items },
    more: cutOff ? options.more(part) : null,
  }
}
// The columns these rows have a value for, at most as many as the page has room for. Those named
// first in `order` go before the others. Figures keep their width, texts share what is left.
export function filledColumns(
  columns: PageColumn[],
  rows: PageRow[],
  { order, most, width }: { order: string[]; most: number; width: number },
) {
  const filled = (key: string) =>
    rows.some((row) => (key === 'course' ? row.course : row.cells[key] != null))
  const kept = new Set(order.filter(filled).slice(0, most))
  const shown = columns.filter((column) => kept.has(column.key))
  const isText = ({ kind }: PageColumn) => kind === 'text' || kind === 'path'
  const sum = (list: PageColumn[]) => list.reduce((total, column) => total + column.width, 0)
  const share = (width - sum(shown.filter((column) => !isText(column)))) / sum(shown.filter(isText))
  return shown.map((column) =>
    isText(column) ? { ...column, width: Math.floor(column.width * share) } : column,
  )
}
export const numberColumn = (key: string, label: string, width: number, unit?: string): PageColumn => ({
  key,
  label,
  width,
  kind: 'number',
  ...(unit && { unit }),
})
