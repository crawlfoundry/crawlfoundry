import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Detail, Filter, KeywordRow, Position, historyLimit } from '@crawlfoundry/contracts/keywords'
import { rankingFilter } from '../../apps/web/src/ranking-data.ts'

const now = Date.UTC(2026, 11, 12, 14)
const day = 86400000
function reading(organic: number | null, observedAt = now, depth = 100): Position {
  return {
    organic,
    observedAt,
    depth,
    absolute: organic,
    source: 'manual',
    url: organic ? 'https://garten.example/rosen/' : null,
  }
}
function keyword(history: Position[], volume?: number) {
  return KeywordRow.parse({
    id: randomUUID(),
    phrase: 'Rosen schneiden',
    market: 'DE',
    device: 'desktop',
    language: 'de',
    location: null,
    engine: 'google',
    lists: [],
    topic: null,
    version: 1,
    source: 'manual',
    tracked: true,
    position: history[0] ?? null,
    previous: history[1] ?? null,
    history,
    rankDepths: [...new Set(history.map((point) => point.depth))],
    rankVolumes: volume == null ? [] : [{ observedAt: now, volume }],
    createdAt: now - 30 * day,
    updatedAt: now,
    metrics:
      volume == null
        ? null
        : {
            kind: 'metrics',
            source: 'manual',
            observedAt: now,
            costCents: 0,
            value: { volume, trend: [], difficulty: null, cpc: null, intent: null, competition: null },
          },
  })
}

await test('ranking filters use UTC periods and exact search depth only for tracked daily series', () => {
  const filter = rankingFilter({ zeit: '7', rnDepth: 20 }, now)
  assert.equal(filter.since, Date.UTC(2026, 11, 5))
  assert.equal(filter.daily, true)
  assert.equal(filter.rankDepth, 20)
  assert.deepEqual(Filter.parse(filter), filter)
  for (const patch of [{ tracked: false }, { daily: undefined }, { rankDepth: 101 }, { rankDepth: 0 }]) {
    assert.equal(Filter.safeParse({ ...filter, ...patch }).success, false)
  }
  assert.equal(rankingFilter({}, now).since, rankingFilter({ zeit: '30' }, now).since)
})

await test('compact archived positions extend Detail history beyond 365 without turning gaps into zeros', () => {
  const archivedAt = now - 420 * day
  const compact: Position = {
    organic: 8,
    observedAt: archivedAt,
    depth: 100,
    absolute: 10,
    source: 'provider',
    url: 'https://garten.example/alt/',
    compact: true,
  }
  assert.deepEqual(Position.parse(compact), compact)
  assert.equal(Position.safeParse({ ...compact, compact: false }).success, false)

  const longHistory: Position[] = Array.from({ length: 370 }, (_, index) =>
    index < 365
      ? reading(1 + (index % 10), now - index * day)
      : { ...compact, observedAt: now - (410 + index - 365) * day, organic: index === 368 ? null : 8 },
  )
  const entry = keyword(longHistory.slice(0, 2), 800)
  const parsed = Detail.parse({
    workspaceId: randomUUID(),
    revision: 1,
    entry,
    history: longHistory,
    historyMore: true,
    results: null,
    metricsHistory: [],
    costCents: 0,
  })
  assert.equal(parsed.history.length, 370)
  assert.equal(parsed.historyMore, true)
  assert.equal(parsed.history[364]?.compact, undefined)
  assert.equal(parsed.history[365]?.compact, true)
  assert.equal(parsed.history[368]?.organic, null)
  assert.equal(historyLimit, 5000)
})
