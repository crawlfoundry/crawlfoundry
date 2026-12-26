// Tables for people and programs: CSV cells and Excel files. The browser and the server use this one
// writer. It is given its rows page by page and never holds a whole file, so a large export
// takes no more memory than one page.
export type Cell = string | number | null
export type ColumnKind = 'text' | 'number' | 'date'
export type SheetColumn = { label: string; kind: ColumnKind; width: number }
export type Pages<T> = Iterable<T[]> | AsyncIterable<T[]>
export type Sheet = { name: string; columns: SheetColumn[]; pages: Pages<Cell[]> }

// The day of an instant in the reader's time zone. A plain day stays as it is.
export function localDay(instant: string) {
  if (/^\d{4}-\d\d-\d\d$/.test(instant)) return instant
  const at = new Date(instant)
  return [at.getFullYear(), at.getMonth() + 1, at.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-')
}

// Quoting alone does not prevent spreadsheet software from executing formulas.
export function csvCell(value: Cell) {
  if (value === null) return ''
  const text = String(value)
  const safe = typeof value === 'string' && /^[\s\uFEFF]*[=\-+@\t\r\n]/u.test(text) ? "'" + text : text
  return '"' + safe.replaceAll('"', '""') + '"'
}
export const csvRow = (cells: Cell[]) => cells.map(csvCell).join(',') + '\r\n'

// An Excel file is a ZIP with every text as an inline string, so a text can never become a
// formula. Numbers and days are real values. The header row is fixed and has filters.
export const xlsxType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const relations = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const packages = 'http://schemas.openxmlformats.org/package/2006/'
const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml'

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  return value >>> 0
})
function checksum(value: number, bytes: Uint8Array) {
  for (const byte of bytes) value = (crcTable[(value ^ byte) & 255] ?? 0) ^ (value >>> 8)
  return value
}
const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }
// XML 1.0 knows no control characters except tab and line breaks.
function escaped(text: string) {
  return text
    .replace(
      /[^\t\n\r\u0020-\ufffd]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g,
      '',
    )
    .replace(/[&<>"]/g, (char) => entities[char] ?? '')
}
export function columnName(index: number): string {
  const rest = Math.floor(index / 26)
  return (rest ? columnName(rest - 1) : '') + String.fromCharCode(65 + (index % 26))
}
const longestText = 32767
const inline = (at: string, text: string, style = '') =>
  `<c r="${at}"${style} t="inlineStr"><is><t xml:space="preserve">${escaped(text.slice(0, longestText))}</t></is></c>`
function cellXml(at: string, value: Cell, kind: ColumnKind) {
  if (value === null) return ''
  if (typeof value === 'number')
    return `<c r="${at}" s="${Number.isInteger(value) ? 2 : 3}"><v>${value}</v></c>`
  if (kind !== 'date') return inline(at, value)
  const serial = Math.round(Date.parse(localDay(value) + 'T00:00:00Z') / 86400000) + 25569
  return `<c r="${at}" s="4"><v>${serial}</v></c>`
}
// Excel reads at most 1,048,576 rows of a sheet. A longer list goes on in another one.
export const sheetRows = 1_000_000
type Part = { name: string; columns: SheetColumn[]; rows: number }
// Writes the rows of one sheet and says whether pages are left for the next.
async function* sheetXml(part: Part, pages: AsyncIterator<Cell[][]>, rest: { rows: Cell[][] | null }) {
  const { columns } = part
  const widths = columns.map(
    ({ width }, i) => `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`,
  )
  const head = columns.map(({ label }, i) => inline(columnName(i) + '1', label, ' s="1"'))
  yield [
    `${declaration}<worksheet xmlns="${main}"><sheetViews><sheetView workbookViewId="0">`,
    '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>',
    `<cols>${widths.join('')}</cols><sheetData><row r="1">${head.join('')}</row>`,
  ].join('')
  while (rest.rows) {
    const rows = rest.rows.slice(0, sheetRows - part.rows)
    yield rows
      .map((row, y) => {
        const line = String(part.rows + y + 2)
        const cells = row.map((value, x) =>
          cellXml(columnName(x) + line, value, columns[x]?.kind ?? 'text'),
        )
        return `<row r="${line}">${cells.join('')}</row>`
      })
      .join('')
    part.rows += rows.length
    if (rows.length < rest.rows.length) {
      rest.rows = rest.rows.slice(rows.length)
      break
    }
    const next = await pages.next()
    rest.rows = next.done ? null : next.value
  }
  yield `</sheetData><autoFilter ref="A1:${columnName(columns.length - 1)}${part.rows + 1}"/></worksheet>`
}
function sheetNames(parts: Part[]) {
  return parts.map(({ name }) => escaped(name.replace(/[[\]:*?/\\']/g, ' ').slice(0, 31)))
}
const styles = [
  `${declaration}<styleSheet xmlns="${main}">`,
  '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>',
  '<font><b/><sz val="11"/><name val="Calibri"/></font></fonts>',
  '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>',
  '<fill><patternFill patternType="solid"><fgColor rgb="FFEDF2F6"/></patternFill></fill></fills>',
  '<borders count="1"><border/></borders>',
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
  '<cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
  '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>',
  // Built-in formats: whole number, two decimals, day in the reader's locale.
  ...[3, 4, 14].map(
    (format) =>
      `<xf numFmtId="${format}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`,
  ),
  '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
].join('')
const sheetPath = (index: number) => `worksheets/sheet${index + 1}.xml`
const relation = (id: string, type: string, target: string) =>
  `<Relationship Id="${id}" Type="${relations}/${type}" Target="${target}"/>`
const relationships = (list: string[]) =>
  `${declaration}<Relationships xmlns="${packages}relationships">${list.join('')}</Relationships>`
// Written after the sheets, because only then their number and length are known.
function book(sheets: Part[]): [string, string][] {
  const names = sheetNames(sheets)
  const override = (path: string, type: string) =>
    `<Override PartName="/xl/${path}" ContentType="${mime}.${type}+xml"/>`
  const filters = sheets.map(
    ({ columns, rows }, i) =>
      `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">` +
      `'${names[i] ?? ''}'!$A$1:$${columnName(columns.length - 1)}$${rows + 1}</definedName>`,
  )
  return [
    [
      'xl/workbook.xml',
      `${declaration}<workbook xmlns="${main}" xmlns:r="${relations}"><sheets>` +
        names.map((name, i) => `<sheet name="${name}" sheetId="${i + 1}" r:id="r${i + 1}"/>`).join('') +
        `</sheets><definedNames>${filters.join('')}</definedNames></workbook>`,
    ],
    [
      'xl/_rels/workbook.xml.rels',
      relationships([
        ...sheets.map((_, i) => relation('r' + String(i + 1), 'worksheet', sheetPath(i))),
        relation('styles', 'styles', 'styles.xml'),
      ]),
    ],
    [
      '[Content_Types].xml',
      `${declaration}<Types xmlns="${packages}content-types">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        override('workbook.xml', 'sheet.main') +
        override('styles.xml', 'styles') +
        sheets.map((_, i) => override(sheetPath(i), 'worksheet')).join('') +
        '</Types>',
    ],
  ]
}

type Bytes = Uint8Array<ArrayBuffer>
async function* iterate<T>(source: Iterable<T> | AsyncIterable<T>) {
  yield* source
}
// 1 January 1980, the first day a ZIP entry can carry. Equal input gives equal files.
const zipDate = 0x00210000
const encoder = new TextEncoder()
const bytes = (view: DataView<ArrayBuffer>) => new Uint8Array(view.buffer)
// One compressed entry. Its size is only known at the end, so it follows the data.
async function* entry(
  name: string,
  text: Iterable<string> | AsyncIterable<string>,
  zip: { offset: number; directory: Bytes[] },
): AsyncGenerator<Bytes> {
  const path = encoder.encode(name)
  let crc = 0xffffffff
  let size = 0
  let packed = 0
  const sizes = (view: DataView, at: number) => {
    view.setUint32(at, (crc ^ 0xffffffff) >>> 0, true)
    view.setUint32(at + 4, packed, true)
    view.setUint32(at + 8, size, true)
  }
  const describe = (view: DataView, at: number) => {
    view.setUint16(at, 20, true)
    view.setUint16(at + 2, 0x808, true)
    view.setUint16(at + 4, 8, true)
    view.setUint32(at + 6, zipDate, true)
    view.setUint16(at + 22, path.length, true)
  }
  const local = new DataView(new ArrayBuffer(30))
  local.setUint32(0, 0x04034b50, true)
  describe(local, 4)
  yield bytes(local)
  yield path
  const source = iterate(text)
  const reader = new ReadableStream<Bytes>({
    async pull(controller) {
      const next = await source.next()
      if (next.done) {
        controller.close()
        return
      }
      const raw = encoder.encode(next.value)
      crc = checksum(crc, raw)
      size += raw.length
      controller.enqueue(raw)
    },
    async cancel() {
      await source.return()
    },
  })
    .pipeThrough(new CompressionStream('deflate-raw'))
    .getReader()
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      packed += part.value.length
      yield part.value
    }
  } finally {
    // Ends the source as well when the reader of the file goes away.
    await reader.cancel()
  }
  const end = new DataView(new ArrayBuffer(16))
  end.setUint32(0, 0x08074b50, true)
  sizes(end, 4)
  yield bytes(end)
  const listed = new DataView(new ArrayBuffer(46))
  listed.setUint32(0, 0x02014b50, true)
  listed.setUint16(4, 20, true)
  describe(listed, 6)
  sizes(listed, 16)
  listed.setUint32(42, zip.offset, true)
  zip.directory.push(bytes(listed), path)
  zip.offset += 46 + path.length + packed
}
export async function* xlsxFile(sheets: Iterable<Sheet>): AsyncGenerator<Bytes> {
  const zip = { offset: 0, directory: [] as Bytes[] }
  yield* entry(
    '_rels/.rels',
    [relationships([relation('r1', 'officeDocument', 'xl/workbook.xml')])],
    zip,
  )
  yield* entry('xl/styles.xml', [styles], zip)
  const parts: Part[] = []
  for (const { name, columns, pages } of sheets) {
    const source = iterate(pages)
    try {
      const first = await source.next()
      const rest = { rows: first.done ? [] : first.value } as { rows: Cell[][] | null }
      for (let n = 1; n === 1 || rest.rows; n++) {
        const part = { name: n === 1 ? name : `${name.slice(0, 26)} ${n}`, columns, rows: 0 }
        parts.push(part)
        yield* entry('xl/' + sheetPath(parts.length - 1), sheetXml(part, source, rest), zip)
      }
    } finally {
      await source.return()
    }
  }
  for (const [name, text] of book(parts)) yield* entry(name, [text], zip)
  yield* zip.directory
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, zip.directory.length / 2, true)
  end.setUint16(10, zip.directory.length / 2, true)
  end.setUint32(
    12,
    zip.directory.reduce((sum, { length }) => sum + length, 0),
    true,
  )
  end.setUint32(16, zip.offset, true)
  yield bytes(end)
}
