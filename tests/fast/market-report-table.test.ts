import assert from 'node:assert/strict'
import { test } from 'node:test'
import { arrangeRows, pageWithin } from '../../apps/web/src/market-report-data.ts'
import { marketReportMessages } from '../../apps/web/src/market-report-messages.ts'
import { messages, translator } from '../../apps/web/src/messages.ts'

type Row = { phrase: string; url: string; traffic?: number | undefined; anchor: string | null }
const size = 25
// 60 saved rows. Traffic is missing on every seventh row and grows with the index otherwise.
const rows: Row[] = Array.from({ length: 60 }, (_, i) => ({
  phrase: 'keyword ' + i,
  url: 'https://shop.example/page-' + i,
  traffic: i % 7 === 2 ? undefined : i * 10,
  anchor: i === 4 ? null : 'Anchor ' + i,
}))
const traffic = (row: Row) => row.traffic ?? ''
const text = (row: Row) => [row.phrase, row.url]

await test('without a sort or search every saved row keeps the report order', () => {
  assert.deepEqual(arrangeRows(rows, { locale: 'de' }), rows)
  assert.deepEqual(arrangeRows(rows, { query: '   ', text, locale: 'de' }), rows)
})

await test('sorting covers all rows before paging and keeps missing values last', () => {
  const down = arrangeRows(rows, { key: traffic, descending: true, locale: 'de' })
  assert.equal(down.length, 60)
  // The strongest row was on page three of the saved order and now opens page one.
  assert.equal(down.slice(0, size)[0]?.phrase, 'keyword 59')
  const known = down.filter((row) => row.traffic !== undefined)
  assert.deepEqual(
    known.map((row) => row.traffic),
    known.map((row) => row.traffic).toSorted((a = 0, b = 0) => b - a),
  )
  assert.ok(down.slice(-9).every((row) => row.traffic === undefined))
  const up = arrangeRows(rows, { key: traffic, locale: 'de' })
  assert.equal(up[0]?.traffic, 0)
  assert.ok(up.slice(-9).every((row) => row.traffic === undefined))
  // Rows without a value keep their saved order among themselves.
  assert.deepEqual(
    up.slice(-9).map((row) => row.phrase),
    rows.filter((row) => row.traffic === undefined).map((row) => row.phrase),
  )
})

await test('numbers sort numerically and text sorts naturally', () => {
  const values = [{ n: 100 }, { n: 9 }, { n: 25 }]
  assert.deepEqual(
    arrangeRows(values, { key: (row) => row.n, locale: 'en' }).map((row) => row.n),
    [9, 25, 100],
  )
  const names = arrangeRows(rows, { key: (row) => row.phrase, locale: 'en' })
  assert.deepEqual(
    names.slice(0, 3).map((row) => row.phrase),
    ['keyword 0', 'keyword 1', 'keyword 2'],
  )
  const anchors = arrangeRows(rows, { key: (row) => row.anchor ?? '', descending: true, locale: 'en' })
  assert.equal(anchors.at(-1)?.anchor, null)
})

await test('search matches every saved row case-insensitively and counts all hits', () => {
  const hits = arrangeRows(rows, { query: ' KEYWORD 5', text, locale: 'de' })
  assert.deepEqual(
    hits.map((row) => row.phrase),
    ['keyword 5', ...Array.from({ length: 10 }, (_, i) => 'keyword ' + (50 + i))],
  )
  assert.equal(arrangeRows(rows, { query: 'page-42', text, locale: 'de' }).length, 1)
  assert.equal(arrangeRows(rows, { query: 'nothing', text, locale: 'de' }).length, 0)
  assert.equal(
    arrangeRows(rows, { query: 'anchor 4', text: (row) => [row.anchor], locale: 'de' }).length,
    10,
  )
  const sorted = arrangeRows(rows, {
    query: 'keyword 5',
    text,
    key: traffic,
    descending: true,
    locale: 'de',
  })
  assert.equal(sorted[0]?.phrase, 'keyword 59')
})

await test('a narrower result never leaves an empty page', () => {
  assert.equal(pageWithin(3, 60, size), 3)
  assert.equal(pageWithin(3, 11, size), 1)
  assert.equal(pageWithin(2, 0, size), 1)
  assert.equal(pageWithin(0, 60, size), 1)
})

await test('table messages exist in both languages with matching placeholders in the shared catalog', () => {
  const names = (value: string) => [...value.matchAll(/\{(\w+)/g)].map((match) => match[1]).toSorted()
  for (const key of Object.keys(marketReportMessages) as (keyof typeof marketReportMessages)[]) {
    const [de, en] = marketReportMessages[key]
    assert.ok(de && en, key)
    assert.deepEqual(names(de), names(en), key)
    assert.equal(messages[key], marketReportMessages[key], key)
  }
  assert.equal(translator('de')('mrtHits', { n: 1, total: 60 }), '1 Treffer von 60')
  assert.equal(translator('en')('mrtHits', { n: 11, total: 60 }), '11 matches of 60')
  assert.equal(translator('en')('mrtDown', { name: 'Traffic' }), 'Traffic · descending')
})
