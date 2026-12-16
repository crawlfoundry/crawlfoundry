import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Detail, KeywordRow, type Position } from '@crawlfoundry/contracts/keywords'
import {
  inPeriod,
  rankingRow,
  rankingDays,
  rankingSummary,
  landingPages,
  nextStep,
  multiplePages,
  matchesResults,
  organicSample,
  pageSwitches,
  rankingRivals,
} from '../../apps/web/src/ranking-data.ts'

const now = Date.UTC(2026, 11, 12, 14)
const old = now - 7 * 86400000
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
    createdAt: old,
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
const view = (history: Position[], volume?: number) => rankingRow(keyword(history, volume), 'all', now)

await test('visibility is normalized, estimates preserve zero, shallow misses and absent observations stay unknown', () => {
  const unknown = [view([]), view([reading(null, now, 5)], 200)]
  const empty = rankingSummary(unknown)
  assert.equal(empty.visibility, null)
  assert.equal(empty.clicks, null)
  assert.equal(empty.average, null)
  assert.equal(empty.measured, 1)
  assert.equal(empty.counts.outside, 1)
  assert.equal(empty.counts.missing, 1)
  const zero = rankingSummary([view([reading(1)], 0)])
  assert.equal(zero.clicks, 0)
  assert.equal(zero.visibility, 100)
  const result = rankingSummary([
    ...unknown,
    view([reading(1, now, 3)], 1000),
    view([reading(11)], 100),
    view([reading(null, now, 10)]),
    view([reading(1)]),
  ])
  assert.equal(result.eligible, 4)
  assert.equal(result.found, 3)
  assert.equal(result.average, 13 / 3)
  assert.equal(result.visibility, 50)
  assert.equal(result.volumes, 2)
  assert.equal(result.clicks, 276)
  assert.deepEqual(result.counts, { top3: 2, top10: 0, top20: 1, further: 0, outside: 2, missing: 1 })
})

await test('UTC day boundaries and the latest reading per day apply independently for every tracked term', () => {
  const first = Date.UTC(2026, 11, 6)
  const recent = reading(null)
  const prior = reading(2, now - 1)
  const history = [recent, prior, reading(5, first), reading(7, first - 1)]
  assert.deepEqual(inPeriod(history, '7', now), history.slice(0, 3))
  assert.deepEqual(inPeriod(history, '28', now), history)
  assert.deepEqual(inPeriod([reading(1, now + 1), recent], undefined, now), [recent])
  const latest = rankingRow(keyword(history), '7', now)
  assert.deepEqual(rankingDays([latest]), ['2026-12-06', '2026-12-12'])
  assert.deepEqual(latest.daily.get('2026-12-12'), recent)
  assert.equal(latest.lost, true)
  const stale = rankingRow(keyword([reading(8, old)]), '7', now)
  assert.equal(stale.position, null)
  assert.equal(nextStep(stale), 'rnStale')
  assert.equal(nextStep(view([])), 'rnFirst')
  assert.equal(rankingRow(keyword([recent, reading(2, old)]), '7', now).lost, false)
})

await test('top ten losses and URL switches require comparable snapshots, including sufficient depth', () => {
  const a = reading(6, old)
  const b = { ...reading(12), url: 'https://garten.example/blog/' }
  const moved = view([b, a])
  assert.equal(moved.switched, true)
  assert.equal(moved.delta, -6)
  assert.equal(nextStep(moved), 'rnLost')
  assert.equal(nextStep(view([{ ...b, organic: 9 }, a])), 'rnSwitch')
  for (const previous of [
    { ...a, depth: 10 },
    { ...a, source: 'file' as const },
    { ...a, observedAt: now },
  ]) {
    const changed = view([b, previous])
    assert.equal(changed.switched, false)
    assert.equal(changed.lost, false)
    assert.equal(changed.delta, null)
  }
  assert.equal(nextStep(view([reading(null, now, 6), { ...a, depth: 6 }])), 'rnShallow')
  assert.equal(nextStep(view([reading(17)])), 'rnReach')
  assert.equal(nextStep(view([reading(5), a])), null)
  assert.equal(nextStep(view([reading(null, now, 10), { ...a, depth: 10 }])), 'rnLost')
  assert.equal(nextStep(view([reading(7), a])), 'rnDrop')
})

await test('landing pages include only current hits and warn only on distinct organic URLs in the same results', () => {
  const latest = reading(4)
  const pages = landingPages([
    view([latest]),
    view([reading(8)]),
    view([reading(null), latest]),
    view([]),
  ])
  assert.equal(pages.length, 1)
  assert.equal(pages[0]?.average, 6)
  assert.equal(pages[0]?.keywords.length, 2)
  const hit = { url: 'https://garten.example/rosen/', title: null, organic: 1, absolute: 1 }
  const results = [
    hit,
    { ...hit, organic: 2 },
    { ...hit, url: 'https://falschgarten.example/' },
    { ...hit, organic: null, url: 'https://garten.example/werbung/' },
  ]
  assert.deepEqual(multiplePages(results, 'garten.example'), [])
  const second = { ...hit, organic: 5, url: 'https://blog.garten.example/rose/' }
  assert.deepEqual(multiplePages([...results, second], 'garten.example'), [
    [hit.url, 1],
    [second.url, 5],
  ])
})

await test('topic coverage includes unmeasured terms while URL and first-directory groups only count current hits on the same origin', () => {
  const rows = ['rosen/rot/', 'rosen/weiss/', 'start.html'].map((path, i) => {
    const url = 'https://garten.example/' + path
    const row = keyword([{ ...reading(i + 1), url }])
    return rankingRow({ ...row, topic: 'Blumen' }, '7', now)
  })
  rows.push(
    view([{ ...reading(7), url: 'https://shop.garten.example/rosen/rot/' }]),
    rankingRow({ ...keyword([]), topic: 'Blumen' }, '7', now),
    view([reading(null)]),
  )
  assert.equal(landingPages(rows).length, 4)
  assert.deepEqual(
    landingPages(rows, 'directory').map((r) => [r.group, r.found]),
    [
      ['https://garten.example/rosen/', 2],
      ['https://garten.example/', 1],
      ['https://shop.garten.example/rosen/', 1],
    ],
  )
  assert.deepEqual(
    landingPages(rows, 'topic').map((r) => [r.group, r.keywords.length, r.measured, r.found, r.average]),
    [
      ['Blumen', 4, 3, 3, 2],
      [null, 2, 2, 1, 7],
    ],
  )
})

await test('switches retain both timestamps, never bridge a miss, source change, depth change or period boundary', () => {
  const url = 'https://garten.example/anders/'
  const day = 86400000
  const history = [
    reading(1),
    { ...reading(2, now - day), url },
    reading(null, now - 2 * day),
    reading(2, now - 3 * day, 10),
    { ...reading(3, now - 4 * day, 10), url },
    { ...reading(2, now - 5 * day, 10), source: 'file' as const },
    { ...reading(3, now - 6 * day, 10), url },
    reading(1, old, 10),
  ]
  const rows = [rankingRow(keyword(history), '7', now)]
  assert.deepEqual(
    pageSwitches(rows).map(({ before, after }) => [before.observedAt, after.observedAt]),
    [
      [now - day, now],
      [now - 4 * day, now - 3 * day],
    ],
  )
  assert.equal(pageSwitches(rows, 10).length, 1)
  assert.equal(pageSwitches(rows, 5).length, 0)
})

function measured(phrase: string, urls: string[], own: number | null, location: string | null = null) {
  const point = { ...reading(own, now, urls.length), url: own == null ? null : (urls[own - 1] ?? null) }
  const row = KeywordRow.parse({
    ...keyword([point]),
    phrase,
    location,
    organicResults: urls.map((url, i) => ({ url, organic: i + 1 })),
  })
  return rankingRow(row, '7', now)
}

await test('competitors need distinct keywords in one market and count the best organic subdomain hit only once per SERP', () => {
  const own = 'https://garten.example/rosen/'
  const rival = 'https://nachbar.example/'
  const shop = 'https://shop.nachbar.example/'
  const sample = organicSample(
    [
      measured('Rosen', [own, shop, rival, 'https://blog.garten.example/rosen/'], 1),
      measured('Dünger', [rival, rival], null),
      measured('Werkzeug', [own, 'https://falschgarten.example/'], 1),
      measured('Erde', [rival, shop], null, 'Aachen'),
      view([]),
    ],
    'garten.example',
  )
  assert.equal(sample.length, 4)
  const rivals = rankingRivals(sample, 'garten.example')
  assert.equal(rivals.length, 1)
  const [first] = rivals
  assert.ok(first)
  assert.equal(first.host, 'nachbar.example')
  assert.equal(first.total, 3)
  assert.equal(first.shared, 1)
  assert.deepEqual(
    first.matches.map((hit) => [hit.entry.row.phrase, hit.organic, hit.url]),
    [
      ['Rosen', 2, shop],
      ['Dünger', 1, rival],
    ],
  )
})

await test('stored SERP evidence must agree with the selected reading, exact context, positions and organic URLs', () => {
  const own = 'https://garten.example/rosen/'
  const other = 'https://nachbar.example/'
  const sample = measured('Rosen', [own, other], 1)
  const { row, position } = sample
  assert.ok(position)
  const results = {
    kind: 'serp',
    source: 'manual',
    observedAt: now,
    costCents: 0,
    value: {
      depth: 2,
      results: [
        { url: own, organic: 1, absolute: 1, title: null },
        { url: other, organic: null, absolute: 2, title: null },
        { url: other, organic: 2, absolute: 3, title: null },
      ],
    },
  }
  const detail = Detail.parse({
    workspaceId: randomUUID(),
    revision: 1,
    entry: row,
    results,
    history: [position],
    metricsHistory: [],
    costCents: 0,
  })
  assert.equal(matchesResults(sample, detail), true)
  assert.equal(matchesResults(sample, { ...detail, entry: { ...row, location: 'Berlin' } }), false)
  assert.equal(matchesResults(sample, { ...detail, entry: { ...row, version: row.version + 1 } }), false)
  assert.equal(matchesResults(sample, { ...detail, results: null }), false)
  assert.equal(
    matchesResults(sample, Detail.parse({ ...detail, results: { ...results, observedAt: old } })),
    false,
  )
  const mismatch = {
    ...sample,
    row: {
      ...row,
      organicResults: [
        { organic: 1, url: other },
        { organic: 2, url: own },
      ],
    },
  }
  assert.equal(matchesResults(mismatch, detail), false)
  assert.deepEqual(
    organicSample(
      [
        mismatch,
        { ...sample, position: { ...position, observedAt: old } },
        { ...sample, position: { ...position, source: 'file' } },
        { ...sample, row: { ...row, organicResults: [{ organic: 1, url: own }] } },
        {
          ...sample,
          row: {
            ...row,
            organicResults: [
              { organic: 1, url: own },
              { organic: 1, url: other },
            ],
          },
        },
        rankingRow(row, '7', now + 10 * 86400000),
      ],
      'garten.example',
    ),
    [],
  )
})
