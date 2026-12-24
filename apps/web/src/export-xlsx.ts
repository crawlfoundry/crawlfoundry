import { localDay, type Cell, type ColumnKind } from './export-data.ts'

// A small XLSX writer: a ZIP compressed by the browser with every text as an
// inline string, so a text can never become a formula. Numbers and days are
// real values. The header row is fixed and has filters.
export type Sheet = {
  name: string
  columns: { label: string; kind: ColumnKind; width: number }[]
  rows: Cell[][]
}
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
function checksum(bytes: Uint8Array) {
  let value = 0xffffffff
  for (const byte of bytes) value = (crcTable[(value ^ byte) & 255] ?? 0) ^ (value >>> 8)
  return (value ^ 0xffffffff) >>> 0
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
function sheetXml({ columns, rows }: Sheet) {
  const widths = columns.map(
    ({ width }, i) => `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`,
  )
  const head = columns.map(({ label }, i) => inline(columnName(i) + '1', label, ' s="1"'))
  const body = rows.map((row, y) => {
    const cells = row.map((value, x) =>
      cellXml(columnName(x) + String(y + 2), value, columns[x]?.kind ?? 'text'),
    )
    return `<row r="${y + 2}">${cells.join('')}</row>`
  })
  return [
    `${declaration}<worksheet xmlns="${main}"><sheetViews><sheetView workbookViewId="0">`,
    '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>',
    `<cols>${widths.join('')}</cols><sheetData><row r="1">${head.join('')}</row>`,
    ...body,
    `</sheetData><autoFilter ref="A1:${columnName(columns.length - 1)}${rows.length + 1}"/></worksheet>`,
  ].join('')
}
function sheetNames(sheets: Sheet[]) {
  return sheets.map(({ name }) => escaped(name.replace(/[[\]:*?/\\']/g, ' ').slice(0, 31)))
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
function parts(sheets: Sheet[]): [string, string][] {
  const names = sheetNames(sheets)
  const override = (path: string, type: string) =>
    `<Override PartName="/xl/${path}" ContentType="${mime}.${type}+xml"/>`
  const relation = (id: string, type: string, target: string) =>
    `<Relationship Id="${id}" Type="${relations}/${type}" Target="${target}"/>`
  const sheetPath = (index: number) => `worksheets/sheet${index + 1}.xml`
  const filters = sheets.map(
    ({ columns, rows }, i) =>
      `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">` +
      `'${names[i] ?? ''}'!$A$1:$${columnName(columns.length - 1)}$${rows.length + 1}</definedName>`,
  )
  return [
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
    [
      '_rels/.rels',
      `${declaration}<Relationships xmlns="${packages}relationships">` +
        relation('r1', 'officeDocument', 'xl/workbook.xml') +
        '</Relationships>',
    ],
    [
      'xl/workbook.xml',
      `${declaration}<workbook xmlns="${main}" xmlns:r="${relations}"><sheets>` +
        names.map((name, i) => `<sheet name="${name}" sheetId="${i + 1}" r:id="r${i + 1}"/>`).join('') +
        `</sheets><definedNames>${filters.join('')}</definedNames></workbook>`,
    ],
    [
      'xl/_rels/workbook.xml.rels',
      `${declaration}<Relationships xmlns="${packages}relationships">` +
        sheets.map((_, i) => relation('r' + String(i + 1), 'worksheet', sheetPath(i))).join('') +
        relation('styles', 'styles', 'styles.xml') +
        '</Relationships>',
    ],
    ['xl/styles.xml', styles],
    ...sheets.map((sheet, i): [string, string] => ['xl/' + sheetPath(i), sheetXml(sheet)]),
  ]
}
async function deflated(bytes: Uint8Array<ArrayBuffer>) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}
// 1 January 1980, the first day a ZIP entry can carry. Equal input gives equal files.
const zipDate = 0x00210000
export async function xlsx(sheets: Sheet[]) {
  const files: BlobPart[] = []
  const directory: BlobPart[] = []
  const encoder = new TextEncoder()
  let offset = 0
  let size = 0
  const entries = parts(sheets)
  for (const [name, text] of entries) {
    const path = encoder.encode(name)
    const raw = encoder.encode(text)
    const packed = await deflated(raw)
    const crc = checksum(raw)
    const describe = (view: DataView, at: number) => {
      view.setUint16(at, 20, true)
      view.setUint16(at + 2, 0x800, true)
      view.setUint16(at + 4, 8, true)
      view.setUint32(at + 6, zipDate, true)
      view.setUint32(at + 10, crc, true)
      view.setUint32(at + 14, packed.length, true)
      view.setUint32(at + 18, raw.length, true)
      view.setUint16(at + 22, path.length, true)
    }
    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true)
    describe(local, 4)
    const entry = new DataView(new ArrayBuffer(46))
    entry.setUint32(0, 0x02014b50, true)
    entry.setUint16(4, 20, true)
    describe(entry, 6)
    entry.setUint32(42, offset, true)
    files.push(local, path, packed)
    directory.push(entry, path)
    offset += 30 + path.length + packed.length
    size += 46 + path.length
  }
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, entries.length, true)
  end.setUint16(10, entries.length, true)
  end.setUint32(12, size, true)
  end.setUint32(16, offset, true)
  return new Blob([...files, ...directory, end], { type: mime + '.sheet' })
}
