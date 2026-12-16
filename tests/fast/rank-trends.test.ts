import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Detail, Filter, KeywordRow, Position, historyLimit } from '@crawlfoundry/contracts/keywords'
import { dailyRankings, rankDemand, rankSeries } from '../../apps/web/src/rank-trends-data.ts'
import { nextStep, pageSwitches, rankingFilter, rankingRow } from '../../apps/web/src/ranking-data.ts'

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
  assert.equal(filter.since, Date.UTC(2026, 11, 6))
  assert.equal(filter.daily, true)
  assert.equal(filter.rankDepth, 20)
  assert.deepEqual(Filter.parse(filter), filter)
  for (const patch of [{ tracked: false }, { daily: undefined }, { rankDepth: 101 }, { rankDepth: 0 }]) {
    assert.equal(Filter.safeParse({ ...filter, ...patch }).success, false)
  }
  assert.equal(rankingFilter({}, now).since, rankingFilter({ zeit: '30' }, now).since)
})

await test('3 → 12 → 7 over two UTC days means a four-place loss and no transient URL change', () => {
  const row = keyword([
    reading(7),
    { ...reading(12, now - 3600000), url: 'https://garten.example/neu/' },
    reading(3, now - day),
  ])
  const latest = rankingRow(row, '7', now)
  assert.deepEqual(
    latest.history.map(({ organic }) => organic),
    [7, 3],
  )
  assert.equal(latest.delta, -4)
  assert.equal(nextStep(latest), 'rnDrop')
  assert.equal(latest.lost, false)
  assert.equal(latest.switched, false)
  assert.deepEqual(pageSwitches([latest]), [])
  assert.equal(rankingRow(keyword(row.history?.slice(0, 2) ?? []), '7', now).delta, null)
  assert.equal(nextStep(rankingRow(row, '7', now, 10)), 'rnOtherDepth')
  const filtered = rankingRow(
    keyword([reading(1, now, 10), reading(7, now - 1), reading(3, now - day)]),
    '7',
    now,
    100,
  )
  assert.equal(filtered.position?.organic, 7)
  assert.equal(filtered.delta, -4)
})

await test('daily demand and modeled clicks only use then-known volumes and keep calendar gaps empty', () => {
  const row = keyword([reading(1), reading(3, now - 2 * day), reading(4, now - 3 * day)], 1000)
  row.rankVolumes?.push({ observedAt: now - 2 * day, volume: 0 })
  const days = dailyRankings([
    rankingRow(row, '7', now),
    rankingRow(keyword([reading(null, now, 5)], 300), '7', now),
  ])
  assert.deepEqual(rankSeries(days, 'rnClicks'), [
    { date: '2026-12-09', value: null },
    { date: '2026-12-10', value: 0 },
    { date: '2026-12-11', value: null },
    { date: '2026-12-12', value: 276 },
  ])
  assert.deepEqual(
    rankSeries(days, 'rnDemand').map((p) => p.value),
    [null, 0, null, 1000],
  )
  assert.deepEqual(
    rankSeries(days, 'rnMean').map((p) => p.value),
    [4, 3, null, 1],
  )
  assert.deepEqual(days.at(-1)?.rnVisibility, { value: 100, count: 1 })
  assert.deepEqual(days.at(-1)?.rnTop, { value: 1, count: 1 })
  assert.equal(days.at(-1)?.measured, 2)
  assert.deepEqual(rankSeries([], 'rnMean'), [])
})

await test('position groups retain a real zero and missing volumes but omit unranked keywords from the scatter', () => {
  const rows = [
    keyword([reading(1)], 0),
    keyword([reading(2)]),
    keyword([reading(4)], 1000),
    keyword([reading(10)], 900),
    keyword([reading(11)]),
    keyword([reading(100)], 1),
    keyword([reading(null)], 300),
    keyword([], 400),
  ].map((row) => rankingRow(row, '7', now))
  const groups = rankDemand(rows)
  assert.deepEqual(
    groups.map(({ volume }) => volume),
    [0, null, 1900, null, null, null, null, 1],
  )
  assert.deepEqual(
    groups.flatMap(({ points }) => points.map(({ rank }) => rank)),
    [1, 4, 10, 100],
  )
  assert.equal(groups[1]?.entries.length, 1)
  assert.equal(groups[1]?.points.length, 0)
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

  const spanning = keyword(
    [
      reading(2, now),
      { ...compact, observedAt: archivedAt },
      { ...compact, observedAt: archivedAt - 2 * day, organic: null, absolute: null, url: null },
    ],
    500,
  )
  const ranked = rankingRow(spanning, 'all', now)
  const days = dailyRankings([ranked])
  assert.deepEqual(
    days.map((d) => d.date),
    [
      new Date(archivedAt - 2 * day).toISOString().slice(0, 10),
      new Date(archivedAt).toISOString().slice(0, 10),
      new Date(now).toISOString().slice(0, 10),
    ],
  )
  const series = rankSeries(days, 'rnMean')
  assert.equal(series.length, 423)
  assert.deepEqual(series.slice(0, 3), [
    { date: '2025-10-16', value: null },
    { date: '2025-10-17', value: null },
    { date: '2025-10-18', value: 8 },
  ])
  assert.ok(series.slice(3, -1).every((point) => point.value === null))
  assert.deepEqual(series.at(-1), { date: '2026-12-12', value: 2 })
  assert.equal(days[0]?.measured, 1)
  assert.deepEqual(days[0]?.rnMean, { value: null, count: 0 })
  assert.deepEqual(days[1]?.rnTop, { value: 1, count: 1 })
})
