import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  AreaGridConfig,
  buildAreaPoints,
  mapsCsvRows,
  mapsInfo,
  mapsStats,
  mapsZoom,
} from '@crawlfoundry/contracts/documents'
import { listingSteps, openDays, profileDetails } from '../../packages/core/src/listing-steps.ts'
import { businessCall } from '../../packages/core/src/providers/dataforseo-business.ts'
import { mapsPlace, mapsPoint } from '../../packages/core/src/providers/dataforseo-maps.ts'
import { mapsConfig, mapsFixture } from '../maps-fixture.ts'

function checkGrid(lon: number, expected: number) {
  const config = AreaGridConfig.parse({
    ...mapsConfig,
    location: 'Taveuni',
    center: { lat: -16.8, lon },
    radiusM: 500,
    grid: 'ring9',
  })
  const zoom = mapsZoom(config, 'mobile')
  const points = buildAreaPoints(config.center, config.radiusM, config.grid)
  const target = {
    phrase: config.keywords[0],
    language: config.language,
    device: 'mobile',
    depth: config.depth,
    tag: 'a'.repeat(64),
  }
  const invalid = points.filter((p) => !mapsPoint.safeParse({ ...target, at: { ...p, zoom } }).success)
  assert.deepEqual(invalid, [], 'Alle neun Punkte müssen gültig sein, auch nach Rundung auf 180°')
  assert.equal(points[0]?.lon, expected, 'Die Mitte muss auf dem richtigen Längengrad bleiben')
}

await test('Rundung an der Datumsgrenze', () => checkGrid(179.9999997, -180))
await test('Längengrad vor der Datumsgrenze', () => checkGrid(179.9, 179.9))

function checkRating(votes: number, expected: number | null) {
  const body = mapsFixture()
  body.places[0] = mapsPlace({
    type: 'maps_search',
    rank_group: 1,
    title: body.business.name,
    cid: body.business.cid,
    rating: { value: 4.9, votes_count: votes },
  })
  assert.equal(body.places[0].rating, expected)
  const stats = mapsStats(mapsInfo(body), 'all')
  const [header, first] = mapsCsvRows(body, stats, body.business.name)
  assert.ok(header && first)
  const cell = (name: string) => first[header.indexOf(name)]
  assert.deepEqual(
    [cell('result_rank'), cell('result_reviews'), cell('result_rating')],
    [1, votes, expected],
    'Im Export bleiben Rang und Stimmenzahl erhalten, bei null Stimmen bleibt die Bewertung leer',
  )
}

await test('Auch ältere Messungen ohne Stimmen zeigen keine Sterne', () => {
  const body = mapsFixture()
  body.places[0] = { ...body.places[0]!, rating: 4.9, reviews: 0 }
  const stats = mapsStats(mapsInfo(body), 'all')
  const [header, first] = mapsCsvRows(body, stats, body.business.name)
  assert.ok(header && first)
  assert.equal(first[header.indexOf('result_rating')], null)
})

await test('Keine Sterne bei ausdrücklich null Stimmen', () => checkRating(0, null))
await test('Sterne mit Stimmen bleiben erhalten', () => checkRating(10, 4.9))

function profile(day: 'friday' | 'saturday', start: number, end: number) {
  const where = { location_code: 2276, language_code: 'de' }
  const span = { open: { hour: start, minute: 0 }, close: { hour: end, minute: 0 } }
  const item = {
    type: 'google_business_info',
    title: 'Cafe',
    cid: '1234',
    work_time: { work_hours: { timetable: { [day]: [span] } } },
  }
  const call = businessCall({ product: 'businessProfile', place: { cid: item.cid } })
  const result = call.read({ ...where, items_count: 1, items: [item] }, where, undefined)
  assert.ok(result?.kind === 'listing' && result.facts)
  return result
}

await test('Eine Schicht bis Mitternacht belegt keinen weiteren Tag', () => {
  const own = profile('friday', 22, 0)
  assert.deepEqual(openDays(own.facts), ['friday'])
  assert.equal(profileDetails(own.facts).weeklyHours, 2)
})

const saturday = (own: ReturnType<typeof profile>, other: ReturnType<typeof profile>) =>
  listingSteps(own, [other], null).some(({ step }) => step === 'saturday')

await test('Freitag bis 02 Uhr zählt auch als Samstag', () => {
  const own = profile('friday', 22, 2)
  assert.equal(profileDetails(own.facts).weeklyHours, 4)
  assert.deepEqual(
    [openDays(own.facts), saturday(own, profile('saturday', 9, 14))],
    [['friday', 'saturday'], false],
    'Wer samstags bis 02 Uhr öffnet, darf keinen Hinweis auf einen geschlossenen Samstag erhalten',
  )
})

await test('Nur der Vergleichsbetrieb öffnet samstags', () => {
  const own = profile('friday', 9, 14)
  assert.deepEqual(openDays(own.facts), ['friday'])
  assert.equal(saturday(own, profile('saturday', 9, 14)), true, 'Nur der Vergleich öffnet samstags')
})

await test('Die Nachtschicht des Vergleichsbetriebs zählt am Samstag', () => {
  assert.equal(
    saturday(profile('friday', 9, 14), profile('friday', 22, 2)),
    true,
    'Öffnet nur der Vergleichsbetrieb am Samstag, muss der Vergleich dies berücksichtigen',
  )
})

await test('Beide Betriebe schließen am Freitag', () => {
  assert.equal(
    saturday(profile('friday', 9, 14), profile('friday', 17, 22)),
    false,
    'Wenn beide freitags schließen, gibt es keinen Unterschied am Samstag',
  )
})
