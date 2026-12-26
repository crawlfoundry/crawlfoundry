import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deflateRawSync } from 'node:zlib'
import { hasHead, readKeywords, readRows, suggestMapping } from '../../apps/web/src/keyword-import.ts'
import { unzip } from '../../apps/web/src/backlinks-import-read.ts'
import { xlsx } from '../../apps/web/src/export-xlsx.ts'
import { readTargetPage } from '../../apps/web/src/keyword-target-page.ts'
import { isWorkbook, readWorkbook } from '../../apps/web/src/xlsx-read.ts'

// A ZIP as other programs write it, without checksums, which the reader ignores.
function zip(files: Record<string, string>): ArrayBuffer {
  const locals: Buffer[] = []
  const entries: Buffer[] = []
  let at = 0
  for (const [path, text] of Object.entries(files)) {
    const name = Buffer.from(path)
    const data = deflateRawSync(Buffer.from(text))
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt16LE(name.length, 26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(8, 10)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt16LE(name.length, 28)
    entry.writeUInt32LE(at, 42)
    locals.push(local, name, data)
    entries.push(entry, name)
    at += 30 + name.length + data.length
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(at, 16)
  return new Uint8Array(Buffer.concat([...locals, ...entries, end])).buffer
}
const relations = (...targets: string[]) =>
  '<Relationships>' +
  targets.map((target, i) => `<Relationship Id="rId${i + 1}" Target="${target}"/>`).join('') +
  '</Relationships>'
const workbook = (rows: string, more: Record<string, string> = {}, properties = '') => ({
  'xl/workbook.xml': `<workbook>${properties}<sheets><sheet name="A" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  'xl/_rels/workbook.xml.rels': relations('worksheets/sheet1.xml'),
  'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${rows}</sheetData></worksheet>`,
  ...more,
})

await test('a keyword export opened in Excel comes back with the same values', async () => {
  const file = await xlsx([
    {
      name: 'Keywords',
      columns: [
        { label: 'Keyword', kind: 'text', width: 20 },
        { label: 'Suchvolumen', kind: 'number', width: 10 },
        { label: 'CPC', kind: 'number', width: 10 },
        { label: 'Datum', kind: 'date', width: 10 },
      ],
      rows: [
        ['hochbeet "groß", grün & gut', 1900, 1.25, '2026-02-01T12:00:00.000Z'],
        ['gartenschere', null, 0.1, null],
      ],
    },
  ])
  const data = await file.arrayBuffer()
  assert.equal(isWorkbook(data), true)
  const text = await readWorkbook(data)
  const rows = readRows(text)
  assert.equal(hasHead(rows), true)
  const read = readKeywords(rows.slice(1), suggestMapping(rows, true), {
    date: '2026-03-01',
    currency: 'EUR',
  })
  assert.match(JSON.stringify(read), /hochbeet \\"groß\\", grün & gut/)
  assert.match(text, /,1900,1.25,2026-02-01/)
  assert.match(text, /^gartenschere,,0.1$/m)
})

await test('shared texts, formats, gaps and hidden sheets of other programs are understood', async () => {
  const text = await readWorkbook(
    zip({
      'xl/workbook.xml':
        '<x:workbook><x:sheets><x:sheet name="Notiz" state="hidden" r:id="rId1"/><x:sheet name="Liste" r:id="rId2"/></x:sheets></x:workbook>',
      'xl/_rels/workbook.xml.rels': relations('worksheets/sheet1.xml', '/xl/worksheets/sheet2.xml'),
      'xl/worksheets/sheet1.xml': '<worksheet><row r="1"><c r="A1"><v>1</v></c></row></worksheet>',
      'xl/sharedStrings.xml':
        '<sst><si><t>Keyword</t></si><si><r><t>gar</t></r><r><t>ten</t></r><rPh sb="0"><t>nein</t></rPh></si><si/></sst>',
      'xl/styles.xml':
        '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="[$-407]dd\\.mm\\.yyyy"/><numFmt numFmtId="165" formatCode="0.0&quot; Tage&quot;"/></numFmts>' +
        '<cellStyleXfs><xf numFmtId="14"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="10"/><xf numFmtId="165"/></cellXfs></styleSheet>',
      'xl/worksheets/sheet2.xml':
        '<x:worksheet><x:sheetData><x:row r="1"><x:c r="A1" t="s"><x:v>0</x:v></x:c></x:row>' +
        '<x:row r="4"><x:c r="A4" t="s"><x:v>1</x:v></x:c><x:c r="C4"><x:v>1.1000000000000001</x:v></x:c>' +
        '<x:c r="D4" s="1"><x:v>46054.5</x:v></x:c><x:c r="E4" s="2"><x:v>0.125</x:v></x:c><x:c r="F4" s="3"><x:v>7</x:v></x:c>' +
        '<x:c r="G4" t="e"><x:v>#N/A</x:v></x:c><x:c r="H4" t="str"><x:f>1+1</x:f><x:v>a\nb</x:v></x:c><x:c r="I4" s="1"/></x:row></x:sheetData></x:worksheet>',
    }),
  )
  assert.deepEqual(text.split('\n'), ['Keyword', '', '', 'garten,,1.1,2026-02-01,12.5,7,,a b,', ''])
  // The message about a row names the row of Excel.
  assert.equal(readRows(text).at(-1)?.line, 4)
})

await test('the calendar of older Mac files counts from 1904', async () => {
  const styles = { 'xl/styles.xml': '<styleSheet><cellXfs><xf numFmtId="14"/></cellXfs></styleSheet>' }
  const row = '<row r="1"><c r="A1"><v>44592</v></c></row>'
  assert.equal(
    await readWorkbook(zip(workbook(row, styles, '<workbookPr date1904="1"/>'))),
    '2026-02-01\n',
  )
})

await test('empty, damaged and oversized files are refused instead of imported in part', async () => {
  await assert.rejects(readWorkbook(zip(workbook(''))))
  await assert.rejects(readWorkbook(zip({ 'a.csv': 'x' })))
  await assert.rejects(
    readWorkbook(zip(workbook('<row r="1048576"><c r="A1048576"><v>1</v></c></row>'))),
  )
  await assert.rejects(readWorkbook(zip(workbook(' '.repeat(65_000_000)))))
  assert.equal(isWorkbook(new TextEncoder().encode('Keyword;Volumen').buffer), false)
})

await test('a ZIP of link exports still offers its CSV files by name', async () => {
  const files = await unzip(zip({ 'export/links.csv': 'a,b', 'export/readme.txt': 'x' }))
  assert.deepEqual(files, [{ name: 'links.csv', text: 'a,b' }])
})

await test('a target page may be an address or a path on the own website', () => {
  assert.equal(readTargetPage(' /beete/ ', 'garten.example'), 'https://garten.example/beete/')
  assert.equal(
    readTargetPage('garten.example/beete/', 'garten.example'),
    'https://garten.example/beete/',
  )
  assert.equal(readTargetPage('  ', 'garten.example'), null)
  assert.equal(readTargetPage('/beete/?a=1', 'garten.example'), undefined)
  assert.equal(readTargetPage('kein ort', 'garten.example'), undefined)
})
