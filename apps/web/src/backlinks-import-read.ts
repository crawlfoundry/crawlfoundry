import { domainKey, searchImportRows } from '@crawlfoundry/contracts/backlinks'
import { PublicPage } from '@crawlfoundry/contracts/keywords'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'

// Reads the three files of the Search Console link report ("Top linking sites",
// "Latest links", "Top linked pages") as CSV, also inside the ZIP of the export.
// Column names are recognised in German and English. Nothing leaves the browser
// before the person imports.

export type SearchFileKind = 'sites' | 'links' | 'pages'
export type SearchSite = { domain: string; pages: number | null; targets: number | null }
export type SearchLink = { from: string; seen: string | null }
export type SearchPage = { url: string; links: number; domains: number | null }
export type SearchFile = {
  name: string
  // The day in the file name, the suggested reference day of the import.
  date: string | null
  // Whether name and content belong to the website.
  site: 'match' | 'mismatch' | 'unknown'
  skipped: number
} & (
  | { kind: 'sites'; rows: SearchSite[] }
  | { kind: 'links'; rows: SearchLink[] }
  | { kind: 'pages'; rows: SearchPage[] }
)

const plain = (value: string) =>
  value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, ' ')
    .trim()
const column = (head: string[], ...names: RegExp[]) =>
  head.findIndex((h) => names.some((n) => n.test(h)))

export function parseCsv(text: string): string[][] {
  const source = text.replace(/^\uFEFF/u, '')
  const first = source.split(/\r?\n/u, 1)[0] ?? ''
  const delimiter = [',', ';', '\t'].toSorted(
    (a, b) => first.split(b).length - first.split(a).length,
  )[0]!
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < source.length; i++) {
    const char = source[i]!
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') {
        cell += '"'
        i++
      } else if (char === '"') quoted = false
      else cell += char
    } else if (char === '"' && cell === '') quoted = true
    else if (char === delimiter) {
      row.push(cell)
      cell = ''
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[i + 1] === '\n') i++
      row.push(cell)
      if (row.some((c) => c.trim())) rows.push(row)
      row = []
      cell = ''
    } else cell += char
  }
  row.push(cell)
  if (row.some((c) => c.trim())) rows.push(row)
  return rows
}

const count = (value: string | undefined) => {
  const digits = (value ?? '').replace(/[^\d]/gu, '')
  return digits ? Number(digits) : null
}
const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const germanMonths = ['jan', 'feb', 'mar', 'apr', 'mai', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dez']
const pad = (n: number) => String(n).padStart(2, '0')
const iso = (y: number, m: number, d: number) => {
  const day = `${y}-${pad(m)}-${pad(d)}`
  const parsed = new Date(day + 'T00:00:00Z')
  return parsed.getUTCMonth() + 1 === m && parsed.getUTCDate() === d ? day : null
}
export function readDay(value: string | undefined): string | null {
  const text = (value ?? '').trim().toLowerCase()
  let m = /^(\d{4})-(\d{2})-(\d{2})/u.exec(text)
  if (m) return iso(+m[1]!, +m[2]!, +m[3]!)
  m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/u.exec(text)
  if (m) return iso(+m[3]!, +m[2]!, +m[1]!)
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/u.exec(text)
  if (m) return iso(+m[3]!, +m[1]!, +m[2]!)
  m = /^([a-zäöü]{3})[a-zäöü]*\.? (\d{1,2}),? (\d{4})$/u.exec(text)
  if (m) {
    const month = months.indexOf(m[1]!) + 1 || germanMonths.indexOf(m[1]!.replace('ä', 'a')) + 1
    return month ? iso(+m[3]!, month, +m[2]!) : null
  }
  m = /^(\d{1,2})\.? ([a-zäöü]{3})[a-zäöü]*\.? (\d{4})$/u.exec(text)
  if (m) {
    const name = m[2]!.replace('ä', 'a')
    const month = germanMonths.indexOf(name) + 1 || months.indexOf(name) + 1
    return month ? iso(+m[3]!, month, +m[1]!) : null
  }
  return null
}

const page = (value: string | undefined) => {
  const raw = (value ?? '').trim()
  const parsed = PublicPage.safeParse(/^https?:\/\//iu.test(raw) ? raw : 'https://' + raw)
  return parsed.success ? parsed.data : null
}

// One file of the export: its kind from the column names, rows read and checked.
export function readSearchFile(name: string, text: string, domain: string): SearchFile | null {
  const table = parseCsv(text)
  const head = (table[0] ?? []).map(plain)
  const body = table.slice(1)
  const own = domainKey(domain)
  const date = readDay(/(\d{4}-\d{2}-\d{2})/u.exec(name)?.[1])
  const crawled = column(head, /crawl/u, /gecrawlt/u)
  const incoming = column(head, /^incoming links$/u, /^eingehende links$/u)
  const linkingPages = column(head, /^linking pages$/u, /^verweisende seiten$/u)
  let found: SearchFile | null = null
  let skipped = 0
  const fromName = (() => {
    const lower = name.toLowerCase()
    if (own && lower.includes(own)) return 'match' as const
    return /[a-z0-9-]+\.[a-z]{2,}(?=[-_ ])/u.test(lower) ? ('mismatch' as const) : ('unknown' as const)
  })()
  if (crawled >= 0) {
    const at = column(head, /^(linking page|verweisende seite|latest links|neueste links|url|link)$/u)
    const url = at >= 0 ? at : crawled === 0 ? 1 : 0
    const rows: SearchLink[] = []
    for (const row of body) {
      const from = page(row[url])
      if (!from || domainKey(from) === own) skipped++
      else rows.push({ from, seen: readDay(row[crawled]) })
    }
    found = { kind: 'links', rows, name, date, site: fromName, skipped }
  } else if (incoming >= 0) {
    const at = column(
      head,
      /^(target page|top linked pages|zielseite|top verlinkte seiten|url|page|seite)$/u,
    )
    const sites = column(head, /^(linking sites|verweisende websites)$/u)
    const rows: SearchPage[] = []
    let foreign = 0
    for (const row of body) {
      const url = page(row[at >= 0 ? at : 0])
      const links = count(row[incoming])
      if (!url || links === null) skipped++
      else if (domainKey(url) !== own) foreign++
      else rows.push({ url, links, domains: sites >= 0 ? count(row[sites]) : null })
    }
    skipped += foreign
    const site = foreign > 0 && rows.length === 0 ? 'mismatch' : rows.length ? 'match' : fromName
    found = {
      kind: 'pages',
      rows,
      name,
      date,
      site: fromName === 'mismatch' ? 'mismatch' : site,
      skipped,
    }
  } else if (linkingPages >= 0) {
    const at = column(head, /^(site|website|top linking sites|top verweisende websites|domain)$/u)
    const targets = column(head, /^(target pages|zielseiten)$/u)
    const rows: SearchSite[] = []
    for (const row of body) {
      const raw = (row[at >= 0 ? at : 0] ?? '').trim().toLowerCase()
      const host = WebsiteDomain.safeParse(
        raw
          .replace(/^https?:\/\//u, '')
          .replace(/[/:].*$/u, '')
          .replace(/\.+$/u, ''),
      )
      if (!host.success || domainKey(host.data) === own) skipped++
      else
        rows.push({
          domain: host.data.replace(/^www\./u, ''),
          pages: count(row[linkingPages]),
          targets: targets >= 0 ? count(row[targets]) : null,
        })
    }
    found = { kind: 'sites', rows, name, date, site: fromName, skipped }
  }
  if (!found) return null
  if (found.rows.length > searchImportRows) {
    found.skipped += found.rows.length - searchImportRows
    found.rows.length = searchImportRows
  }
  return found
}

// The CSV files inside a ZIP archive, read from its central directory.
export async function unzip(data: ArrayBuffer) {
  const view = new DataView(data)
  const bytes = new Uint8Array(data)
  let end = -1
  for (let i = data.byteLength - 22; i >= Math.max(0, data.byteLength - 65557); i--)
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i
      break
    }
  if (end < 0) return []
  const entries = view.getUint16(end + 10, true)
  let at = view.getUint32(end + 16, true)
  const files: { name: string; text: string }[] = []
  for (let n = 0; n < entries && at + 46 <= data.byteLength; n++) {
    if (view.getUint32(at, true) !== 0x02014b50) break
    const method = view.getUint16(at + 10, true)
    const size = view.getUint32(at + 20, true)
    const nameLength = view.getUint16(at + 28, true)
    const extra = view.getUint16(at + 30, true)
    const comment = view.getUint16(at + 32, true)
    const local = view.getUint32(at + 42, true)
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength))
    at += 46 + nameLength + extra + comment
    if (!/\.csv$/iu.test(name) || size > 8_000_000) continue
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true)
    const raw = bytes.slice(start, start + size)
    let content: Uint8Array
    if (method === 0) content = raw
    else if (method === 8)
      content = new Uint8Array(
        await new Response(
          new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw')),
        ).arrayBuffer(),
      )
    else continue
    files.push({ name: name.split('/').pop() ?? name, text: new TextDecoder().decode(content) })
  }
  return files
}

export const searchFileBytes = 4_000_000
// Every chosen file or archive, each CSV read once. Unknown files are named.
export async function readSearchFiles(list: File[], domain: string) {
  const found: SearchFile[] = []
  const unknown: string[] = []
  for (const file of list) {
    if (file.size > searchFileBytes) {
      unknown.push(file.name)
      continue
    }
    const texts = /\.zip$/iu.test(file.name)
      ? (await unzip(await file.arrayBuffer())).map((f) => ({ ...f, name: file.name + ' · ' + f.name }))
      : [{ name: file.name, text: await file.text() }]
    if (!texts.length) unknown.push(file.name)
    for (const { name, text } of texts) {
      const read = readSearchFile(name, text, domain)
      if (read) found.push(read)
      else unknown.push(name)
    }
  }
  return { found, unknown }
}
