import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  AreaGridConfig,
  areaInfo,
  areaStats,
  compareAreaMeasurements,
  compareMaps,
  DocumentId,
  gridPointCount,
  mapsInfo,
  mapsStats,
  type AreaMeasurement,
  type LocalFigures,
  type LocalOverviewQuery,
} from '@crawlfoundry/contracts/documents'
import { areaScheduleService, readLocalOverview, storeDocument } from '@crawlfoundry/core'
import { areaFixture } from '../area-fixture.ts'
import { webGrid } from '../local-fixture.ts'
import { mapsConfig, mapsFixture } from '../maps-fixture.ts'
import { storeMaps } from '../maps-store.ts'
import { setup, type TestSystem } from '../setup.ts'

const when = (day: number) => Date.UTC(2026, 2, day, 12)
async function store(t: TestSystem, body: AreaMeasurement) {
  const { owner, a } = t.fixture
  const draft = { id: DocumentId.parse(randomUUID()), title: 'Mitte', version: null, body }
  return (await storeDocument(t.app, owner, a, { ...draft, maximumCents: 0 })).id
}
const mitte = AreaGridConfig.parse({
  location: 'Mitte',
  market: 'DE',
  language: 'de',
  engine: 'google',
  center: { lat: 52.51, lon: 13.4 },
  radiusM: 1000,
  grid: 'ring9',
  keywords: ['Rosen', 'Gärtnerei'],
  devices: ['mobile'],
  depth: 10,
})
async function plan(t: TestSystem, config: AreaGridConfig) {
  const { owner, a } = t.fixture
  const { item } = await areaScheduleService(t.app, () => undefined).change(owner, a, {
    ...{ action: 'save', config, cadence: 'weekly', maximumRuns: 12, firstAt: null },
    ...{ capPerRunCents: null, capTotalCents: null },
  })
  assert.ok(item)
  return item
}
// Every position one place further down, and a gap where a result stood before.
function worse(body: AreaMeasurement): AreaMeasurement {
  return {
    ...body,
    points: body.points.map((point, i) => ({
      ...point,
      urls:
        i === 1 ? null : point.urls && ['https://neu.example/', ...point.urls.slice(0, i === 5 ? 9 : 8)],
    })),
  }
}

// Ten deep is the first page. A list with fewer organic results is all of it.
const pageOne = (figures: LocalFigures | null | undefined) => figures && figures.found / figures.measured

await test('a place adds up the newest reading of its keywords and compares like with like', async () => {
  await using t = await setup()
  const { a, b, owner, other } = t.fixture
  const read = (query: LocalOverviewQuery) => readLocalOverview(t.app, owner, a, query)
  const nothing = await read({ surface: 'organic' })
  assert.deepEqual([nothing.places, nothing.chosen, nothing.rows.items], [[], null, []])

  const old = areaFixture(when(2))
  const now = { ...worse(areaFixture(when(9))) }
  const first = await store(t, old)
  const second = await store(t, now)
  await store(t, { ...areaFixture(when(9)), phrase: 'Rosen' })
  // Another grid begins a series of its own.
  await store(t, { ...areaFixture(when(5)), phrase: 'Rosen', radiusM: 2000 })
  const west = { ...old, market: { ...old.market, location: 'West' } }
  const far = await store(t, west)

  const found = await read({ surface: 'organic', document: second })
  assert.deepEqual(
    found.places.map((place) => [place.location, place.keywords, place.measured, place.points]),
    [
      ['Mitte', 2, 2, 10],
      ['West', 1, 1, 10],
    ],
  )
  const [place] = found.places
  assert.equal(found.chosen, place?.key)
  const pair = compareAreaMeasurements(areaInfo(now), areaInfo(old), old.domain, 'all', now, old)
  const stats = areaStats(areaInfo(now), now.domain, 'all', now)
  assert.ok(pair && stats)
  const both = pair.rows.filter((point) => point.currentChecked && point.previousChecked)
  assert.ok(both.some((point) => point.currentChecked < 10))
  const won =
    both.filter((point) => point.currentRank !== null).length -
    both.filter((point) => point.previousRank !== null).length
  const row = found.rows.items.find((item) => item.phrase === 'Gärtnerei')
  assert.deepEqual(row?.figures, {
    planned: 10,
    measured: 7,
    found: stats.points.filter((point) => point.rank !== null).length,
    top3: stats.top3,
    top10: stats.top10,
    average: stats.average,
  })
  assert.deepEqual(
    row?.points.map((point) => [point.checked ?? 0, point.rank]),
    stats.points.map((point) => [point.checked, point.rank]),
  )
  assert.deepEqual(row?.change, {
    ...{ id: first, observedAt: when(2), matched: pair.average.matched },
    ...{ current: pair.average.currentAvg, previous: pair.average.previousAvg },
    points: won,
  })
  assert.deepEqual(row?.leader, { name: 'neu.example', own: false, points: 7 })
  assert.deepEqual(
    row?.course.map(({ day }) => day),
    ['2026-03-02', '2026-03-09'],
  )
  // The gap and the other grid are no loss of the place either.
  assert.deepEqual(place?.change, { series: 1, points: row?.change?.points })
  const rosen = found.rows.items.find((item) => item.phrase === 'Rosen')
  assert.deepEqual([rosen?.change, rosen?.course.length], [null, 1])
  assert.deepEqual(place?.figures?.top10, {
    hits: (row?.figures?.top10.hits ?? 0) + (rosen?.figures?.top10.hits ?? 0),
    eligible: (row?.figures?.top10.eligible ?? 0) + (rosen?.figures?.top10.eligible ?? 0),
  })
  assert.deepEqual(
    place?.course.map(({ day }) => day),
    ['2026-03-02', '2026-03-05', '2026-03-09'],
  )
  assert.equal(place?.course.at(-1)?.share, pageOne(place?.figures))

  assert.equal((await read({ surface: 'organic', document: far })).rows.items.length, 1)
  assert.equal(
    (await read({ surface: 'organic', place: found.places[1]?.key })).chosen,
    found.places[1]?.key,
  )
  // An address only carries the beginning of the key. An unknown one opens the first place.
  assert.equal(
    (await read({ surface: 'organic', place: found.places[1]?.key.slice(0, 8) })).chosen,
    found.places[1]?.key,
  )
  assert.equal((await read({ surface: 'organic', place: 'ffffffff' })).chosen, found.places[0]?.key)
  assert.equal((await readLocalOverview(t.app, owner, b, { surface: 'organic' })).total, 0)
  assert.equal(
    (await readLocalOverview(t.app, owner, b, { surface: 'organic', document: second })).chosen,
    null,
  )
  await assert.rejects(readLocalOverview(t.app, other, a, { surface: 'organic' }))
})
function importedGrid(day: number) {
  const options = { spot: mitte, location: mitte.location }
  return { ...webGrid('Gärtnerei', when(day), () => 1, options), source: 'Import' }
}

await test('an import with other points stays separate from a planned grid', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const grid = await plan(t, mitte)
  const measured = await store(t, importedGrid(2))
  const document = await store(t, areaFixture(when(3)))
  const read = (query: Omit<LocalOverviewQuery, 'surface'>) =>
    readLocalOverview(t.app, owner, a, { surface: 'organic', ...query })
  const planned = await read({ place: grid.id })
  assert.equal(planned.rows.items[1]?.id, measured)
  const separate = await read({ document })
  assert.notEqual(separate.chosen, grid.id)
  assert.deepEqual(
    separate.rows.items.map((row) => row.id),
    [document],
  )
})

await test('a stored grid shows its keywords in their order, measured or not', async () => {
  await using t = await setup()
  const { a, owner, reader } = t.fixture
  await store(t, importedGrid(2))
  await store(t, { ...importedGrid(3), phrase: 'Baum' })
  // Measured by Crawl Foundry for a keyword that is no longer part of the grid.
  await store(t, { ...importedGrid(3), phrase: 'Alt', source: 'Local Tracking' })
  const item = await plan(t, mitte)
  const found = await readLocalOverview(t.app, owner, a, { surface: 'organic' })
  assert.deepEqual(
    found.rows.items.map((row) => [row.phrase, row.planned, row.id !== null]),
    [
      ['Rosen', true, false],
      ['Gärtnerei', true, true],
      ['Baum', false, true],
    ],
  )
  const [place] = found.places
  assert.deepEqual(
    [found.places.length, found.rows.total, place?.key, place?.schedule?.id, place?.points],
    [1, 3, item.id, item.id, gridPointCount('ring9')],
  )
  assert.deepEqual([place?.keywords, place?.measured], [3, 2])
  // Someone who only reads sees the results, never the schedule.
  const seen = await readLocalOverview(t.app, reader, a, { surface: 'organic' })
  assert.deepEqual(
    [seen.places.length, seen.places[0]?.schedule, seen.places[0]?.measured],
    [1, null, 3],
  )

  // A second one at the same place stands beside it, a finished one does not.
  const second = await plan(t, { ...mitte, keywords: ['Tulpen'], devices: ['desktop'] })
  const both = await readLocalOverview(t.app, owner, a, { surface: 'organic', place: second.id })
  assert.deepEqual(
    [both.places.map(({ key }) => key), both.rows.items.map((row) => row.phrase)],
    [[item.id, second.id], ['Tulpen']],
  )
  await t.admin.query("UPDATE jobs.area_schedule SET state='complete' WHERE id=$1", [second.id])
  const one = await readLocalOverview(t.app, owner, a, { surface: 'organic', place: second.id })
  assert.deepEqual([one.places.map(({ key }) => key), one.chosen], [[item.id], item.id])
  assert.equal((await readLocalOverview(t.app, owner, a, { surface: 'maps' })).total, 0)
})

await test('Google Maps compares the listing over the same points', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const old = mapsFixture(when(2))
  const now = mapsFixture(when(9))
  now.places.push({ ...now.places[1]!, reviews: 22 })
  now.points = now.points.map((point, i) =>
    i === 0
      ? { ...point, result: null }
      : i === 1
        ? { ...point, result: { checked: 20, rank: null, places: [4, 2] } }
        : point,
  )
  await storeMaps(t.urls, a, [old, now])
  const found = await readLocalOverview(t.app, owner, a, { surface: 'maps' })
  const [place] = found.places
  const [row] = found.rows.items
  const [stats, before] = [mapsStats(mapsInfo(now), 'all'), mapsStats(mapsInfo(old), 'all')]
  const pair = compareMaps(mapsInfo(now), mapsInfo(old), stats, before)
  assert.ok(pair && place && row)
  assert.deepEqual([place.business?.name, place.points], [mapsConfig.business.name, 9])
  assert.deepEqual([row.figures?.found, row.figures?.average], [stats.found, stats.average])
  assert.deepEqual(
    [row.change?.matched, row.change?.current, row.change?.previous],
    [pair.average.matched, pair.average.current, pair.average.previous],
  )
  // One listing vanished, the point without an answer does not count.
  assert.deepEqual([row.change?.points, place.change], [-1, { series: 1, points: -1 }])
  assert.deepEqual(row.leader, { name: 'Blumen Beet', own: false, points: 4 })
})

await test('planned terms already shown do not become waiting on page two', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const grid = importedGrid(3)
  await store(t, grid)
  for (let i = 0; i < 40; i++) await store(t, { ...grid, phrase: 'Baum ' + i })
  await plan(t, mitte)
  const read = (page: number) => readLocalOverview(t.app, owner, a, { surface: 'organic', page })
  const [first, second] = [await read(1), await read(2)]
  assert.equal(first.rows.total, 42)
  assert.equal(second.rows.total, first.rows.total)
  assert.equal(first.rows.items.length + second.rows.items.length, 42)
})
