import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  MapsMeasurement,
  buildAreaPoints,
  mapsInfo,
  type MapsPlace,
} from '@crawlfoundry/contracts/documents'
import { fraction } from '../../apps/web/src/area-data.ts'
import {
  compareMaps,
  mapsCsvRows,
  mapsRankText,
  mapsRivals,
  mapsStats,
  readMapsDetails,
} from '../../apps/web/src/maps-data.ts'

const place = (cid: string, name: string): MapsPlace => ({
  cid,
  placeId: null,
  name,
  address: null,
  domain: null,
  category: null,
  rating: null,
  reviews: null,
  position: null,
})
type Result = { checked: number; rank: number | null; places: number[] } | null
const center = { lat: 52.51, lon: 13.4 }
// The own business is place 0, its rivals are 1 and 2.
function measure(results: Result[], observedAt = 1_766_500_000_000) {
  return MapsMeasurement.parse({
    kind: 'mapsMeasurement',
    domain: 'shop.example',
    business: { id: '11111111-1111-4111-8111-111111111111', cid: '1', placeId: null, name: 'Own' },
    phrase: 'garden',
    market: { engine: 'google', market: 'DE', language: 'de', device: 'mobile', location: 'Berlin' },
    observedAt,
    source: 'Local Tracking',
    sourceVersion: '1',
    center,
    radiusM: 2000,
    grid: 'ring9',
    depth: 20,
    zoom: 13,
    places: [place('1', 'Own'), place('2', 'First'), place('3', 'Second')],
    points: buildAreaPoints(center, 2000, 'ring9').map((point, i) => ({
      ...point,
      result: results[i] ?? null,
    })),
  })
}
const first: Result = { checked: 2, rank: 1, places: [0, 1] }
const second: Result = { checked: 2, rank: 2, places: [1, 0] }
const absent: Result = { checked: 2, rank: null, places: [1, 2] }
const nothing: Result = { checked: 0, rank: null, places: [] }

await test('a business that is not listed is no hit and stays out of the average', () => {
  const body = measure([first, second, absent, nothing])
  const stats = mapsStats(mapsInfo(body), 'all')
  assert.deepEqual([stats.planned, stats.measured, stats.found, stats.average], [9, 4, 2, 1.5])
  assert.deepEqual([fraction(stats.top3), fraction(stats.top10)], ['2/4', '2/4'])
  assert.deepEqual(stats.points.slice(0, 5).map(mapsRankText), ['1', '2', '>2', '>0', '–'])
})

await test('another business is judged from the stored listings only', () => {
  // The list of the second point ends early, so nobody can be missing there.
  const body = measure([second, { checked: 20, rank: 1, places: [0] }, absent])
  const info = mapsInfo(body)
  assert.deepEqual(
    mapsRivals(info, body).map((row) => row.place.name),
    ['First', 'Second'],
  )
  const stats = mapsStats(info, 'all', { place: { cid: '2', placeId: null }, body })
  assert.equal(stats.points[1]?.whole, false)
  // The export tells the kept listings from the delivered ones.
  const [head, ...rows] = mapsCsvRows(body, stats, 'First')
  const at = (name: string) => rows.map((row) => row[head?.indexOf(name) ?? -1])
  assert.deepEqual([at('checked')[2], at('delivered')[2]], [1, 20])
  assert.deepEqual([fraction(stats.top3), stats.found], ['2/2', 2])
})

await test('two dates are compared at points measured on both and a failed point is no loss', () => {
  const day = 86_400_000
  const before = mapsInfo(measure([second, first, first, absent, nothing]))
  const now = mapsInfo(measure([first, second, null, absent, first], 1_766_500_000_000 + day))
  const pair = compareMaps(now, before, mapsStats(now, 'all'), mapsStats(before, 'all'))
  assert.ok(pair)
  assert.deepEqual(
    pair.rows.slice(0, 6).map((row) => [row.status, row.delta]),
    [
      ['improved', 1],
      ['declined', -1],
      ['gap', null],
      ['outside', null],
      ['improved', null],
      ['gap', null],
    ],
  )
  assert.deepEqual(pair.top3, { eligible: 4, currentHits: 3, previousHits: 2 })
  const moved = { ...before, zoom: 12 }
  assert.equal(compareMaps(now, moved, mapsStats(now, 'all'), mapsStats(moved, 'all')), null)
})

await test('a long Google Maps address fills in name and position', () => {
  const details = readMapsDetails(
    'https://www.google.com/maps/place/Example+Garden/@52.5,13.3,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x7!8m2!3d52.51!4d13.4',
  )
  assert.equal(details.name, 'Example Garden')
  assert.deepEqual(details.position, { lat: 52.51, lon: 13.4 })
})
