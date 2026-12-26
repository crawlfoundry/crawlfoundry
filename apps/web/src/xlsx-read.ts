import { readArchive } from './zip-read.ts'

// Reads the first visible sheet of an Excel workbook as CSV text, so an import has
// one reader for every file. Formulas are never evaluated, only their stored result
// counts. Rows keep their number, a message about row 12 means row 12 in Excel.
export const isWorkbook = (data: ArrayBuffer) =>
  data.byteLength > 4 && new DataView(data).getUint32(0, true) === 0x04034b50

const columnLimit = 100
const rowLimit = 100_000

// Tags may carry a namespace prefix, depending on the program that wrote the file.
const tag = (name: string) =>
  new RegExp(`<(?:\\w+:)?${name}(?=[\\s/>])([^>]*?)(?:/>|>([\\s\\S]*?)</(?:\\w+:)?${name}>)`, 'gu')
const elements = (xml: string, name: string) =>
  [...xml.matchAll(tag(name))].map(([, head = '', body = '']) => ({ head, body }))
const attribute = (head: string, name: string) =>
  decode(
    new RegExp(`(?:^|\\s)(?:\\w+:)?${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'u')
      .exec(head)
      ?.slice(1)
      .find((v) => v !== undefined) ?? '',
  )
const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
function decode(text: string) {
  return text.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|(\w+));/giu, (all, hex, digits, name) => {
    if (name) return named[name as string] ?? all
    const code = hex ? Number.parseInt(hex as string, 16) : Number(digits)
    return code <= 0x10ffff ? String.fromCodePoint(code) : ''
  })
}
// Rich text consists of several runs. Reading aids for Japanese are no content.
const textOf = (xml: string) =>
  elements(xml.replace(tag('rPh'), ''), 't')
    .map(({ body }) => decode(body))
    .join('')

type Look = 'plain' | 'date' | 'percent'
function looks(styles: string): Look[] {
  const formats = new Map(
    elements(styles, 'numFmt').map(({ head }) => [
      Number(attribute(head, 'numFmtId')),
      attribute(head, 'formatCode'),
    ]),
  )
  const [cells] = elements(styles, 'cellXfs')
  return elements(cells?.body ?? '', 'xf').map(({ head }) => {
    const id = Number(attribute(head, 'numFmtId'))
    // Without quoted text, colours and conditions only the format letters remain.
    const code = (formats.get(id) ?? '').replace(/"[^"]*"|\\.|\[[^\]]*\]/gu, '')
    if ((id >= 14 && id <= 17) || id === 22 || /[yd]/iu.test(code)) return 'date'
    return id === 9 || id === 10 || code.includes('%') ? 'percent' : 'plain'
  })
}
function numberText(value: string, look: Look, epoch: number) {
  const number = Number(value)
  if (!value.trim() || !Number.isFinite(number)) return ''
  if (look === 'date') {
    const day = new Date(epoch + Math.floor(number) * 86_400_000)
    return Number.isNaN(day.getTime()) ? '' : day.toISOString().slice(0, 10)
  }
  // Stored numbers carry the noise of binary fractions, such as 1.1000000000000001.
  return String(Number((look === 'percent' ? number * 100 : number).toPrecision(15)))
}
const quoted = (text: string) => (/[",;\t]/u.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text)
function columnOf(reference: string) {
  const letters = /^[A-Z]{1,3}/u.exec(reference)?.[0]
  if (!letters) return undefined
  return [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1
}

export async function readWorkbook(data: ArrayBuffer) {
  const files = new Map(
    (await readArchive(data, (path) => /^xl\/.*\.(?:xml|rels)$/u.test(path))).map((f) => [
      f.path,
      f.text,
    ]),
  )
  const book = files.get('xl/workbook.xml') ?? ''
  const sheet = elements(book, 'sheet').find(
    ({ head }) => !/^(?:veryH|h)idden$/u.test(attribute(head, 'state')),
  )
  const link = elements(files.get('xl/_rels/workbook.xml.rels') ?? '', 'Relationship').find(
    ({ head }) => sheet && attribute(head, 'Id') === attribute(sheet.head, 'id'),
  )
  const target = link && attribute(link.head, 'Target')
  const xml = target && files.get(target.startsWith('/') ? target.slice(1) : 'xl/' + target)
  if (!xml) throw new Error('No readable sheet')
  const shared = elements(files.get('xl/sharedStrings.xml') ?? '', 'si').map(({ body }) => textOf(body))
  const styles = looks(files.get('xl/styles.xml') ?? '')
  const year1904 = /^(?:1|true)$/u.test(
    attribute(elements(book, 'workbookPr')[0]?.head ?? '', 'date1904'),
  )
  // Day 0 of Excel, including its invented 29 February 1900.
  const epoch = year1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30)
  const lines: string[] = []
  let next = 1
  for (const { head, body } of elements(xml, 'row')) {
    const row = Number(attribute(head, 'r')) || next
    next = row + 1
    const cells: string[] = []
    for (const cell of elements(body, 'c')) {
      const at = columnOf(attribute(cell.head, 'r')) ?? cells.length
      if (at >= columnLimit) continue
      const type = attribute(cell.head, 't')
      const value = decode(elements(cell.body, 'v')[0]?.body ?? '')
      const text =
        type === 's'
          ? (shared[Number(value)] ?? '')
          : type === 'inlineStr'
            ? textOf(cell.body)
            : type === 'str' || type === 'd'
              ? value
              : type === 'e' || type === 'b'
                ? ''
                : numberText(value, styles[Number(attribute(cell.head, 's'))] ?? 'plain', epoch)
      while (cells.length < at) cells.push('')
      cells[at] = text.replace(/\s+/gu, ' ').trim()
    }
    if (!cells.some(Boolean)) continue
    if (row > rowLimit) throw new Error('Too many rows')
    // Empty rows stay as empty lines, so the numbers keep matching.
    while (lines.length < row - 1) lines.push('')
    lines.push(cells.map(quoted).join(','))
  }
  if (!lines.length) throw new Error('Empty sheet')
  return lines.join('\n') + '\n'
}
