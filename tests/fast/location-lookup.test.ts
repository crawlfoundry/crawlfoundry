import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BusinessSearch, LocalBusiness } from '@crawlfoundry/contracts/documents'
import { areaLocations, resolveMapsLink } from '../../packages/core/src/location-lookup.ts'

await test('location hits keep the exact point and never supply a default city', async () => {
  const center = { lat: 51.25, lon: 6.98 }
  const shop = LocalBusiness.parse({
    id: 'ff34bf74-818f-4efb-81b0-6cc621564b42',
    version: 1,
    cid: '123',
    placeId: null,
    name: 'Blumen',
    address: 'Markt 1, 40822 Mettmann',
    position: center,
    tracked: false,
    updatedAt: 1,
  })
  const page = { items: [shop, shop, { ...shop, position: null }], searches: [] }
  for (const q of ['Mettmann', '40822', 'Markt 1 40822 Mettmann']) {
    const { items: hits } = await areaLocations(q, page, 'DE')
    assert.equal(hits.filter((hit) => hit.source === 'profile').length, 1)
    assert.equal(hits[0]?.source, 'profile')
    assert.deepEqual(hits[0]?.center, center)
    assert.equal(hits[0]?.postalCode, '40822')
  }
  const berlin = await areaLocations('Berlin', page, 'DE')
  assert.equal(berlin.items[0]?.name, 'Berlin')
  assert.equal(berlin.items[0]?.source, 'geonames')
  const coordinates = await areaLocations('51.25, 6.98', page, 'DE')
  assert.deepEqual(coordinates.items[0]?.center, center)
  assert.equal(coordinates.items[0]?.source, 'coordinates')
  assert.deepEqual((await areaLocations('Qzxunbekannt', page, 'DE')).items, [])
  assert.deepEqual((await areaLocations('51.25, 180', page, 'DE')).items, [])
  const distinct = await areaLocations(
    'Mettmann',
    {
      items: [shop, { ...shop, position: { ...center, lon: 6.99 } }],
      searches: [],
    },
    'DE',
  )
  assert.equal(distinct.items.filter((hit) => hit.source === 'profile').length, 2)

  const search = BusinessSearch.parse({
    run: { scheduleId: shop.id, state: 'ready', at: 1, reason: null, chargedCents: 1 },
    phrase: 'Blumen',
    place: 'Mettmann, Nordrhein-Westfalen, Germany',
    placeCode: 1,
    market: 'DE',
    language: 'de',
    createdAt: 1,
    places: [
      {
        cid: '456',
        placeId: null,
        name: 'Blumen',
        address: shop.address,
        domain: null,
        category: null,
        rating: null,
        reviews: null,
        position: { ...center, lon: 6.99 },
      },
    ],
  })
  const mixed = await areaLocations('Mettmann', { ...page, searches: [search] }, 'DE')
  const offline = await areaLocations('Mettmann', page, 'DE', () => Promise.resolve(null))
  assert.equal(offline.reason, 'unavailable')
  assert.deepEqual(offline.items[0]?.center, center)
  assert.deepEqual(
    mixed.items.slice(0, 3).map((hit) => hit.source),
    ['profile', 'measurement', 'geonames'],
  )
  const direct = await areaLocations(
    'Metmann',
    { items: [{ ...shop, name: 'Metmann' }], searches: [] },
    'DE',
  )
  assert.deepEqual(
    direct.items.map((row) => row.source),
    ['profile'],
  )
})

await test('Google short links follow only approved redirects and never forward cookies', async () => {
  const target = 'https://www.google.de/search?ludocid=123'
  const consent = (next: string) => 'https://consent.google.com/m?continue=' + encodeURIComponent(next)
  for (const link of [
    'https://share.google/OAQpEV49V1kSonwy9',
    'https://maps.app.goo.gl/Yh6hAHaHvG6o1RkQ7',
    'https://goo.gl/maps/example',
    'https://g.page/example',
  ]) {
    const result = await resolveMapsLink(link, ({ url, headers, onRedirect }) => {
      assert.equal(url, link)
      assert.deepEqual(headers, { accept: 'text/html' })
      onRedirect?.(consent(target))
      return Promise.resolve('')
    })
    assert.deepEqual(result, { kind: 'identity', cid: '123', placeId: null, name: '', position: null })
  }
  for (const bad of [
    'https://google.com.evil.example/maps?cid=1',
    'https://google.xyz/maps?cid=1',
    'https://goo.gl/other',
    'http://google.de/maps?cid=1',
    'https://user@google.de/maps?cid=1',
    'https://google.de:8443/maps?cid=1',
    'https://127.0.0.1/',
  ]) {
    assert.equal(await resolveMapsLink(consent(bad), () => assert.fail(bad)), null)
  }
  let calls = 0
  const loop = await resolveMapsLink('https://g.page/one', ({ url, onRedirect }) => {
    assert.equal(url, calls === 0 ? 'https://g.page/one' : 'https://g.page/two')
    calls++
    onRedirect?.('/two')
    return Promise.resolve('')
  })
  assert.equal(loop, null)
  assert.equal(calls, 5)
})

await test('a Google search hint never becomes an identity without a listing ID', async () => {
  const search = 'https://www.google.co.uk/search?kgmid=%2Fg%2Fexample'
  assert.deepEqual(await resolveMapsLink(search + '&q=Blumen%2C+Mettmann'), {
    kind: 'search',
    name: 'Blumen',
    place: 'Mettmann',
    position: null,
  })
  const hint = await resolveMapsLink(search, () =>
    Promise.resolve('<title>Blumen, Mettmann - Google Maps</title>'),
  )
  assert.equal(hint?.kind, 'search')
  const localized = await resolveMapsLink(search, () =>
    Promise.resolve('<title lang="de">Blumen, Mettmann - Google Maps</title>'),
  )
  assert.deepEqual(localized, hint)
  const id = 'ChIJabcdefgh12345'
  assert.deepEqual(await resolveMapsLink('https://google.de/maps?query_place_id=' + id), {
    kind: 'identity',
    cid: null,
    placeId: id,
    name: '',
    position: null,
  })
  assert.equal(await resolveMapsLink('https://google.de/maps?cid=1&ludocid=2'), null)
})
