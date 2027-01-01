import assert from 'node:assert/strict'
import { stat } from 'node:fs/promises'
import { test } from 'node:test'
import { AreaLocations, AreaPreviewInput } from '@crawlfoundry/contracts/documents'
import { areaLocations } from '../../packages/core/src/location-lookup.ts'
import { placeList, places } from '../../packages/core/src/places.ts'

const empty = { items: [], searches: [] }
const lookup = async (q: string, market = 'DE') =>
  AreaLocations.parse(await areaLocations(q, empty, market))

await test('GeoNames contains postal areas, not large customer codes or city quarters', async () => {
  const file = new URL('../../packages/core/src/places.br', import.meta.url)
  assert.ok((await stat(file)).size <= 6000000)
  const postal = await lookup('40822')
  assert.deepEqual(postal.items, (await lookup('40822 Mettmann')).items)
  assert.partialDeepStrictEqual(postal.items[0], {
    source: 'geonames',
    suggestion: false,
    name: 'Mettmann',
    country: 'DE',
    postalCode: '40822',
    region: 'Nordrhein-Westfalen',
    district: 'Kreis Mettmann',
    center: { lat: 51.2504, lon: 6.9754 },
  })
  assert.deepEqual((await lookup('10858')).items, [])
  assert.deepEqual((await lookup('40822 Berlin')).items, [])
  const cologne = await lookup('Köln')
  assert.equal(cologne.items.filter((row) => row.name === 'Köln' && row.country === 'DE').length, 1)
  assert.equal(cologne.items[0]?.postalCode, null)
  assert.deepEqual((await lookup('50667')).items[0]?.center, { lat: 50.9387, lon: 6.9547 })
  const towns = (await lookup('Neustadt')).items.filter((row) => row.country === 'DE')
  assert.ok(new Set(towns.map((row) => row.district)).size > 1)
  const index = await places()
  assert.ok(index)
  const term = towns[0]!.name.toLowerCase()
  assert.ok(index.exact(term, 'DE'))
  assert.equal(index.exact(term), undefined)
  assert.equal(index.exact(postal.items[0]!.name.toLowerCase(), 'US'), undefined)
  assert.ok(!towns.some(({ center }) => center.lat === 53.55196 && center.lon === 9.98558))
})

await test('postal rows without accuracy retain local names and exclude customer codes', async () => {
  for (const [postalCode, name, country] of [
    ['14467', 'Potsdam', 'DE'],
    ['68305', 'Mannheim', 'DE'],
    ['74538', 'Rosengarten', 'DE'],
    ['5001', 'Aarau', 'CH'],
    ['18347', 'Dierhagen', 'DE'],
    ['06862', 'Roßlau', 'DE'],
  ] as const) {
    const { items } = await lookup(postalCode, country)
    assert.ok(
      items.some(
        (row) =>
          row.postalCode === postalCode &&
          row.name === name &&
          row.country === country &&
          !row.suggestion,
      ),
      postalCode,
    )
  }
  for (const code of ['12154', '10875']) assert.deepEqual((await lookup(code)).items, [])
  for (const code of ['3002', '3041', '3050', '3085']) {
    const { items } = await lookup(code, 'CH')
    assert.ok(
      !items.some(
        (row) => row.country === 'CH' && /PostFinance|UBS|Swisscom|Weihnachten/i.test(row.name),
      ),
    )
  }
})

await test('direct results honor spelling, region, website country and population', async () => {
  for (const q of ['Mettmann', 'mETtma', 'Mettmann NRW']) {
    const { items, reason } = await lookup(q)
    assert.equal(reason, null)
    assert.equal(items[0]?.name, 'Mettmann')
    assert.deepEqual(items[0]?.center, { lat: 51.2504, lon: 6.97536 })
    assert.ok(items.every((row) => !row.suggestion))
  }
  assert.deepEqual(await lookup('Koeln'), await lookup('KÖLN'))
  assert.equal((await lookup('Zug', 'CH')).items[0]?.region, 'Kanton Zug')
  assert.equal((await lookup('Bludenz', 'AT')).items[0]?.region, 'Vorarlberg')
  for (const [q, alias, country] of [
    ['München', 'Munich', 'DE'],
    ['Mailand', 'Milan', 'IT'],
  ] as const) {
    const city = (await lookup(q, country)).items[0]
    assert.equal(city?.country, country)
    assert.deepEqual((await lookup(alias, country)).items[0]?.center, city?.center)
  }
  const paris = (await lookup('Paris', 'FR')).items
  assert.equal(paris[0]?.country, 'FR')
  assert.ok(paris.some((row) => row.country === 'US' && row.region === 'TX'))
  assert.equal((await lookup('Paris', 'US')).items[0]?.region, 'TX')
})

await test('a typo is only a suggestion and no search confirms a center', async () => {
  const { items } = await lookup('Metmann')
  const town = items.find((row) => row.name === 'Mettmann')
  assert.ok(town)
  assert.ok(items.every((row) => row.suggestion))
  const preview = {
    config: {
      location: town.name,
      center: town.center,
      market: 'DE',
      language: 'de',
      engine: 'google',
      radiusM: 2000,
      grid: '5x5',
      keywords: ['Blumen'],
      devices: ['mobile'],
      depth: 10,
    },
    cadence: 'weekly',
    maximumRuns: 1,
  }
  assert.equal(AreaPreviewInput.safeParse(preview).success, false)
  assert.equal(AreaPreviewInput.safeParse({ ...preview, centerConfirmed: true }).success, true)
  const unknown = await lookup('Qzxunbekannt')
  assert.deepEqual(unknown.items, [])
  assert.equal(unknown.reason, 'nothing_found')
})

await test('missing or damaged place data leaves coordinates available', async () => {
  for (const file of [new URL('./missing.br', import.meta.url), new URL(import.meta.url)]) {
    const list = placeList(file)
    const result = await areaLocations('Mettmann', empty, 'DE', list)
    assert.equal(result.reason, 'unavailable')
    assert.deepEqual(result.items, [])
    const coordinates = await areaLocations('51.25, 6.98', empty, 'DE', list)
    assert.deepEqual(coordinates.items[0]?.center, { lat: 51.25, lon: 6.98 })
  }
})

await test('the map can credit GeoNames even when no location matches', async () => {
  const { attribution } = await lookup('Qzxunbekannt')
  assert.deepEqual(attribution, {
    de: 'Orte: GeoNames, CC BY 4.0',
    en: 'Places: GeoNames, CC BY 4.0',
    url: 'https://www.geonames.org/',
    license: 'https://creativecommons.org/licenses/by/4.0/',
  })
})

await test('the shared place index fits in 40 MB and warm lookups take under 100 ms', async () => {
  const index = await places()
  assert.ok(index)
  assert.equal(await places(), index)
  assert.ok(index.byteLength < 40000000)
  for (const q of ['Mettmann', '40822', 'Neustadt', 'Metmann']) {
    const durations = []
    for (let i = 0; i < 5; i++) {
      const start = performance.now()
      const result = await lookup(q)
      durations.push(performance.now() - start)
      assert.ok(result.items.length > 0)
    }
    assert.ok(durations.sort((a, b) => a - b)[2]! < 100, q)
  }
})
