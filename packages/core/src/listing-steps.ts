import type { ListingFacts, ListingStep, Weekday } from '@crawlfoundry/contracts/agent/local-profiles'
import type { z } from 'zod'

// What to do next for a listing on Google Maps. Every step follows from the listing itself or
// from the comparison with the others. Nothing here guesses.

export type Measured = { facts: ListingFacts | null; votes: number | null }
export type ReviewCounts = { unanswered: number; critical: number } | null
const enoughPhotos = 10
const week = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
] as const satisfies z.infer<typeof Weekday>[]
export const openDays = (facts: ListingFacts | null | undefined) =>
  week.filter((day) => facts?.hours.some((entry) => entry.day === day))

// Count each minute once, including overnight intervals crossing Sunday.
function weeklyHours(hours: ListingFacts['hours']) {
  const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3))
  const span = 7 * 1440
  const openWeek = new Uint8Array(span)
  for (const { day, open, close } of hours) {
    const start = minutes(open)
    const end = open === '00:00' && close === '00:00' ? 1440 : minutes(close)
    if (start >= 1440 || end > 1440 || start === end) return null
    if (Number(open.slice(3)) >= 60 || Number(close.slice(3)) >= 60) return null
    const from = week.indexOf(day) * 1440 + start
    const to = from + (end < start ? 1440 : 0) + end - start
    openWeek.fill(1, from, to)
    if (to > span) openWeek.fill(1, 0, to - span)
  }
  return openWeek.reduce((total, minute) => total + minute, 0) / 60
}

export function profileDetails(facts: ListingFacts | null | undefined) {
  const hours = facts?.hours.length ? facts.hours : null
  return {
    hours,
    weeklyHours: hours && weeklyHours(hours),
    attributes: facts?.attributes.length ? facts.attributes : null,
  }
}

export function comparedAttributes(rows: readonly (ListingFacts | null | undefined)[]) {
  return [...new Set(rows.flatMap((facts) => facts?.attributes ?? []))]
}

const average = (values: (number | null | undefined)[]) => {
  const known = values.filter((value) => typeof value === 'number')
  return known.length ? Math.round(known.reduce((sum, value) => sum + value, 0) / known.length) : null
}
// Most of the others are open on a day this one is closed.
function closedSaturday(facts: ListingFacts, known: readonly ListingFacts[]) {
  const others = known.filter((other) => other.hours.length > 0)
  const having = others.filter((other) => openDays(other).includes('saturday')).length
  if (!facts.hours.length || openDays(facts).includes('saturday')) return null
  return having > 0 && having * 2 >= others.length ? { having, compared: others.length } : null
}
// What at least half of the others state and this one does not. A listing without a single
// attribute says nothing about them, so it is not compared.
function missingAttributes(facts: ListingFacts, known: readonly ListingFacts[]) {
  const others = known.filter((other) => other.attributes.length > 0)
  if (!facts.attributes.length) return null
  const missing = comparedAttributes(others)
    .filter((name) => !facts.attributes.includes(name))
    .map((name) => ({ name, times: others.filter((other) => other.attributes.includes(name)).length }))
    .filter(({ times }) => times * 2 >= others.length)
    .sort((a, b) => b.times - a.times)
  return missing[0]
    ? {
        ...{ own: missing.length, having: missing[0].times, compared: others.length },
        examples: missing.slice(0, 3).map(({ name }) => name),
      }
    : null
}
const same = (value: string) => value.trim().toLocaleLowerCase('de')

export function listingSteps(
  { facts, votes }: Measured,
  others: readonly Measured[],
  reviews: ReviewCounts,
): ListingStep[] {
  const known = others.flatMap((other) => other.facts ?? [])
  const steps: ListingStep[] = []
  const add = (
    step: ListingStep['step'],
    { own = null, has, ...rest }: Partial<ListingStep> & { has?: (facts: ListingFacts) => boolean } = {},
  ) =>
    steps.push({
      ...{ step, own, average: null, examples: [] },
      ...{ having: has ? known.filter(has).length : 0, compared: known.length },
      ...rest,
    })
  if (facts?.status === 'closed_forever' || facts?.status === 'temporarily_closed') add('marked_closed')
  if (reviews?.critical) add('critical_reviews', { own: reviews.critical })
  if (facts) {
    if (facts.claimed === false) add('not_claimed', { has: (other) => other.claimed === true })
    if (!facts.hours.length) add('no_hours', { has: (other) => other.hours.length > 0 })
    if (!facts.description) add('no_description', { has: (other) => !!other.description })
    if (!facts.website) add('no_website', { has: (other) => !!other.website })
    if (!facts.phone) add('no_phone', { has: (other) => !!other.phone })
    const saturday = closedSaturday(facts, known)
    if (saturday) add('saturday', saturday)
    const attributes = missingAttributes(facts, known)
    if (attributes) add('attributes', attributes)
    if (facts.categories.length < 2) {
      const mine = new Set(facts.categories.map(same))
      const used = new Map<string, { name: string; times: number }>()
      for (const name of known.flatMap((other) => other.categories)) {
        const found = used.get(same(name)) ?? { name, times: 0 }
        if (!mine.has(same(name))) used.set(same(name), { ...found, times: found.times + 1 })
      }
      add('categories', {
        own: facts.categories.length,
        has: (other) => other.categories.length > 1,
        examples: [...used.values()]
          .sort((a, b) => b.times - a.times)
          .slice(0, 3)
          .map(({ name }) => name),
      })
    }
    const usual = average(known.map((other) => other.photos))
    if (facts.photos !== null && facts.photos < Math.max(enoughPhotos, (usual ?? 0) / 2))
      add('photos', {
        ...{ own: facts.photos, average: usual },
        has: (other) => (other.photos ?? 0) > (facts.photos ?? 0),
      })
  }
  const open = reviews ? reviews.unanswered - reviews.critical : 0
  if (open > 0) add('open_reviews', { own: open })
  const usual = average(others.map((other) => other.votes))
  if (votes !== null && usual !== null && votes < usual / 2)
    add('more_reviews', { own: votes, average: usual })
  return steps
}
