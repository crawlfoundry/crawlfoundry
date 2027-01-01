import { amountOf } from './order-money-data.ts'
import {
  ClickCurrency,
  Description,
  ImportKeywords,
  importLimit,
  importRows,
  Intent,
  type ImportResult,
  type KeywordId,
  normalize,
  KeywordInput,
  ReadingInput,
  type RefusedEntry,
  Statistics,
} from '@crawlfoundry/contracts/keywords'
import { readDay } from './backlinks-import-read.ts'
import { RowError } from './delimited.ts'

// Reads keywords from a CSV file, a table copied out of a spreadsheet or a plain
// list. A bad row is named and left out, the others stay. The browser sends the
// result in requests of importLimit keywords.
export { importRows }
export const importBytes = 4_000_000

type Entries = ImportKeywords['entries']
export type Row = { line: number; cells: string[]; malformed?: boolean }
// Column index per role. A role without a column stays out.
export type Mapping = Partial<Record<Role, number>>
export type Refused = { line: number; text: string; role: Role | 'row'; value: string }
export type Duplicate = { line: number; text: string; first: number }

const missing = /^(?:[-–—]|n\/?a)?$/iu
const whole = (text: string) => {
  const grouped = /^\d{1,3}(?:[.,'’\s]\d{3})+$/u.test(text)
  const digits = grouped ? text.replace(/\D/gu, '') : text
  return /^\d+$/u.test(digits) ? Number(digits) : Number.NaN
}
const percent = (text: string) => {
  const digits = /^(\d{1,3}(?:[.,]\d+)?)\s*%?$/u.exec(text)?.[1]
  return digits ? Math.round(Number(digits.replace(',', '.'))) : Number.NaN
}
// A price such as 1,23 or 1.234,56 in cents. The last separator is the decimal one.
const cents = (text: string) => {
  const digits = /^(?:[€$£]|[A-Z]{3})?\s*([\d.,]+)\s*(?:[€$£]|[A-Z]{3})?$/iu.exec(text)?.[1]
  if (!digits) return Number.NaN
  if (!/^(?:\d+|\d*[.,]\d+|\d{1,3}(?:\.\d{3})+,\d+|\d{1,3}(?:,\d{3})+\.\d+)$/u.test(digits))
    return Number.NaN
  const at = Math.max(digits.lastIndexOf('.'), digits.lastIndexOf(','))
  const [units, fraction] = at < 0 ? [digits, ''] : [digits.slice(0, at), digits.slice(at + 1)]
  const wholePart = units.replace(/[.,]/gu, '') || '0'
  return amountOf(fraction ? wholePart + '.' + fraction : wholePart) ?? Number.NaN
}
const day = (text: string) => {
  const at = Date.parse(readDay(text) ?? '')
  return at <= Date.now() && ReadingInput.options[0].shape.observedAt.safeParse(at).success
    ? at
    : Number.NaN
}
export const currencies = ClickCurrency.options
export type Currency = (typeof currencies)[number]
const currency = (text: string) => currencies.find((c) => c === text.toUpperCase())
const months = (text: string) =>
  text.split(/\s+/u).map((item) => {
    const [month, volume = '', extra] = item.split('=')
    return { month: month + '-01', volume: extra === undefined ? whole(volume) : Number.NaN }
  })

// Column names of the own template and of common SEO exports, German and English.
const names = {
  keyword:
    /^(?:keywords?|keyword phrase|quer(?:y|ies)|top queries|search terms?|phrases?|begriffe?|suchbegriffe?|suchanfragen?|häufigste suchanfragen)$/u,
  topic: /^(?:topic|parent topic|thema|cluster)$/u,
  volume: /^(?:(?:search )?volume|(?:such)?volumen|avg\.? monthly searches)$/u,
  difficulty: /^(?:kd(?: ?%)?|(?:keyword )?difficulty|schwierigkeit)$/u,
  competition: /^(?:competition(?: index)?|anzeigenwettbewerb)$/u,
  cpc: /^(?:cpc|cost per click|klickpreis)$/u,
  cpc_minor: /^cpc minor$/u,
  currency: /^(?:currency|währung)$/u,
  intent: /^(?:(?:search )?intent|suchabsicht|suchintention)$/u,
  date: /^(?:date|datum|stand|last update|metrics at)$/u,
  trend: /^trend$/u,
}
export type Role = keyof typeof names
export const roles = Object.keys(names) as Role[]
const roleOf = (head: string) => {
  const name = head
    .toLowerCase()
    .replace(/\(.*\)/u, '')
    .replace(/[_\s-]+/gu, ' ')
    .trim()
  return roles.find((role) => names[role].test(name))
}
const readable: Record<Role, (text: string) => boolean> = {
  keyword: () => true,
  topic: (text) => Description.safeParse(text).success,
  volume: (text) => whole(text) >= 0,
  difficulty: (text) => percent(text) <= 100,
  competition: (text) => whole(text) <= 100,
  cpc: (text) => cents(text) >= 0,
  cpc_minor: (text) => whole(text) >= 0,
  currency: (text) => !!currency(text),
  intent: (text) => Intent.safeParse(text.toLowerCase()).success,
  date: (text) => day(text) >= 0,
  trend: (text) => months(text).every((m) => m.volume >= 0),
}

// Filled rows with the line they start on. A quoted cell may span lines.
export function readRows(text: string, head?: boolean): Row[] {
  const source = text.replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n')
  const first = source.split('\n', 1)[0] ?? ''
  const delimiter = [',', ';', '\t'].toSorted((a, b) => first.split(b).length - first.split(a).length)[0]
  const rows: Row[] = []
  let cells: string[] = []
  let cell = ''
  let quoted = false
  let closed = false
  let malformed = false
  let line = 1
  let start = 1
  for (let i = 0; i <= source.length; i++) {
    const char = source[i] ?? '\n'
    if (quoted) {
      if (char === '\n') line++
      if (char !== '"') cell += char
      else if (source[i + 1] === '"') {
        cell += '"'
        i++
      } else {
        quoted = false
        closed = true
      }
    } else if (char === '"' && !closed && !cell.trim()) {
      cell = ''
      quoted = true
    } else if (char === delimiter || char === '\n') {
      closed = false
      cells.push(cell.trim())
      cell = ''
      if (char === '\n') {
        if (malformed || cells.some(Boolean))
          rows.push({ line: start, cells, ...(malformed && { malformed }) })
        malformed = false
        cells = []
        start = ++line
      }
    } else if (closed) {
      if (char.trim()) malformed = true
    } else cell += char
  }
  // An open quote swallows the rest of the file.
  if (quoted) throw new RowError(start)
  const width = rows[0]?.cells.length
  if (width && (head ?? hasHead(rows))) {
    for (const row of rows)
      if (row.cells.length > width && row.cells.slice(width).some(Boolean)) row.malformed = true
  }
  return rows
}
export const readLines = (text: string): Row[] =>
  text.split(/\r\n?|\n/u).flatMap((value, i) => {
    const phrase = value.trim()
    return phrase ? [{ line: i + 1, cells: [phrase] }] : []
  })
// Spreadsheets put tabs between copied cells.
export const isTable = (text: string) => (text.split('\n', 1)[0] ?? '').includes('\t')
export const hasHead = (rows: Row[]) => !!rows[0]?.cells.some((cell) => roleOf(cell) === 'keyword')

// Skip unsupported formats such as "High" for ad competition until a person picks them.
export function suggestMapping(rows: Row[], head: boolean): Mapping {
  if (!head) return { keyword: 0 }
  const mapping: Mapping = {}
  const sample = rows.slice(1, 51).filter((row) => !row.malformed)
  for (const [i, name] of (rows[0]?.cells ?? []).entries()) {
    const role = roleOf(name)
    if (!role || mapping[role] !== undefined) continue
    // Never hide a bad price, date or trend just because every sample is invalid.
    if (role === 'date' || role === 'cpc' || role === 'cpc_minor' || role === 'trend') {
      mapping[role] = i
      continue
    }
    const values = sample.map((row) => row.cells[i] ?? '').filter((v) => !missing.test(v))
    if (!values.length || values.some(readable[role])) mapping[role] = i
  }
  return mapping
}
const signs: Record<string, Currency> = { '€': 'EUR', $: 'USD', '£': 'GBP' }
const priceCodes = (text: string) =>
  (text.match(/[€$£]|[a-z]{3}/giu) ?? []).map((code) => signs[code] ?? currency(code))
export function firstCurrency(rows: Row[], price: number | undefined): Currency | undefined {
  if (price === undefined) return
  for (const row of rows) {
    if (row.malformed) continue
    const code = priceCodes(row.cells[price] ?? '')[0]
    if (code) return code
  }
  return undefined
}

// The currency in a column name such as "CPC (USD)".
export const headCurrency = (name = '') =>
  currencies.find((c) => new RegExp('\\b' + c + '\\b', 'u').test(name))

const measures = ['volume', 'difficulty', 'competition', 'cpc', 'cpc_minor', 'intent', 'trend'] as const
export function needsDate(mapping: Mapping, rows: Row[]) {
  if (!measures.some((role) => mapping[role] !== undefined)) return false
  const column = mapping.date
  return column === undefined || rows.some(({ cells }) => missing.test(cells[column] ?? ''))
}

export function readKeywords(
  rows: Row[],
  mapping: Mapping,
  // For rows without an own date or currency column.
  defaults: { date: string; currency: Currency },
): { entries: Entries; refused: Refused[]; duplicates: Duplicate[] } {
  const entries: Entries = []
  const refused: Refused[] = []
  const duplicates: Duplicate[] = []
  const seen = new Map<string, number>()
  for (const { line, cells, malformed } of rows) {
    const cell = (role: Role) => {
      const value = cells[mapping[role] ?? -1] ?? ''
      return missing.test(value) && role !== 'keyword' ? '' : value
    }
    const text = cell('keyword')
    const refuse = (role: Role, value = cell(role)) => refused.push({ line, text, role, value })
    if (malformed) {
      refused.push({ line, text, role: 'row', value: '' })
      continue
    }
    const phrase = KeywordInput.shape.phrase.safeParse(text)
    if (!phrase.success) {
      refuse('keyword')
      continue
    }
    const key = normalize(phrase.data)
    const first = seen.get(key)
    if (first !== undefined) {
      duplicates.push({ line, text, first })
      continue
    }
    const bad = roles.find((role) => cell(role) && !readable[role](cell(role)))
    if (bad) {
      refuse(bad)
      continue
    }
    const entry = { phrase: phrase.data, topic: cell('topic') || null }
    if (!measures.some(cell)) {
      seen.set(key, line)
      entries.push(entry)
      continue
    }
    const observedAt = day(cell('date') || defaults.date)
    if (Number.isNaN(observedAt)) {
      refuse('date')
      continue
    }
    const number = (role: Role, read: (text: string) => number) => (cell(role) ? read(cell(role)) : null)
    const minor = number('cpc', cents) ?? number('cpc_minor', whole)
    const code = currency(cell('currency')) ?? defaults.currency
    if (priceCodes(cell('cpc')).some((hint) => hint !== code)) {
      refuse('cpc')
      continue
    }
    const value = Statistics.safeParse({
      volume: number('volume', whole),
      difficulty: number('difficulty', percent),
      competition: number('competition', whole),
      cpc: minor === null ? null : { minor, currency: code },
      intent: cell('intent').toLowerCase() || null,
      trend: cell('trend') ? months(cell('trend')) : [],
    })
    if (!value.success) {
      const field = value.error.issues[0]?.path[0]
      if (field === 'cpc' && !cell('cpc')) refuse('cpc_minor')
      else refuse(roles.find((role) => role === field) ?? 'trend')
      continue
    }
    if (value.data.trend.some((m) => Date.parse(m.month) > observedAt)) {
      refuse('trend')
      continue
    }
    seen.set(key, line)
    entries.push({
      ...entry,
      metrics: ReadingInput.options[0].parse({
        kind: 'metrics',
        costCents: 0,
        observedAt,
        source: 'file',
        value: value.data,
      }),
    })
  }
  return { entries, refused, duplicates }
}

// refused: keywords the server left out, for example with other metrics for the same date.
export type Left = { phrase: string; reason: RefusedEntry['reason'] }
export type Sent = { count: number; ids: KeywordId[]; changed: number; refused: Left[] }
export const nothingSent: Sent = { count: 0, ids: [], changed: 0, refused: [] }
// Sends the remaining keywords request by request. The server saves each request
// in one step, leaves out what it refuses and changes nothing when it arrives twice, so an
// import may stop anywhere and continue or start over later.
export async function sendKeywords(
  send: (input: ImportKeywords) => Promise<ImportResult>,
  input: ImportKeywords,
  sent: Sent,
  progress: (sent: Sent) => void,
  stopped: () => boolean,
  both = false,
) {
  let done = sent
  const size = input.entries.length
  while (done.count < size * (both ? 2 : 1) && !stopped()) {
    const device = both ? (done.count < size ? 'desktop' : 'mobile') : input.device
    const offset = done.count % size
    const entries = input.entries.slice(offset, offset + importLimit)
    const {
      ids,
      changed,
      refused = [],
    } = await send(ImportKeywords.parse({ ...input, device, entries, skipRefused: true }))
    done = {
      count: done.count + entries.length,
      ids: [...done.ids, ...ids],
      changed: done.changed + changed,
      refused: [
        ...done.refused,
        ...refused.map(({ index, reason }) => ({ phrase: entries[index]?.phrase ?? '', reason })),
      ],
    }
    progress(done)
  }
  return done
}
