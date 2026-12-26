// One set of figures for local rankings: what the browser counts, what one reading counts and what the
// database counts over many grids.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  areaInfo,
  areaStats,
  compareAreaMeasurements,
  compareMaps,
  DocumentId,
  extractedCompetitors,
  listingKey,
  mapsInfo,
  mapsStats,
  type AreaMeasurement,
  type LocalFigures,
} from '@crawlfoundry/contracts/documents'
import {
  browseDocuments,
  compareLocal,
  readLocalCourse,
  readLocalMeasurement,
  readLocalRivals,
  readLocalSummary,
  storeDocument,
} from '@crawlfoundry/core'
import { agentServer } from '../agent.ts'
import { areaFixture } from '../area-fixture.ts'
import { mapsFixture, rivalPlace } from '../maps-fixture.ts'
import { storeMaps } from '../maps-store.ts'
import { setup } from '../setup.ts'

const at = (time: string) => Date.parse(time + 'T18:00:00Z')
const days = { from: '2025-11-01', to: '2025-11-30' }
// The average is a rounded number in the database and in the browser.
const close = ({ average, ...figures }: LocalFigures) => ({
  ...figures,
  average: average === null ? null : Math.round(average * 1e9) / 1e9,
})
function browserFigures(body: AreaMeasurement): LocalFigures {
  const stats = areaStats(areaInfo(body), body.domain, 'all', body)!
  return {
    planned: stats.planned,
    measured: stats.planned - stats.missing,
    found: stats.points.filter((point) => point.rank !== null).length,
    top3: stats.top3,
    top10: stats.top10,
    average: stats.average,
  }
}

await test('grids show the same figures one by one and all together', async (suite) => {
  await using t = await setup()
  const { a, b, owner, reader, other } = t.fixture
  const store = async (body: AreaMeasurement) => {
    const draft = { id: DocumentId.parse(randomUUID()), title: 'Mitte', version: null, body }
    return (await storeDocument(t.app, owner, a, { ...draft, maximumCents: 0 })).id
  }
  const first = areaFixture(at('2025-11-02'))
  const next = areaFixture(at('2025-11-20'))
  // The best point is lost, a shallow one is checked and one point fails.
  next.points[0]!.urls = next.points[6]!.urls
  next.points[1]!.urls = next.points[1]!.urls!.slice(0, 2)
  next.points[2]!.urls = null
  next.points[8]!.urls = first.points[0]!.urls
  const earlier = await store(first)
  const current = await store(next)
  // A second reading of the same week, and another keyword in another place.
  const same = await store({ ...first, observedAt: at('2025-11-01') })
  await store({
    ...first,
    phrase: 'Baumschule',
    market: { ...first.market, location: 'Pankow' },
    observedAt: at('2025-11-05'),
  })
  const maps = mapsFixture(at('2025-11-02'))
  const later = mapsFixture(at('2025-11-20'))
  later.points[1] = { ...later.points[1]!, result: { checked: 20, rank: 5, places: [1] } }
  await storeMaps(t.urls, a, [maps, later])
  const newestMaps = (await browseDocuments(t.app, owner, a, { kind: 'mapsMeasurement', page: 1 }))
    .items[0]!.id

  await suite.test('one grid names every point and its first results', async () => {
    const found = await readLocalMeasurement(t.app, reader, a, { id: current, results: 2 })
    assert.deepEqual(found.subject, { key: 'garten.example', name: 'garten.example', own: true })
    assert.deepEqual(found.figures, browserFigures(next))
    assert.equal(found.points.length, 10)
    assert.deepEqual(
      found.points.map((point) => point.rank),
      areaStats(areaInfo(next), next.domain, 'all', next)!.points.map((point) => point.rank),
    )
    assert.equal(found.points[2]?.checked, null)
    assert.deepEqual(
      found.points[3]?.results.map((row) => [row.rank, row.name]),
      [
        [1, 'beet.example'],
        [2, 'other.example'],
      ],
    )
    const inner = await readLocalMeasurement(t.app, owner, a, { id: current, band: 'inner' })
    assert.ok(inner.points.length < 10 && inner.points.every((point) => point.metres <= 500))
    const place = await readLocalMeasurement(t.app, owner, a, {
      id: newestMaps,
      subject: listingKey(rivalPlace)!,
      results: 1,
    })
    assert.deepEqual([place.subject.name, place.subject.own], ['Blumen Beet', false])
    assert.equal(place.points[1]?.rank, 1)
    assert.equal(place.points[1]?.results[0]?.reviews, 21)
    const unknown = { id: newestMaps, subject: 'c1' }
    await assert.rejects(readLocalMeasurement(t.app, owner, a, unknown), { code: 'not_found' })
  })

  await suite.test('others in the grid come in the order of the page', async () => {
    const found = await readLocalRivals(t.app, owner, a, { id: current })
    assert.deepEqual(
      found.rivals.map((rival) => rival.key),
      extractedCompetitors(next),
    )
    assert.deepEqual(found.own.figures, browserFigures(next))
    assert.deepEqual(
      found.rivals.filter((rival) => rival.declared).map((rival) => rival.key),
      ['beet.example'],
    )
    const places = await readLocalRivals(t.app, owner, a, { id: newestMaps })
    assert.equal(places.rivals[0]?.name, 'Blumen Beet')
  })

  await suite.test('two dates are compared at the same points', async () => {
    const found = await compareLocal(t.app, owner, a, { id: current })
    const expected = compareAreaMeasurements(
      areaInfo(next),
      areaInfo(first),
      next.domain,
      'all',
      next,
      first,
    )!
    assert.equal(found.base?.id, earlier)
    assert.deepEqual(
      [found.top3.eligible, found.top3.current, found.top3.previous],
      [expected.top3.eligible, expected.top3.currentHits, expected.top3.previousHits],
    )
    assert.deepEqual(
      found.points.map((point) => [point.delta, point.status]),
      expected.rows.map((row) => [row.delta, row.status]),
    )
    assert.equal((await compareLocal(t.app, owner, a, { id: same })).base, null)
    const listed = await compareLocal(t.app, owner, a, { id: newestMaps })
    const [now, before] = [mapsInfo(later), mapsInfo(maps)]
    const pair = compareMaps(now, before, mapsStats(now, 'all'), mapsStats(before, 'all'))!
    assert.deepEqual(
      listed.points.map((point) => [point.delta, point.status]),
      pair.rows.map((row) => [row.delta, row.status]),
    )
    const wrong = { id: current, base: newestMaps }
    await assert.rejects(compareLocal(t.app, owner, a, wrong), { code: 'invalid_request' })
  })

  await suite.test('the course keeps the newest reading of an interval', async () => {
    const found = await readLocalCourse(t.app, owner, a, { ...days, interval: 'week' })
    assert.equal(found.total, 3)
    const line = found.items.find((row) => row.phrase === 'Gärtnerei' && row.surface === 'organic')!
    assert.equal(line.id, current)
    assert.deepEqual(
      line.points.map((point) => [point.from, point.id]),
      [
        ['2025-10-27', earlier],
        ['2025-11-17', current],
      ],
    )
    assert.deepEqual(
      line.points.map((point) => close(point.figures)),
      [close(browserFigures(first)), close(browserFigures(next))],
    )
    const listed = found.items.find((row) => row.surface === 'maps')!
    const { planned, measured, found: hits, top3, top10, average } = mapsStats(mapsInfo(later), 'all')
    assert.deepEqual(
      close(listed.points.at(-1)!.figures),
      close({ planned, measured, found: hits, top3, top10, average }),
    )
    assert.equal(listed.business?.name, 'Gärtnerei Beispiel')
    const daily = await readLocalCourse(t.app, owner, a, { ...days, interval: 'day', series: current })
    assert.deepEqual([daily.total, daily.items[0]?.points.length], [1, 3])
    const rival = { ...days, domain: 'beet.example', series: current }
    const beet = await readLocalCourse(t.app, owner, a, rival)
    const against = areaStats(areaInfo(next), 'beet.example', 'all', next)!
    assert.deepEqual(beet.items[0]?.points.at(-1)?.figures.top3, against.top3)
  })

  await suite.test('all places stand side by side with their change', async () => {
    const found = await readLocalSummary(t.app, owner, a, days)
    assert.deepEqual(
      found.items.map((row) => [row.location, row.surface, row.series, row.compared]),
      [
        ['Mitte', 'maps', 1, 1],
        ['Mitte', 'organic', 1, 1],
        ['Pankow', 'organic', 1, 0],
      ],
    )
    const mitte = found.items[1]!
    assert.deepEqual(close(mitte.figures), close(browserFigures(next)))
    const pair = compareAreaMeasurements(areaInfo(next), areaInfo(first), next.domain, 'all')!
    for (const key of ['top3', 'top10'] as const)
      assert.deepEqual(mitte.change?.[key], {
        eligible: pair[key].eligible,
        current: pair[key].currentHits,
        previous: pair[key].previousHits,
      })
    assert.equal(found.items[2]?.change, null)
    const early = await readLocalSummary(t.app, owner, a, { from: '2025-11-05', to: '2025-11-06' })
    assert.deepEqual(
      early.items.map((row) => row.location),
      ['Pankow'],
    )
  })

  await suite.test('programs see the points without a hit beside the average', async () => {
    await using server = await agentServer(t)
    const program = await server.connect('mcp')
    const read = async (input: object) => {
      const { body, text } = await server.call(program, 'local_get', { site: a, ...input, ...days })
      assert.ok(body.data, text)
      return body.data as { items: { [name: string]: unknown }[] }
    }
    const { measured, found, average } = browserFigures(next)
    assert.ok(measured > found)
    const { items: places } = await read({ view: 'summary' })
    assert.partialDeepStrictEqual(places[1], {
      radiusM: next.radiusM,
      figures: { notFound: measured - found, averagePosition: Math.round(average! * 10) / 10 },
    })
    const series = (await read({ view: 'timeline', interval: 'week' })).items.find(
      (row) => row.phrase === 'Gärtnerei' && row.surface === 'organic',
    )
    assert.partialDeepStrictEqual((series?.points as object[]).at(-1), { notFound: measured - found })
    const { body } = await server.call(program, 'local_get', {
      ...{ site: a, view: 'compare', measurementId: current },
    })
    const { verdict } = body.data as { verdict: string }
    assert.match(verdict, /At 1 of them it is no longer found, averagePosition leaves those out\.$/)
  })

  await suite.test('nothing leaves the website', async () => {
    await assert.rejects(readLocalSummary(t.app, other, a, days))
    await assert.rejects(readLocalMeasurement(t.app, other, a, { id: current }))
    await assert.rejects(readLocalMeasurement(t.app, owner, b, { id: current }), { code: 'not_found' })
    await assert.rejects(compareLocal(t.app, owner, b, { id: current }), { code: 'not_found' })
    assert.equal((await readLocalCourse(t.app, owner, b, { ...days, series: current })).total, 0)
  })
})
