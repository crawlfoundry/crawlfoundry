import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PlacePage, PlaceQuery, type PlaceService } from '@crawlfoundry/contracts/market-places'
import { demoPlaces, placeList, placeOf, readPlaces } from '@crawlfoundry/core/market-places'
import type { Transport } from '@crawlfoundry/core/providers'
import { ProviderError } from '../../packages/core/src/fault.ts'

const account = {
  simulated: false,
  config: { dataforseo: { login: 'test@example.org', password: 'test' } },
}
const town = (code: number, name: string, type = 'City', country = 'DE') => ({
  location_code: code,
  location_name: name,
  location_code_parent: 20,
  country_iso_code: country,
  location_type: type,
})
const answer = (result: object[] | null, status = 20000, task = 20000) =>
  JSON.stringify({ status_code: status, cost: 0, tasks: [{ status_code: task, cost: 0, result }] })
const read = (send: Transport, service: PlaceService = 'results') =>
  readPlaces(account, 'DE', service, send)

await test('the two lists are read with GET only and without postal codes', async () => {
  const seen: string[] = []
  const send: Transport = (request) => {
    assert.equal(request.method, 'GET')
    assert.equal(request.body, undefined)
    seen.push(request.url)
    return Promise.resolve(
      answer([
        town(1, 'Munich,Bavaria,Germany'),
        town(2, '80331,Bavaria,Germany', 'Postal Code'),
        town(3, 'Germany', 'Country'),
        town(4, 'Vienna,Vienna,Austria', 'City', 'AT'),
        town(5, 'A'.repeat(65) + ',Bavaria,Germany'),
        { location_code: 'x' },
      ]),
    )
  }
  const results = await read(send)
  assert.ok('rows' in results)
  assert.deepEqual(
    results.rows.map((row) => [row.code, row.label]),
    [
      [1, 'München'],
      [5, null],
    ],
  )
  assert.equal(results.long, 1)
  await read(send, 'volume')
  assert.deepEqual(seen, [
    'https://api.dataforseo.com/v3/serp/google/locations/de',
    'https://api.dataforseo.com/v3/keywords_data/google_ads/locations/de',
  ])
})

await test('every failure of the source has a stored reason', async () => {
  const cases: [Transport, string][] = [
    [() => Promise.reject(new ProviderError('access')), 'account'],
    [() => Promise.reject(new ProviderError('unavailable')), 'unavailable'],
    [() => Promise.resolve('<html>'), 'unavailable'],
    [() => Promise.resolve(answer(null, 20000, 40100)), 'account'],
    [() => Promise.resolve(answer(null, 20000, 40202)), 'unavailable'],
    [() => Promise.resolve(answer(null)), 'incomplete'],
    [() => Promise.resolve(answer([])), 'incomplete'],
  ]
  for (const [send, reason] of cases) assert.deepEqual(await read(send), { reason })
  assert.deepEqual(await readPlaces({ simulated: false, config: {} }, 'DE', 'volume'), {
    reason: 'unavailable',
  })
})

await test('the simulated account never sends a request', async () => {
  const found = await readPlaces({ ...account, simulated: true }, 'DE', 'results')
  assert.ok('rows' in found && found.rows.length > 0)
  assert.notEqual(demoPlaces('DE')[0]?.code, demoPlaces('AT')[0]?.code)
})

await test('the state of a list names the earliest useful attempt', () => {
  const now = Date.now()
  const row = {
    service: 'results' as const,
    state: 'requested' as const,
    reason: null,
    edition: null,
    requested_at: now - 1000,
    attempted_at: null,
    loaded_at: null,
  }
  assert.equal(placeList(undefined, now).state, 'none')
  assert.equal(placeList(row, now).retryAt, row.requested_at + 900000)
  // Nobody answers after three attempts. The next request has an effect later.
  assert.equal(placeList({ ...row, requested_at: now - 360000 }, now).state, 'requested')
  const lost = placeList({ ...row, requested_at: now - 420000 }, now)
  assert.deepEqual([lost.state, lost.reason, lost.retryAt], ['failed', 'unavailable', now + 480000])
  assert.deepEqual(placeList({ ...row, requested_at: now - 900000 }, now), {
    state: 'failed',
    reason: 'unavailable',
    usable: false,
    edition: null,
    retryAt: null,
  })
  const failed = { ...row, state: 'failed' as const, reason: 'account' as const, attempted_at: now - 1 }
  assert.equal(placeList(failed, now).retryAt, now - 1 + 300000)
  // An older list stays usable while a new one loads.
  assert.equal(placeList({ ...row, loaded_at: now - 1e9, edition: '2026-11-01' }, now).usable, true)
})

await test('a town shows its region, and the query refuses unknown fields', () => {
  const at = (name: string) => placeOf({ code: 1, name, kind: 'City', label_de: null })
  assert.equal(at('Munich,Bavaria,Germany').region, 'Bavaria')
  assert.equal(at('Bavaria,Germany').region, null)
  assert.ok(PlaceQuery.safeParse({ market: 'DE', for: 'results' }).success)
  assert.equal(PlaceQuery.safeParse({ market: 'XX', for: 'results' }).success, false)
  assert.equal(PlaceQuery.safeParse({ market: 'DE', for: 'maps' }).success, false)
  // The database refuses this character, so the query must not reach it.
  assert.equal(PlaceQuery.safeParse({ market: 'DE', for: 'results', q: 'a\u0000b' }).success, false)
  assert.equal(PlacePage.shape.places.safeParse(Array(21).fill(at('A,B,C'))).success, false)
})
