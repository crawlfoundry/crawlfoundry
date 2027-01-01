import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  mapsListings,
  mapsPlace,
  mapsPoint,
  mapsPrice,
  mapsRequest,
  matchesMaps,
  shorten,
} from '../../packages/core/src/providers/dataforseo-maps.ts'
import { mapsResponse } from '../../packages/core/src/providers/keyword-data-protocol.ts'

const tag = 'a'.repeat(64)
const base = { phrase: 'gärtnerei', language: 'de', device: 'mobile', depth: 20, tag } as const
const grid = mapsPoint.parse({ ...base, at: { lat: 52.51, lon: 13.4, zoom: 13 } })
const search = mapsPoint.parse({ ...base, at: { place: 1003854 } })
const listing = (rank: number, more: object = {}) => ({
  type: 'maps_search',
  rank_group: rank,
  title: 'Gärtnerei ' + rank,
  address: 'Musterweg ' + rank + ', 10115 Berlin',
  domain: 'www.example.org',
  category: 'Gärtnerei',
  cid: String(1000 + rank),
  place_id: 'ChIJ' + 'a'.repeat(22) + rank,
  latitude: 52.5,
  longitude: 13.4,
  rating: { value: 4.5, votes_count: 12 },
  ...more,
})
const data = {
  api: 'serp',
  function: 'task_get',
  se: 'google',
  se_type: 'maps',
  keyword: 'gärtnerei',
  language_code: 'de',
  device: 'mobile',
  depth: 20,
  priority: 1,
  search_places: false,
  location_coordinate: '52.51,13.4,13z',
  os: 'android',
  tag,
}
const answer = (items: object[] | null, more: object = {}) => ({
  id: '12241109-1535-0066-0000-000000000001',
  cost: 0.0006,
  status_code: 20000,
  status_message: 'Ok.',
  data,
  result_count: items ? 1 : 0,
  result: items && [
    {
      type: 'maps',
      keyword: 'gärtnerei',
      language_code: 'de',
      datetime: '2026-12-24 01:09:49 +00:00',
      items_count: items.length,
      items,
    },
  ],
  ...more,
})
const read = (row: object) => {
  const raw = JSON.stringify({
    status_code: 20000,
    tasks_count: 1,
    tasks_error: 0,
    cost: 0.0006,
    tasks: [row],
  })
  const task = mapsResponse(raw).tasks.get(tag)
  assert.ok(task)
  return task
}

await test('a grid sends its zoom, a search sends the code of the town', () => {
  assert.deepEqual(mapsRequest(grid), {
    keyword: 'gärtnerei',
    location_coordinate: '52.51,13.4,13z',
    language_code: 'de',
    device: 'mobile',
    depth: 20,
    search_places: false,
    tag,
    priority: 1,
  })
  const { location_code, search_places, ...rest } = mapsRequest(search)
  assert.deepEqual([location_code, search_places], [1003854, true])
  assert.equal('location_coordinate' in rest, false)
  // A command costs a multiple, so whatever may be read as one is refused.
  for (const phrase of [
    'site:example.org',
    'schuhe,site:example.org',
    'Kanzlei Schmid: Anwälte',
    'schuhe1site:example.org',
    '靴site:example.org',
    'schuhe\u200Bsite:example.org',
    'schuhe\u00ADsite:example.org',
    'schuhe\u3164site:example.org',
    'schuhe si\u200Bte:example.org',
    'x%20site:example.org',
    'x%25cache:example.org',
    'x%25define:example.org',
    'x%E2%80%AAsite:example.org',
  ])
    assert.equal(mapsPoint.safeParse({ ...grid, phrase }).success, false, phrase)
  assert.equal(mapsPoint.safeParse({ ...grid, phrase: 'Kanzlei Schmid Anwälte' }).success, true)
})

await test('an echo with other terms is no receipt', () => {
  const task = read(answer([]))
  assert.equal(matchesMaps(grid, task.data, 'task_get'), true)
  for (const change of [
    { location_coordinate: '52.51,13.4,14z' },
    { search_places: true },
    { se_type: 'organic' },
    { device: 'desktop' },
    { depth: 100 },
    { location_code: 2276 },
  ])
    assert.equal(matchesMaps(grid, { ...task.data, ...change }, 'task_get'), false)
  assert.equal(matchesMaps(grid, task.data, 'task_post'), false)
})

await test('listings keep their rank, paid ones do not count', () => {
  const ad = { ...listing(1), type: 'maps_paid_item' }
  const task = read(answer([ad, listing(1), listing(2)]))
  assert.deepEqual(
    mapsListings(task, grid)?.map((place) => place.cid),
    ['1001', '1002'],
  )
  assert.equal(mapsPrice(task), '0.0006')
  assert.equal(mapsListings(read(answer([listing(1), listing(3)])), grid), null)
  const short = answer([listing(1)])
  const [result] = short.result ?? []
  assert.equal(mapsListings(read({ ...short, result: [{ ...result, items_count: 2 }] }), grid), null)
})

await test('a missing field never costs a paid answer', () => {
  const { category, cid, latitude, longitude, ...bare } = listing(2)
  assert.ok(category && cid && latitude && longitude)
  const items = [{ type: 'maps_paid_item' }, listing(1), bare, { ...listing(3), rating: {} }]
  assert.deepEqual(
    mapsListings(read(answer(items)), grid)?.map((row) => [row.name, row.cid, row.position, row.rating]),
    [
      ['Gärtnerei 1', '1001', { lat: 52.5, lon: 13.4 }, 4.5],
      ['Gärtnerei 2', null, null, 4.5],
      ['Gärtnerei 3', '1003', { lat: 52.5, lon: 13.4 }, null],
    ],
  )
})

await test('a Maps task can return zero groups or an unknown total', () => {
  for (const result of [null, [], undefined])
    assert.deepEqual(mapsListings(read(answer(null, { result })), grid), [])
  for (const items of [[], [listing(1)]]) {
    const task = answer(items)
    const result = [{ ...task.result?.[0], total_count: null, items: items.length ? items : null }]
    assert.equal(mapsListings(read({ ...task, result }), grid)?.length, items.length)
  }
})

await test('an empty search is a result, a refused field is not', () => {
  const none = answer(null, { status_code: 40102, status_message: 'No Search Results.' })
  assert.deepEqual(mapsListings(read(none), grid), [])
  assert.deepEqual(mapsListings(read({ ...none, status_code: 40501 }), grid), [])
  const refused = read({ ...none, status_code: 40501, status_message: "Invalid Field: 'keyword'." })
  assert.equal(mapsListings(refused, grid), null)
  assert.equal(mapsPrice(refused), null)
  assert.equal(mapsPrice(read(none)), '0.0006')
  assert.equal(mapsPrice(read({ ...none, cost: 0 })), null)
})

await test('a field that does not fit becomes unknown and never drops the listing', () => {
  const place = mapsPlace({
    ...listing(1),
    title: '  Haus\u0000 am\n See ' + '👩‍🌾'.repeat(60),
    address: '',
    domain: 'keine domain',
    category: 'x'.repeat(500),
    cid: 'abc',
    place_id: null,
    latitude: 200,
    rating: { value: 9, votes_count: -1 },
  })
  assert.ok(place.name?.startsWith('Haus am See 👩‍🌾') && place.name.length <= 120)
  assert.ok(place.name?.endsWith('👩‍🌾'), 'visible characters stay whole')
  assert.deepEqual(place, {
    cid: null,
    placeId: null,
    name: place.name,
    address: null,
    domain: null,
    category: null,
    rating: null,
    reviews: null,
    position: null,
  })
  assert.equal(shorten(' \n ', 120), null)
})
