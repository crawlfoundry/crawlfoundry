import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { trendChange } from '@crawlfoundry/contracts/research'
import { discoveryOrder, read } from '../../packages/core/src/providers/dataforseo-discovery.ts'
import { products } from '../../packages/core/src/providers/dataforseo-products.ts'
import {
  localVolumeBody,
  readLocalVolume,
} from '../../packages/core/src/providers/local-volume-protocol.ts'
import { seasonOf } from '../../packages/core/src/search-season.ts'
import { searchCourses } from '../evaluation-supplier.ts'

const phrase = 'gartenhaus'
const february = (year: number, search_volume: number) => ({ year, month: 2, search_volume })

function localChange(firstYear: number, sentAt?: number) {
  const request = {
    id: randomUUID(),
    ...(sentAt !== undefined && { sentAt }),
    locationCode: 1004234,
    language: 'de',
    phrases: [{ key: phrase, phrase }],
  }
  const data = {
    ...localVolumeBody(request)[0],
    api: 'keywords_data',
    function: 'search_volume',
    se: 'google_ads',
  }
  const monthly_searches = [february(firstYear, 10), february(firstYear + 1, 990)]
  const result = [{ keyword: phrase, search_volume: 50, monthly_searches }]
  const status = { status_code: 20000, cost: 0.09 }
  const tasks = [{ ...status, id: randomUUID(), data, result }]
  const answer = readLocalVolume(JSON.stringify({ ...status, tasks }), request)
  assert.ok(answer.state === 'answered')
  const row = answer.rows[0] ?? assert.fail('Die lokale Antwort fehlt')
  assert.equal(row.volume, 50, 'Das unabhängige lokale Suchvolumen muss erhalten bleiben')
  return trendChange(row.trend)
}

await test('Lokales Wachstum aus künftigen Monaten', () => {
  assert.equal(
    localChange(new Date().getUTCFullYear() + 1),
    null,
    'Zwei künftige Februare dürfen kein lokales Wachstum von 9.800 % ergeben',
  )
})

await test('Lokales Wachstum in vergangenen Monaten', () => {
  assert.equal(localChange(2023), 9800, 'Zwei vergangene Februare mit 10 und 990 ergeben +9.800 %')
})

await test('Beim erneuten Lesen zählt der ursprüngliche UTC-Monat', () => {
  assert.equal(localChange(2023, Date.UTC(2024, 1, 1) - 1), null)
  assert.equal(localChange(2023, Date.UTC(2024, 1, 1)), 9800)
})

function average(volumes: number[]) {
  const request = { product: 'searchHistory' as const, keywords: [phrase] }
  const order = discoveryOrder(request, { market: 'DE' }, 'de', 'tag-1')
  const sent = {
    method: 'POST' as const,
    url: 'https://api.dataforseo.com/v3/' + products.searchHistory.path,
    headers: {},
    body: JSON.stringify([order.sent]),
  }
  const answer = read(
    searchCourses(sent, () => volumes.map((v) => february(2025, v))),
    order,
  )
  assert.ok(answer.ok && answer.bought?.kind === 'courses')
  const row = answer.bought.rows[0] ?? assert.fail('Die angefragte Trendreihe fehlt')
  assert.equal(row.phrase, phrase)
  return seasonOf(row.months).average
}

await test('Widersprüchliche Monatswerte in beiden Reihenfolgen', () => {
  assert.deepEqual(
    [average([100, 9900]), average([9900, 100])],
    [null, null],
    'Bei widersprüchlichen Werten für den einzigen Monat muss der Durchschnitt unbekannt bleiben',
  )
})

await test('Eindeutiger Monatswert', () => {
  assert.equal(average([100, 100]), 100)
  assert.equal(average([0, 0]), 0)
  assert.equal(average([100, 9900, 100]), null)
  assert.equal(average([100]), 100, 'Ein eindeutiger Monatswert bestimmt den Durchschnitt')
})
