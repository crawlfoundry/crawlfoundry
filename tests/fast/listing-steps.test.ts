import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ListingFacts } from '../../packages/contracts/src/agent/local-profiles.ts'
import {
  comparedAttributes,
  listingSteps,
  openDays,
  profileDetails,
} from '../../packages/core/src/listing-steps.ts'

// What to do next for a listing on Google Maps.
const full: ListingFacts = {
  ...{ title: 'Hof', description: 'Pflanzen', address: null, phone: '+49 40 1' },
  ...{ website: 'https://hof.example/', claimed: true, status: 'open', priceLevel: null },
  ...{ category: 'Gärtnerei', categories: ['Gärtnerei', 'Blumenladen'], photos: 40 },
  ...{ attributes: [], topics: [] },
  hours: [
    { day: 'saturday', open: '09:00', close: '12:00' },
    { day: 'monday', open: '14:00', close: '18:00' },
    { day: 'monday', open: '09:00', close: '12:00' },
  ],
}
const listing = (change: Partial<ListingFacts> = {}, votes = 100) => ({
  ...{ votes, facts: { ...full, ...change } },
})
const names = (...of: Parameters<typeof listingSteps>) => listingSteps(...of).map(({ step }) => step)

await test('a complete listing needs nothing, with and without others', () => {
  assert.deepEqual(names(listing(), [], null), [])
  assert.deepEqual(names(listing(), [listing(), listing()], { unanswered: 0, critical: 0 }), [])
})
await test('the most urgent comes first', () => {
  const bare = listing({
    ...{ status: 'temporarily_closed', claimed: false, hours: [], description: null },
    ...{ website: null, phone: null, categories: [], photos: 0 },
  })
  assert.deepEqual(names(bare, [], { unanswered: 5, critical: 2 }), [
    ...['marked_closed', 'critical_reviews', 'not_claimed', 'no_hours', 'no_description'],
    ...['no_website', 'no_phone', 'categories', 'photos', 'open_reviews'],
  ])
})
await test('the others name what is usual', () => {
  const others = [
    listing({ categories: ['gärtnerei', 'Baumschule', 'Florist'], photos: 200 }, 900),
    listing({ categories: ['Baumschule'], photos: 100, description: null }, 300),
    // Without a listing there is nothing to compare with.
    { facts: null, votes: null },
  ]
  const [categories, photos, reviews] = listingSteps(
    listing({ categories: ['Gärtnerei'], photos: 70 }),
    others,
    null,
  )
  assert.partialDeepStrictEqual(categories, {
    ...{ step: 'categories', own: 1, having: 1, compared: 2, examples: ['Baumschule', 'Florist'] },
  })
  assert.partialDeepStrictEqual(photos, { step: 'photos', own: 70, average: 150, having: 2 })
  assert.partialDeepStrictEqual(reviews, { step: 'more_reviews', own: 100, average: 600 })
  // Half of what is usual is enough.
  assert.deepEqual(names(listing({ photos: 75 }, 300), others, null), [])
})
await test('a closed Saturday and missing details count once half of the others have them', () => {
  const weekdays = [{ day: 'monday' as const, open: '09:00', close: '18:00' }]
  const others = [
    listing({ attributes: ['parking', 'has_delivery'] }),
    listing({ attributes: ['parking'], hours: weekdays }),
    // Neither hours nor details: nothing to compare with.
    listing({ hours: [] }),
  ]
  const [saturday, details] = listingSteps(
    listing({ hours: weekdays, attributes: ['welcomes_dogs'] }),
    others,
    null,
  )
  assert.partialDeepStrictEqual(saturday, { step: 'saturday', having: 1, compared: 2 })
  assert.partialDeepStrictEqual(details, {
    ...{ step: 'attributes', own: 2, having: 2, compared: 2, examples: ['parking', 'has_delivery'] },
  })
  assert.deepEqual(names(listing(), others, null), [])
  assert.deepEqual(names(listing({ hours: weekdays }), [listing({ hours: weekdays })], null), [])
})
await test('a day counts once, in the order of the week', () => {
  assert.deepEqual(openDays(full), ['monday', 'saturday'])
  assert.deepEqual(openDays(null), [])
})
await test('midnight to midnight covers a whole day, overlapping hours count once', () => {
  const monday = { day: 'monday', open: '00:00', close: '00:00' } as const
  const hours = [monday, { ...monday, day: 'saturday' as const }, ...full.hours]
  assert.equal(profileDetails({ ...full, hours }).weeklyHours, 48)
  const ambiguous = { ...monday, open: '09:00', close: '09:00' }
  assert.equal(profileDetails({ ...full, hours: [ambiguous] }).weeklyHours, null)
})

await test('only stated attributes and distinct open minutes enter the comparison', () => {
  assert.deepEqual(profileDetails(null), { hours: null, weeklyHours: null, attributes: null })
  assert.equal(profileDetails({ ...full, hours: [] }).weeklyHours, null)
  assert.equal(profileDetails(full).weeklyHours, 10)
  const late: ListingFacts = {
    ...full,
    attributes: ['parking'],
    hours: [
      { day: 'sunday', open: '22:30', close: '02:00' },
      { day: 'monday', open: '01:00', close: '03:00' },
    ],
  }
  assert.deepEqual(openDays({ ...late, hours: late.hours.slice(0, 1) }), ['monday', 'sunday'])
  assert.equal(profileDetails(late).weeklyHours, 4.5)
  assert.deepEqual(comparedAttributes([late, null, full, late]), ['parking'])
})
