// Pure parts of the rankings data depth: heatmap columns, cells, traffic and
// element type bits (docs/rankings-read.md, "Data depth").
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SerpType } from '@crawlfoundry/contracts/keywords'
import {
  heatCell,
  heatColumns,
  serpTypes,
  traffic,
  urlBand,
} from '../../packages/core/src/rankings-depth.ts'

await test('heatmap columns condense many measurement days into equal groups', () => {
  assert.deepEqual(heatColumns([1, 5, 9], 30), [
    [1, 1],
    [5, 5],
    [9, 9],
  ])
  const days = Array.from({ length: 180 }, (_, i) => 1000 + i)
  const columns = heatColumns(days, 30)
  assert.equal(columns.length, 30)
  assert.deepEqual(columns[0], [1000, 1005])
  assert.deepEqual(columns.at(-1), [1174, 1179])
  // Every day belongs to exactly one column.
  assert.equal(
    columns.reduce((sum, [from, to]) => sum + to - from + 1, 0),
    180,
  )
})

await test('heat cells show the class and the checked depth', () => {
  assert.deepEqual(heatCell(3, 100), { position: 3, depth: 100, class: 'top3' })
  assert.deepEqual(heatCell(51, 100), { position: 51, depth: 100, class: 'top100' })
  assert.deepEqual(heatCell(null, 100), { position: null, depth: 100, class: 'notFound' })
  // Not found in a check to 10 is "> 10", never a loss.
  assert.deepEqual(heatCell(null, 10), { position: null, depth: 10, class: 'beyond' })
  assert.equal(heatCell(null, null), null)
})

await test('traffic estimates clicks from the click curve, unknown stays null', () => {
  assert.equal(traffic(1000, 1, true), 276)
  assert.equal(traffic(1000, 11, true), 0)
  assert.equal(traffic(1000, null, true), 0)
  assert.equal(traffic(null, 1, true), null)
  assert.equal(traffic(1000, 1, false), null)
})

await test('element types decode from their bits', () => {
  assert.equal(serpTypes(null), null)
  assert.deepEqual(serpTypes(0n), [])
  assert.deepEqual(serpTypes(2n + 32n), ['featured_snippet', 'images'])
  assert.ok(SerpType.options.length <= 63)
})

await test('the URL band condenses a period into at most 30 merged slices', () => {
  const period = { from: 1000, to: 1179 }
  const days = Array.from(
    { length: 180 },
    (_, i) => [1000 + i, i < 90 ? 'https://a.example/x' : 'https://www.a.example/y/'] as const,
  )
  assert.deepEqual(urlBand(days, period), [
    { from: 1000, to: 1089, url: 'https://a.example/x' },
    { from: 1090, to: 1179, url: 'https://www.a.example/y/' },
  ])
  // Same page with and without www counts as one, gaps stay out.
  assert.deepEqual(
    urlBand(
      [
        [1000, 'https://a.example/x'],
        [1100, 'https://www.a.example/x/'],
        [1179, null],
      ],
      period,
    ),
    [
      { from: 1000, to: 1101, url: 'https://a.example/x' },
      { from: 1174, to: 1179, url: null },
    ],
  )
  // A place without a published address is no missing result.
  assert.deepEqual(
    urlBand(
      [
        [0, null, true],
        [1, null, true],
        [2, null],
      ],
      { from: 0, to: 2 },
    ),
    [
      { from: 0, to: 1, url: null, cut: true },
      { from: 2, to: 2, url: null },
    ],
  )
  assert.ok(urlBand(days, period).length <= 30)
})
