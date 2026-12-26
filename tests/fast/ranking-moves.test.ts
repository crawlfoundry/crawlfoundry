import assert from 'node:assert/strict'
import { test } from 'node:test'
import { byMove } from '@crawlfoundry/contracts/rankings'

type Row = [
  phrase: string,
  change: number | null,
  before: number | null,
  now: number | null,
  volume?: number,
]
await test('movements are ordered by size, place and search volume', () => {
  const rows: Row[] = [
    ['b', -6, 4, 10, 900],
    ['weit', -30, 5, 35],
    ['a', -6, 4, 10, 900],
    ['raus spät', null, 9, null, 9000],
    ['neu', null, null, 4, 10],
    ['raus', null, 3, null],
    ['c', -6, 3, 9, 1],
    ['viel', 6, 10, 4, 27100],
  ]
  const order = rows
    .toSorted(
      byMove(([phrase, change, before, now, volume]) => ({
        ...{ phrase, change, volume: volume ?? null },
        places: [before, now],
      })),
    )
    .map(([phrase]) => phrase)
  assert.deepEqual(order, ['raus', 'neu', 'raus spät', 'weit', 'c', 'viel', 'a', 'b'])
})
