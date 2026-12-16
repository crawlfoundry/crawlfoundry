import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AreaMeasurement, areaInfo, projectPoint } from '@crawlfoundry/contracts/documents'
import { areaStats, pairedArea, fraction } from '../../apps/web/src/area-data.ts'
import { areaFixture } from '../area-fixture.ts'

await test('area shares use only eligible locations and recalculate after domain and distance filters', () => {
  const info = areaInfo(AreaMeasurement.parse(areaFixture()))
  const all = areaStats(info, info.domain, 'all')
  assert.ok(all)
  assert.deepEqual([all.complete, all.planned, all.missing, all.partial], [8, 10, 2, 0])
  assert.deepEqual([fraction(all.top3), fraction(all.top10)], ['3/8', '6/8'])
  assert.equal(all.points.filter((p) => p.checked === 0).length, 2)
  const inner = areaStats(info, info.domain, 'inner')
  const outer = areaStats(info, info.domain, 'outer')
  assert.ok(inner && outer)
  assert.deepEqual(
    [inner.complete, inner.planned, fraction(inner.top3), fraction(inner.top10)],
    [5, 5, '3/5', '5/5'],
  )
  assert.deepEqual(
    [outer.complete, outer.planned, fraction(outer.top3), fraction(outer.top10)],
    [3, 5, '0/3', '1/3'],
  )
  const rival = areaStats(info, 'beet.example', 'all')
  assert.ok(rival)
  assert.equal(fraction(rival.top3), '7/8')
  assert.equal(areaStats(info, 'unmeasured.example', 'all'), null)
})

await test('short, missing and changed grids never invent a lost position or a time comparison', () => {
  const data = areaFixture()
  const older = areaInfo(areaFixture(data.observedAt - 86400000))
  const first = data.points[0]
  assert.ok(first?.urls)
  first.urls = first.urls.slice(0, 3)
  const next = data.points[1]
  assert.ok(next)
  next.urls = null
  const last = data.points[5]
  assert.ok(last)
  last.lat += 0.0001
  data.points.reverse()
  const current = areaInfo(AreaMeasurement.parse(data))
  const stats = areaStats(current, data.domain, 'all')
  assert.ok(stats)
  assert.deepEqual([stats.complete, stats.partial, stats.missing], [6, 1, 3])
  assert.deepEqual([fraction(stats.top3), fraction(stats.top10)], ['2/7', '4/6'])
  assert.deepEqual(pairedArea(current, older, data.domain, 'all'), {
    top3: { eligible: 6, currentHits: 2, previousHits: 2 },
    top10: { eligible: 5, currentHits: 3, previousHits: 3 },
  })
  for (const change of [
    { sourceVersion: '2' },
    { depth: 30 },
    { radiusM: 2000 },
    { center: { lat: 52.51, lon: 14 } },
    { phrase: 'Rosen' },
    { observedAt: current.observedAt },
    { market: { ...data.market, device: 'desktop' as const } },
  ])
    assert.equal(pairedArea(current, { ...older, ...change }, data.domain, 'all'), null)
  assert.equal(pairedArea(current, { ...older, rivals: [] }, 'beet.example', 'all'), null)
  const empty = areaStats(
    { ...current, points: current.points.filter((p) => !p.checked) },
    data.domain,
    'all',
  )
  assert.ok(empty)
  assert.deepEqual([fraction(empty.top3), fraction(empty.top10)], ['–', '–'])
})

await test('area imports validate geodesic boundaries, explicit point failures and ordered URL evidence', () => {
  const area = areaFixture()
  const point = { ...area.center, urls: ['https://shop.garten.example/'] }
  for (const change of [
    { kind: 'localPack' },
    { source: ' ' },
    { sourceVersion: '' },
    { center: { lat: 91, lon: 9 } },
    { center: { lat: 52, lon: 180 } },
    { radiusM: 0 },
    { radiusM: 100001 },
    { points: [] },
    { points: [point, point] },
    { points: [{ ...point, lat: 51.5 }] },
    { points: [{ ...point, urls: [] }] },
    { points: [{ ...point, rank: 1 }] },
    { points: [{ ...point, urls: ['https://user@other.example/'] }] },
    { points: [{ ...point, urls: ['https://other.example/?private=true'] }] },
    { points: [{ ...point, urls: ['https://other.example/', 'https://other.example'] }] },
    { rivals: ['shop.garten.example'] },
    { rivals: ['other.example', 'OTHER.example'] },
    { depth: 9 },
    { points: Array.from({ length: 226 }, (_, i) => ({ ...point, lat: 52.51 + i / 100000 })) },
    { points: [{ ...point, urls: null, localPack: true }] },
  ])
    assert.ok(!AreaMeasurement.safeParse({ ...area, ...change }).success)
  const center = { lat: 0, lon: 179.999 }
  const opposite = { lat: 0, lon: -179.999, urls: null }
  const projection = projectPoint(center, opposite)
  assert.ok(projection.east > 222 && projection.east < 223 && projection.north === 0)
  assert.ok(AreaMeasurement.safeParse({ ...area, center, radiusM: 223, points: [opposite] }).success)
  assert.ok(!AreaMeasurement.safeParse({ ...area, center, radiusM: 222, points: [opposite] }).success)
})
