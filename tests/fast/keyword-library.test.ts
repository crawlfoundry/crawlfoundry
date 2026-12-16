import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { KeywordId, KeywordRow, type Position } from '@crawlfoundry/contracts/keywords'
import {
  aggregateDemand,
  comparableRanks,
  estimateClicks,
  libraryDefaults,
  monthChange,
  rankChange,
  rankingDefaults,
  recentDemand,
  toEntry,
} from '../../apps/web/src/keyword-library-data.ts'
import {
  exampleEntries,
  exampleSummary,
  filterExamples,
} from '../../apps/web/src/keyword-library-examples.ts'
import { translator } from '../../apps/web/src/messages.ts'

const t = translator('de')
const sample = exampleEntries(t)
const rankings = exampleEntries(t, true)
const position: Position = {
  organic: 4,
  absolute: 5,
  url: 'https://garten.example/rosen/',
  depth: 10,
  observedAt: Date.now(),
  source: 'manual',
}
await test('the two example views share stable drill-down IDs, and counts describe the available rows', () => {
  const { total, topTen, summary } = exampleSummary(sample)
  assert.deepEqual([total, topTen, summary?.volume, summary?.difficulty], [20, 7, 192390, 41])
  const tracked = exampleSummary(rankings)
  assert.deepEqual(
    [tracked.total, tracked.topTen, tracked.summary?.up, tracked.summary?.down, tracked.summary?.new],
    [12, 8, 6, 3, 1],
  )
  assert.equal(aggregateDemand(sample, 20).length, 12)
  assert.equal(aggregateDemand(sample, 21).length, 0)
  assert.ok([...sample, ...rankings].every((row) => !row.saved && !KeywordId.safeParse(row.id).success))
  const calculator = sample.find((row) => row.id === 'example-k6')
  assert.deepEqual(
    calculator,
    rankings.find((row) => row.id === 'example-k6'),
  )
  assert.equal(estimateClicks(calculator?.metrics?.volume, 3), 726)
  assert.equal(estimateClicks(calculator?.metrics?.volume, 1), 1822)
})
await test('list, publication status, ranking movements, URL search, scores and order filter the examples independently', () => {
  assert.equal(filterExamples(sample, libraryDefaults)[0]?.phrase, 'e-bike kaufen')
  assert.equal(filterExamples(sample, { ...libraryDefaults, list: 'E-Bike Leasing' }).length, 10)
  assert.equal(filterExamples(sample, libraryDefaults, 'plan').length, 2)
  assert.ok(
    filterExamples(sample, { ...libraryDefaults, focus: 'easy' }).some(
      (row) => row.metrics?.difficulty === 40,
    ),
  )
  assert.ok(
    filterExamples(sample, { ...libraryDefaults, focus: 'easy' }).every(
      (row) => Number(row.metrics?.difficulty) <= 40,
    ),
  )
  assert.deepEqual(
    filterExamples(rankings, { ...rankingDefaults, focus: 'top3', desc: true }).map(
      (row) => row.position,
    ),
    [3, 1],
  )
  assert.deepEqual(
    filterExamples(rankings, { ...rankingDefaults, focus: 'up', text: '/WERKSTATT/' }).map(
      (row) => row.delta,
    ),
    [1],
  )
  assert.deepEqual(
    filterExamples(rankings, { ...rankingDefaults, focus: 'new' }).map((row) => row.delta),
    ['new'],
  )
  assert.deepEqual(
    filterExamples(rankings, { ...rankingDefaults, focus: 'down' }).map((row) => row.delta),
    [-2, -4, -3],
  )
})
await test('a rank change requires two comparable observations and charts stop at gaps', () => {
  const earlier = { ...position, observedAt: position.observedAt - 1000, organic: 6 }
  const missed = { ...earlier, organic: null, absolute: null, url: null }
  const switched = { ...earlier, source: 'file' as const }
  assert.equal(rankChange({ position, previous: earlier }), 2)
  assert.equal(rankChange({ position, previous: missed }), 'new')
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
  assert.deepEqual(aggregateDemand([row], 1), [])
  assert.deepEqual(aggregateDemand([empty, ...sample], 21), [])
})
