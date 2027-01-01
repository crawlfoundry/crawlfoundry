import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inflateRawSync } from 'node:zlib'
import { KeywordRow } from '@crawlfoundry/contracts/keywords'
import {
  clipboardTable,
  csvTable,
  fitting,
  lineCount,
  localDay,
  paginate,
  rowHeight,
  type ExportColumn,
  type PageRow,
} from '../../apps/web/src/export-data.ts'
import { xlsx } from '../../apps/web/src/export-xlsx.ts'
import { columnName, xlsxFile } from '../../packages/contracts/src/spreadsheet.ts'
import { exportMessages } from '../../apps/web/src/export-messages.ts'
import { keywordArea } from '../../apps/web/src/export-keywords.ts'
import { toEntry } from '../../apps/web/src/keyword-library-data.ts'
import { translator } from '../../apps/web/src/messages.ts'

type Item = { name: string; value: number | null; at: string | null }
const columns: ExportColumn<Item>[] = [
  { key: 'name', label: 'Name', kind: 'text', width: 20, value: (row) => row.name },
  { key: 'value', label: 'Wert', kind: 'number', width: 10, value: (row) => row.value },
  { key: 'at', label: 'Tag', kind: 'date', width: 12, value: (row) => row.at },
]
const at = '2026-12-19T12:00:00.000Z'

// Reads the entries of a ZIP through its central directory, as Excel does.
function unzip(bytes: Buffer) {
  const files = new Map<string, string>()
  const end = bytes.length - 22
  assert.equal(bytes.readUInt32LE(end), 0x06054b50)
  let entry = bytes.readUInt32LE(end + 16)
  for (let i = 0; i < bytes.readUInt16LE(end + 10); i++) {
    assert.equal(bytes.readUInt32LE(entry), 0x02014b50)
    const length = bytes.readUInt16LE(entry + 28)
    const local = bytes.readUInt32LE(entry + 42)
    assert.equal(bytes.readUInt32LE(local), 0x04034b50)
    const start = local + 30 + length
    const data = inflateRawSync(bytes.subarray(start, start + bytes.readUInt32LE(entry + 20)))
    assert.equal(data.length, bytes.readUInt32LE(entry + 24))
    files.set(bytes.toString('utf8', entry + 46, entry + 46 + length), data.toString('utf8'))
    entry += 46 + length
  }
  return files
}

await test('a pasted or opened table never runs a text as a formula', async () => {
  const rows: Item[] = [
    { name: '=HYPERLINK("https://evil.example")', value: -3, at },
    { name: ' +49 garten\tneu', value: 1234.5, at: null },
    { name: 'gartenhaus', value: null, at },
  ]
  const lines = clipboardTable(columns, rows, 'de').split('\n')
  assert.deepEqual(lines, [
    'Name\tWert\tTag',
    '\'=HYPERLINK("https://evil.example")\t-3\t19.12.2026',
    "' +49 garten neu\t1234,5\t",
    'gartenhaus\t\t19.12.2026',
  ])
  assert.deepEqual(csvTable(columns, rows)[0], ['name', 'value', 'at'])
  assert.deepEqual(csvTable(columns, rows)[1], [rows[0]?.name, -3, at])

  const file = await xlsx([
    { name: 'Keywords: [alle]', columns, rows: rows.map((row) => [row.name, row.value, row.at]) },
  ])
  const parts = unzip(Buffer.from(await file.arrayBuffer()))
  const sheet = parts.get('xl/worksheets/sheet1.xml') ?? ''
  assert.ok(!sheet.includes('<f>'))
  assert.ok(
    sheet.includes('t="inlineStr"><is><t xml:space="preserve">=HYPERLINK(&quot;https://evil.example'),
  )
  assert.ok(sheet.includes('<c r="B2" s="2"><v>-3</v></c>'))
  assert.ok(sheet.includes('<c r="B3" s="3"><v>1234.5</v></c>'))
  // 19 December 2026 as a day number of the spreadsheet calendar.
  assert.ok(sheet.includes('<c r="C2" s="4"><v>46375</v></c>'))
  assert.ok(sheet.includes('<autoFilter ref="A1:C4"/>'))
  assert.ok(parts.get('xl/workbook.xml')?.includes('<sheet name="Keywords   alle '))
})

await test('the workbook keeps unusual texts readable and columns past Z addressable', async () => {
  assert.deepEqual([0, 25, 26, 51, 52, 701, 702].map(columnName), [
    'A',
    'Z',
    'AA',
    'AZ',
    'BA',
    'ZZ',
    'AAA',
  ])
  const text = 'a\u0000b\u000b <&> "Größe" 🌿 \ud800x'
  const file = await xlsx([
    { name: 'A', columns: columns.slice(0, 1), rows: [[text], ['x'.repeat(40000)]] },
    { name: 'B', columns: columns.slice(0, 1), rows: [] },
  ])
  const parts = unzip(Buffer.from(await file.arrayBuffer()))
  const sheet = parts.get('xl/worksheets/sheet1.xml') ?? ''
  assert.ok(sheet.includes('ab &lt;&amp;&gt; &quot;Größe&quot; 🌿 x<'))
  assert.ok(sheet.includes('>' + 'x'.repeat(32767) + '<'))
  assert.equal(parts.has('xl/worksheets/sheet2.xml'), true)
})

await test('a workbook is written page by page and an empty list keeps its header', async () => {
  let open = 0
  async function* pages() {
    for (let page = 0; page < 40; page++) {
      open = page + 1
      yield Array.from({ length: 1000 }, (_, i) => [`Zeile ${page * 1000 + i} ${Math.random()}`])
      // As a query would, this lets the compressor work in between.
      await new Promise((done) => setImmediate(done))
    }
  }
  const column = { label: 'Wert', kind: 'text' as const, width: 10 }
  const chunks: Uint8Array[] = []
  let early = 0
  for await (const chunk of xlsxFile([
    { name: 'Lang', columns: [column], pages: pages() },
    { name: 'Leer', columns: [column], pages: [] },
  ])) {
    if (open < 40) early += chunk.length
    chunks.push(chunk)
  }
  // Something is written before the last page is read.
  assert.ok(early > 1000)
  const parts = unzip(Buffer.concat(chunks))
  const long = parts.get('xl/worksheets/sheet1.xml') ?? ''
  assert.equal(long.match(/<row /g)?.length, 40001)
  assert.ok(long.includes('<c r="A40001"') && long.includes('<autoFilter ref="A1:A40001"/>'))
  assert.ok(parts.get('xl/worksheets/sheet2.xml')?.includes('<autoFilter ref="A1:A1"/>'))
  assert.ok(parts.get('xl/workbook.xml')?.includes("'Lang'!$A$1:$A$40001"))
})

await test('rows fill pages without splitting a row or leaving a heading alone', () => {
  const measure = (text: string) => text.length * 6
  assert.equal(lineCount('kurz', 100, measure), 1)
  assert.equal(lineCount('gartenhaus mit terrasse', 100, measure), 2)
  assert.equal(lineCount('x'.repeat(100), 100, measure), 7)
  assert.equal(lineCount('', 100, measure), 1)
  const height = rowHeight([{ key: 'a', label: 'A', kind: 'text', width: 108 }], measure, 25, 13)
  const row = (id: number, text = 'kurz'): PageRow => ({ id: String(id), cells: { a: text } })
  assert.equal(height(row(1, 'gartenhaus mit terrasse')), 38)
  const many = Array.from({ length: 95 }, (_, id) => row(id))
  const group = (name: string, rows: PageRow[]) => ({ name, note: '', rows })
  const pages = paginate(
    [group('A', many), group('B', many.slice(0, 5)), group('C', [])],
    height,
    930,
    110,
  )
  const shown = pages.flatMap((parts) => parts.filter((p) => p.name === 'A').flatMap((p) => p.rows))
  assert.deepEqual(shown, many)
  for (const parts of pages) {
    const used = parts.reduce((sum, p) => sum + 110 + p.rows.reduce((s, r) => s + height(r), 0), 0)
    assert.ok(used <= 930, String(used))
  }
  assert.equal(pages[0]?.[0]?.again, false)
  assert.equal(pages[1]?.[0]?.again, true)
  // Beside a heading in the margin a short group still takes the height of that heading.
  const short = Array.from({ length: 12 }, (_, i) => group('G' + i, [row(1000 + i)]))
  assert.deepEqual(
    paginate(short, height, 480, 20, 100).map((parts) => parts.length),
    [4, 4, 4],
  )
  // One row taller than a page still lands on a page instead of looping.
  const tall = paginate([group('A', [row(1, 'x'.repeat(5000)), row(2)])], height, 100, 0)
  assert.equal(tall.flat().flatMap((part) => part.rows).length, 2)
  assert.equal(fitting(many, height, 100).length, 4)
})

const base = {
  tracked: false,
  engine: 'google',
  market: 'DE',
  language: 'de',
  device: 'mobile',
  location: null,
  lists: ['Ratgeber'],
  tags: [],
  source: 'csv',
  topic: null,
  createdAt: Date.UTC(2026, 11, 1),
  updatedAt: Date.UTC(2026, 11, 1),
  version: 1,
  previous: null,
  metrics: null,
  position: null,
}
const observedAt = Date.UTC(2026, 11, 12, 12)
let next = 0
function keyword(phrase: string, extra: Record<string, unknown> = {}) {
  const id = '20000000-0000-4000-8000-' + String(next++).padStart(12, '0')
  return toEntry(KeywordRow.parse({ ...base, id, phrase, ...extra }))
}
const metrics = (volume: number, difficulty: number, cpc: object | null = null) => ({
  kind: 'metrics',
  source: 'provider',
  observedAt,
  costCents: null,
  value: { volume, difficulty, competition: null, cpc, intent: 'commercial', trend: [] },
})
const position = (organic: number | null) => ({
  source: 'provider',
  observedAt,
  depth: 100,
  absolute: organic,
  organic,
  url: organic === null ? null : 'https://www.garten.example/haus/',
})

await test('a keyword document only claims what the stored values support', () => {
  const area = keywordArea({ t: translator('de'), locale: 'de', domain: 'garten.example' })
  const rows = [
    keyword('gartenhaus holz', { topic: 'Haus', metrics: metrics(900, 20), position: position(null) }),
    keyword('gartenhaus kaufen', { topic: 'Haus', metrics: metrics(2400, 60), position: position(5) }),
    keyword('gartenhaus bauen', { topic: 'Haus', metrics: metrics(100, 35) }),
    keyword('carport', { topic: 'Carport', metrics: metrics(500, 70), position: position(2) }),
    keyword('ohne alles'),
  ]
  const content = area.content(rows, 3)
  assert.deepEqual(
    content.figures.map((f) => f.value),
    ['5', '3.900', '2', '46'],
  )
  assert.match(content.figures[2]?.note ?? '', /^67\s%/)
  assert.deepEqual(
    content.statements.map((s) => s.title),
    [
      'Ein Keyword steht auf Position 4 bis 10',
      '„Haus“ ist das stärkste Thema',
      // "gartenhaus bauen" was never measured, so it is not a gap.
      'Ein leichtes Keyword hat noch keine Platzierung',
    ],
  )
  assert.equal(content.charts[0]?.items.at(-1)?.value, 1)
  assert.deepEqual(
    content.list.rows.map((row) => row.cells.phrase),
    ['gartenhaus kaufen', 'gartenhaus holz', 'carport'],
  )
  assert.equal(content.list.rows[0]?.cells.page, '/haus/')
  // A shortened list says how much of each topic it shows.
  assert.deepEqual(
    content.groups.items.map((group) => [group.name, group.note]),
    [['Alle Keywords nach Suchvolumen', '3 von 4 Keywords']],
  )
  assert.deepEqual(
    area.content(rows, 5).groups.items.map((group) => [group.name, group.note]),
    [
      ['Haus', '3 Keywords, 3.400 Suchen pro Monat'],
      ['Weitere Themen', '1 Keyword, 500 Suchen pro Monat'],
      ['Ohne Thema', '1 Keyword'],
    ],
  )
  assert.equal(content.more, 'Gezeigt sind die ersten 3 von 5 Keywords nach Suchvolumen.')
  assert.equal(content.scope, 'Deutschland, Deutsch, Mobil')
  assert.deepEqual(
    content.sources.map((s) => s.source),
    ['Marktdaten', 'Rankingmessung'],
  )
  assert.equal(area.content(rows, 5).more, null)

  const bare = area.content([keyword('nur text')], 100)
  assert.equal(bare.figures.length, 1)
  assert.deepEqual([bare.statements, bare.charts, bare.sources, bare.lead], [[], [], [], null])
  assert.equal(bare.groups.items.length, 1)
})

await test('a column without any value makes room for the ones that have some', () => {
  const area = keywordArea({ t: translator('de'), locale: 'de', domain: 'garten.example' })
  const trend = Array.from({ length: 14 }, (_, i) => ({
    month: new Date(Date.UTC(2025, 9 + i, 1)).toISOString().slice(0, 10),
    volume: 1000 + 100 * i,
  }))
  const bought = (volume: number) => {
    const figures = metrics(volume, 40)
    return { metrics: { ...figures, value: { ...figures.value, trend } } }
  }
  const keys = (rows: ReturnType<typeof keyword>[]) => {
    const { list, groups } = area.content(rows, 100)
    for (const { columns } of [list, groups])
      assert.ok(columns.reduce((sum, column) => sum + column.width, 0) <= 682)
    return [list, groups].map(({ columns }) => columns.map((column) => column.key))
  }
  const market = [keyword('hochbeet', bought(2300)), keyword('laube')]
  assert.deepEqual(keys(market), [
    ['phrase', 'volume', 'difficulty', 'change', 'course'],
    ['phrase', 'volume', 'difficulty', 'change', 'course'],
  ])
  const content = area.content(market, 100)
  assert.equal(content.list.rows[0]?.cells.change, 5)
  assert.deepEqual(
    content.list.rows.map((row) => row.course),
    [trend.slice(2).map((p) => p.volume), undefined],
  )
  assert.deepEqual(
    content.explain.map((item) => item.title),
    ['Suchvolumen', 'Schwierigkeit', 'Verlauf'],
  )
  // Positions and pages come back as soon as one keyword has them.
  assert.deepEqual(keys([...market, keyword('carport', { topic: 'Haus', position: position(4) })]), [
    ['phrase', 'volume', 'difficulty', 'change', 'position', 'page'],
    ['phrase', 'volume', 'change', 'position', 'page'],
  ])
  assert.deepEqual(keys([keyword('nur text')]), [['phrase'], ['phrase']])

  // The files as well, with one column per month.
  const [head, first, second] = csvTable(area.used!(market), market)
  assert.equal(head?.includes('position') || head?.includes('url') || head?.includes('topic'), false)
  assert.deepEqual(
    head?.slice(-12).filter((_, i) => i === 0 || i === 11),
    ['volume_2025_12', 'volume_2026_11'],
  )
  assert.deepEqual([first?.at(-1), first?.at(-12), second?.at(-1)], [2300, 1200, null])
  assert.ok(clipboardTable(area.used!(market), market, 'de').includes('Suchen Nov. 2026'))
})

await test('files keep every column and check exactly the exported keywords', () => {
  const area = keywordArea({ t: translator('de'), locale: 'de', domain: 'garten.example' })
  const rows = [
    keyword('carport', {
      metrics: metrics(500, 70, { minor: 125, currency: 'EUR' }),
      position: position(2),
      priority: 'high',
    }),
  ]
  const [head, cells] = csvTable(area.columns, rows)
  assert.deepEqual(head, [
    'keyword',
    'question',
    'source',
    'source_at',
    'topic',
    'target_page',
    'priority',
    'lists',
    'market',
    'language',
    'device',
    'location',
    'volume',
    'volume_change',
    'difficulty',
    'competition',
    'intent',
    'cpc',
    'currency',
    'metrics_source',
    'metrics_scope',
    'metrics_at',
    'position',
    'change',
    'url',
    'depth',
    'position_source',
    'position_at',
    'unconfirmed_loss_at',
  ])
  const value = (key: string) => cells?.[head?.indexOf(key) ?? -1]
  assert.deepEqual(
    [value('intent'), value('device'), value('priority')],
    ['commercial', 'mobile', 'high'],
  )
  assert.deepEqual([value('cpc'), value('position_at')], [1.25, new Date(observedAt).toISOString()])
  assert.equal(value('unconfirmed_loss_at'), null)
  // An open loss leaves the change empty and names the day it was noticed.
  const lossAt = observedAt + 86400000
  const [, held] = csvTable(area.columns, [
    keyword('pergola', {
      position: position(2),
      previous: { ...position(6), observedAt: observedAt - 86400000 },
      doubt: { state: 'open', observedAt: lossAt, depth: 10 },
    }),
  ])
  assert.deepEqual(
    ['position', 'change', 'unconfirmed_loss_at'].map((key) => held?.[head?.indexOf(key) ?? -1]),
    [2, null, new Date(lossAt).toISOString()],
  )
  // With values of both suppliers every row names whose value it is, when it was measured and
  // what the other one says. Nothing is averaged.
  const both = keywordArea({
    ...{ t: translator('de'), locale: 'de', domain: 'garten.example' },
    suppliers: { leading: 'dataforseo' },
  })
  const later = observedAt + 86400000
  const figures = metrics(4400, 35)
  const [named, first, alone] = csvTable(both.columns, [
    keyword('hochbeet', {
      metrics: metrics(5400, 48),
      suppliers: {
        silentAt: null,
        other: { ...figures, supplier: 'seranking', observedAt: later },
      },
    }),
    keyword('laube', { metrics: { ...figures, supplier: 'seranking' } }),
  ])
  const added = ['metrics_supplier', 'metrics_at', 'compare_supplier', 'compare_volume']
  const cell = (row: typeof first, key: string) => row?.[named?.indexOf(key) ?? -1]
  assert.deepEqual(
    [...added, 'compare_difficulty', 'compare_at', 'volume'].map((key) => cell(first, key)),
    [
      ...['DataForSEO', new Date(observedAt).toISOString(), 'SE Ranking', 4400],
      ...[35, new Date(later).toISOString(), 5400],
    ],
  )
  assert.deepEqual(
    added.map((key) => cell(alone, key)),
    ['SE Ranking', new Date(observedAt).toISOString(), null, null],
  )
  assert.equal(new Set(both.columns.map((c) => c.label)).size, both.columns.length)
  // One supplier: the file keeps exactly its columns.
  assert.equal(head?.includes('metrics_supplier'), false)
  const people = clipboardTable(area.columns, rows, 'de')
  assert.ok(people.includes('Vergleich') && people.includes('Mobil') && people.includes('1,25'))
  assert.ok(people.includes(localDay(new Date(observedAt).toISOString()).split('-').reverse().join('.')))
  assert.equal(new Set(area.columns.map((c) => c.label)).size, area.columns.length)
  assert.deepEqual(area.checks(rows), [{ kind: 'keywords', ids: [rows[0]?.id] }])
})

await test('export texts share placeholders and documents stay neutral', () => {
  // Names of ICU arguments, not the words inside a plural branch.
  const holes = (text: string) =>
    [...new Set([...text.matchAll(/\{(\w+)[,}]/g)].map((m) => m[1]))].sort()
  const informal = /\b(du|dir|dich|dein\w*|you|your)\b/i
  for (const [key, [de, en]] of Object.entries(exportMessages)) {
    assert.deepEqual(holes(de), holes(en), key)
    if (/^ex[dkrb][A-Z]/.test(key)) assert.ok(!informal.test(de) && !informal.test(en), key)
  }
})
