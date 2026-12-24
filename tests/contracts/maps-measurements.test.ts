import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  AreaConfig,
  AreaGridConfig,
  AreaMeasurement,
  AreaQuote,
  AreaQuoteRequest,
  Browse,
  DocumentBody,
  LocalBusinessCommand,
  LocalBusinessId,
  MapsInfo,
  MapsMeasurement,
  SaveAreaSchedule,
  areaCheckUnits,
  areaGridSizes,
  buildAreaPoints,
  findBusiness,
  isBusinessSearch,
  mapsInfo,
  mapsZoom,
  projectPoint,
  readMapsReference,
  sameMapsScope,
} from '@crawlfoundry/contracts/documents'
import { areaFixture } from '../area-fixture.ts'
import { anonymous, mapsConfig, mapsFixture, namesake, ownPlace } from '../maps-fixture.ts'

// Independent geometry: visible kilometres per axis around one point.
const visibleKm = { mobile: [1.5, 2.5], desktop: [3.5, 2.5] } as const
const tileKm = (lat: number, zoom: number) => (40_075 * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom

await test('the section keeps the centre visible from every point of every grid and device', () => {
  for (const lat of [0, -33.9, 52.51, 80])
    for (const radiusM of [500, 2000, 10_000, 100_000])
      for (const grid of areaGridSizes)
        for (const device of ['mobile', 'desktop'] as const) {
          const center = { lat, lon: 13.4 }
          const zoom = mapsZoom({ center, radiusM, grid }, device)
          assert.ok(zoom > 3 && zoom < 21, 'no measured grid may reach a limit of the supplier')
          const points = buildAreaPoints(center, radiusM, grid)
          const fits = (level: number) =>
            points.every((point) => {
              const { east, north } = projectPoint(center, point)
              const tile = tileKm(point.lat, level)
              return (
                (visibleKm[device][0] / 2) * tile >= (1.25 * Math.abs(east)) / 1000 - 1e-6 &&
                (visibleKm[device][1] / 2) * tile >= (1.25 * Math.abs(north)) / 1000 - 1e-6
              )
            })
          assert.ok(fits(zoom), [lat, radiusM, grid, device, zoom].join(' '))
          // As close as possible: two levels closer would lose the centre.
          assert.ok(!fits(zoom + 2), [lat, radiusM, grid, device, zoom].join(' '))
        }
})

await test('zoom differs by shape and device', () => {
  const at = (radiusM: number, grid: (typeof areaGridSizes)[number]) =>
    (['mobile', 'desktop'] as const).map((device) =>
      mapsZoom({ center: { lat: 52.51, lon: 13.4 }, radiusM, grid }, device),
    )
  assert.deepEqual(at(500, '3x3'), [15, 16])
  assert.deepEqual(at(500, 'ring9'), [14, 15])
  assert.deepEqual(at(500, '15x15'), at(500, '3x3'))
  assert.deepEqual(at(2000, '7x7'), [13, 14])
  assert.deepEqual(at(100_000, '3x3'), [7, 8])
  assert.deepEqual(at(100_000, 'ring9'), [7, 7])
})

await test('a search has no grid and runs once, every Maps grid names a business', () => {
  const parsed = AreaGridConfig.parse(mapsConfig)
  assert.equal(areaCheckUnits(parsed), 9)
  const { surface, business, ...organic } = mapsConfig
  assert.equal(AreaGridConfig.parse({ ...organic, depth: 10 }).surface, undefined)
  for (const invalid of [
    { ...organic, surface },
    { ...organic, business },
    { ...organic, grid: 'point' },
    { ...mapsConfig, grid: 'point' },
    { ...mapsConfig, depth: 10 },
    { ...mapsConfig, depth: 100 },
    { ...mapsConfig, radiusM: 100_001 },
    { ...organic, radiusM: 100_001 },
    { ...mapsConfig, business: { ...mapsConfig.business, cid: null, placeId: null } },
    { ...mapsConfig, business: { ...mapsConfig.business, id: undefined } },
  ])
    assert.equal(AreaGridConfig.safeParse(invalid).success, false, JSON.stringify(invalid))

  const search = {
    surface: 'maps',
    grid: 'point',
    place: { code: 1003854, name: 'Berlin,Berlin,Germany' },
    market: 'DE',
    language: 'de',
    engine: 'google',
    keywords: ['Gärtnerei Beispiel'],
    devices: ['mobile'],
    depth: 20,
  } as const
  const found = AreaConfig.parse(search)
  assert.ok(isBusinessSearch(found))
  assert.equal(areaCheckUnits(found), 1)
  assert.equal(AreaGridConfig.safeParse(search).success, false)
  for (const change of [
    { center: { lat: 52.51, lon: 13.4 } },
    { radiusM: 2000 },
    { place: { name: 'Berlin' } },
    { keywords: ['a', 'b'] },
    { devices: ['desktop'] },
    { business: mapsConfig.business },
    { surface: undefined },
  ])
    assert.equal(AreaConfig.safeParse({ ...search, ...change }).success, false)

  const request = { config: found, cadence: 'monthly', maximumRuns: 1 }
  assert.ok(AreaQuoteRequest.safeParse(request).success)
  assert.equal(AreaQuoteRequest.safeParse({ ...request, maximumRuns: 2 }).success, false)
  const draft = { ...request, action: 'save', firstAt: null, capPerRunCents: null, capTotalCents: null }
  assert.ok(SaveAreaSchedule.safeParse(draft).success)
  assert.equal(SaveAreaSchedule.safeParse({ ...draft, maximumRuns: 2 }).success, false)
  assert.equal(AreaQuote.shape.pointsCount.safeParse(1).success, true)
  for (const count of [0, 2, 8, 226])
    assert.equal(AreaQuote.shape.pointsCount.safeParse(count).success, false)
})

await test('a measurement counts absence only with a delivered result', () => {
  const body = MapsMeasurement.parse(mapsFixture())
  assert.deepEqual(DocumentBody.parse(body), body)
  const info = MapsInfo.parse(mapsInfo(body))
  assert.deepEqual(
    info.points.map((p) => [p.checked, p.rank]),
    [
      [20, 1],
      [20, 2],
      [20, 3],
      [3, 3],
      [20, 12],
      [20, null],
      [2, null],
      [0, null],
      [null, null],
    ],
  )
  assert.equal(JSON.stringify(info).includes('Blumen Beet'), false)

  const change = (index: number, result: object | null) => ({
    ...body,
    points: body.points.map((p, i) => (i === index ? { ...p, result } : p)),
  })
  for (const invalid of [
    // The listed own business must stand at the stated rank.
    change(0, { checked: 20, rank: 2, places: [0, 1] }),
    change(0, { checked: 20, rank: null, places: [0, 1] }),
    // A rank inside the kept part must be visible there.
    change(0, { checked: 20, rank: 1, places: [1, 2] }),
    change(0, { checked: 2, rank: 3, places: [] }),
    change(0, { checked: 1, rank: null, places: [1, 2] }),
    change(0, { checked: 21, rank: null, places: [] }),
    change(0, { checked: 20, rank: null, places: [4] }),
    { ...body, points: body.points.slice(1) },
    { ...body, business: { ...body.business, cid: null, placeId: null } },
    { ...body, depth: 100 },
    { ...body, zoom: 2 },
  ])
    assert.equal(MapsMeasurement.safeParse(invalid).success, false)
  // A second listing of the same business never replaces the better one.
  assert.ok(MapsMeasurement.safeParse(change(0, { checked: 20, rank: 1, places: [0, 1, 0] })).success)
})

await test('the CID decides, then the Place ID, never the name', () => {
  assert.equal(findBusiness([namesake, anonymous], ownPlace), -1)
  assert.equal(findBusiness([anonymous], anonymous), -1)
  const moved = { cid: null, placeId: ownPlace.placeId }
  assert.equal(findBusiness([anonymous, moved], ownPlace), 1)
  assert.equal(findBusiness([moved, { cid: ownPlace.cid, placeId: null }], ownPlace), 1)
  const body = mapsFixture()
  assert.ok(
    sameMapsScope(body, { ...body, business: { ...body.business, name: 'Neuer Name', cid: null } }),
  )
  for (const other of [
    { business: { ...body.business, id: LocalBusinessId.parse(randomUUID()) } },
    { zoom: body.zoom + 1 },
    { grid: 'ring9' as const },
    { radiusM: 2000 },
    { market: { ...body.market, device: 'desktop' as const } },
  ])
    assert.equal(sameMapsScope(body, { ...body, ...other }), false)
})

await test('catalogue filters treat both kinds of local rankings apart', () => {
  const base = { page: 1, from: '2025-11-01', to: '2025-11-30', domain: 'garten.example' }
  for (const kind of ['areaMeasurement', 'mapsMeasurement'])
    assert.ok(Browse.safeParse({ ...base, kind, latestPerArea: true }).success)
  assert.equal(
    Browse.safeParse({ ...base, kind: 'mapsMeasurement', latestPerArea: true, areaTrend: true }).success,
    false,
  )
  assert.equal(AreaMeasurement.safeParse(mapsFixture()).success, false)
  assert.equal(MapsMeasurement.safeParse(areaFixture()).success, false)
})

await test('CID, Place ID and long addresses are read without a request', () => {
  const both = { cid: ownPlace.cid, placeId: ownPlace.placeId }
  // Feature ID and CID come from the supplier's own published example.
  const feature = '0x87b20589791fed49:0xaba52f97ba9e3b6a'
  const long =
    'https://www.google.com/maps/place/Albert+Einstein/@35.5,-97.6,17z/data=!3m1!4b1!4m6!3m5!1s'
  assert.deepEqual(readMapsReference(` ${ownPlace.cid} `), { cid: ownPlace.cid, placeId: null })
  assert.deepEqual(readMapsReference(ownPlace.placeId), { cid: null, placeId: ownPlace.placeId })
  assert.deepEqual(
    readMapsReference(`${long}${feature}!8m2!3d35.5!4d-97.6!19s${ownPlace.placeId}`),
    both,
  )
  assert.deepEqual(readMapsReference(`${long}${feature.replace(':', '%3A')}`), {
    cid: ownPlace.cid,
    placeId: null,
  })
  assert.deepEqual(readMapsReference(`https://maps.google.de/?cid=${ownPlace.cid}`), {
    cid: ownPlace.cid,
    placeId: null,
  })
  assert.deepEqual(readMapsReference(`https://www.google.com/maps/?q=place_id:${ownPlace.placeId}`), {
    cid: null,
    placeId: ownPlace.placeId,
  })
  // A name in an old encoding damages the address, not the identifier.
  assert.deepEqual(readMapsReference(`${long.replace('Albert', 'G%E4rtner')}${feature}`), {
    cid: ownPlace.cid,
    placeId: null,
  })
  for (const unknown of [
    'Gärtnerei Beispiel',
    'Gaertnerei-Beispiel',
    '0',
    '18446744073709551616',
    'https://www.google.com/maps?cid=abc',
    'https://www.google.com/maps?cid=1e3',
    'https://maps.app.goo.gl/abc123',
    `https://google.com.evil.example/?cid=${ownPlace.cid}`,
    `http://www.google.com/maps?cid=${ownPlace.cid}`,
    `${long}${feature}!1s0x1:0x2`,
    'https://www.google.com/maps/%E0%A4%A',
  ])
    assert.equal(readMapsReference(unknown), null, unknown)
})

await test('a saved business needs an identity', () => {
  const { cid, placeId, name, address, position } = ownPlace
  const command = { action: 'save', cid, placeId, name, address, position }
  assert.ok(LocalBusinessCommand.safeParse(command).success)
  assert.ok(LocalBusinessCommand.safeParse({ ...command, cid: null }).success)
  for (const invalid of [
    { ...command, cid: null, placeId: null },
    { ...command, cid: '0123' },
    { ...command, name: '' },
  ])
    assert.equal(LocalBusinessCommand.safeParse(invalid).success, false)
})
