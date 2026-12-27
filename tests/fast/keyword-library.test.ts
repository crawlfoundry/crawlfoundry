import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { KeywordRow, type Position } from '@crawlfoundry/contracts/keywords'
import {
  comparableRanks,
  estimateClicks,
  monthChange,
  rankChange,
  recentDemand,
  toEntry,
} from '../../apps/web/src/keyword-library-data.ts'

const position: Position = {
  organic: 4,
  absolute: 5,
  url: 'https://garten.example/rosen/',
  depth: 10,
  observedAt: Date.now(),
  source: 'manual',
}
await test('click estimates follow the click rate of the target position', () => {
  assert.equal(estimateClicks(6600, 3), 726)
  assert.equal(estimateClicks(6600, 1), 1822)
  assert.equal(estimateClicks(null, 1), null)
})
await test('a rank change requires two comparable observations and charts stop at gaps', () => {
  const earlier = { ...position, observedAt: position.observedAt - 1000, organic: 6 }
  const missed = { ...earlier, organic: null, absolute: null, url: null }
  const switched = { ...earlier, source: 'file' as const }
  assert.equal(rankChange({ position, previous: earlier }), 2)
  assert.equal(rankChange({ position, previous: missed }), 'new')
  // Nobody knows the change while a loss is not confirmed. A short list changes nothing.
  const doubt = { state: 'open' as const, observedAt: position.observedAt + 1000, depth: 10 }
  assert.equal(rankChange({ position, previous: earlier, doubt }), null)
  assert.equal(rankChange({ position, previous: earlier, doubt: { ...doubt, state: 'shallow' } }), 2)
  assert.equal(rankChange({ position: missed, previous: earlier }), null)
  assert.equal(rankChange({ position, previous: null }), null)
  assert.equal(rankChange({ position, previous: switched }), null)
  assert.equal(rankChange({ position, previous: { ...earlier, depth: 20 } }), null)
  assert.deepEqual(comparableRanks([position, earlier, missed, position]), [6, 4])
  assert.deepEqual(comparableRanks([position, switched, earlier]), [4])
})
await test('zero demand is measured, not a missing value, and missing months do not become zeroes', () => {
  const start = { month: '2025-12-01', volume: 50 }
  const end = { month: '2026-02-01', volume: 0 }
  const january = { month: '2026-01-01', volume: 10 }
  assert.deepEqual(recentDemand([start, end]), [
    { date: start.month, value: 50 },
    { date: january.month, value: null },
    { date: end.month, value: 0 },
  ])
  assert.equal(monthChange([start, january]), -80)
  assert.equal(monthChange([january, end]), -100)
  assert.equal(monthChange([start, end]), null)
  for (const [volume, expected] of [
    [199, -1],
    [175, -13],
  ] as const)
    assert.equal(
      monthChange([
        { ...start, volume: 200 },
        { ...january, volume },
      ]),
      expected,
    )
  assert.equal(monthChange([{ ...january, volume: 0 }, end]), null)
  assert.equal(estimateClicks(null, 1), null)
  assert.equal(estimateClicks(0, 1), 0)
  assert.equal(estimateClicks(1000, 11), null)
  const raw = KeywordRow.parse({
    id: randomUUID(),
    phrase: 'Rosen schneiden',
    market: 'DE',
    language: 'de',
    device: 'desktop',
    engine: 'google',
    location: null,
    source: 'manual',
    lists: [],
    tracked: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    version: 1,
    topic: null,
    position,
    previous: null,
    metrics: null,
  })
  const empty = toEntry(raw)
  assert.equal(empty.metrics, null)
  assert.equal(empty.change, null)
  assert.equal(empty.delta, null)
  const row = toEntry({
    ...raw,
    metrics: {
      kind: 'metrics',
      source: 'manual',
      costCents: 0,
      observedAt: Date.now(),
      value: {
        volume: 0,
        difficulty: 0,
        intent: null,
        cpc: null,
        competition: null,
        trend: [start, end],
      },
    },
  })
  assert.equal(row.metrics?.volume, 0)
})
