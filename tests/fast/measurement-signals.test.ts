import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { MeasuredSource } from '@crawlfoundry/contracts/agent/measurement'
import { shiftDay } from '@crawlfoundry/contracts/monitoring'
import { clicksDropped, measurementStopped, visitsDropped } from '@crawlfoundry/core'

const through = '2026-03-31'
const now = Date.parse('2026-04-01T06:00:00Z')
const source = (change: Partial<MeasuredSource> = {}): MeasuredSource => ({
  ...{ id: '7f3f0d52-6a3b-4d5e-9d0b-0a5a4a1f3c11', provider: 'gsc', name: 'garden.example' },
  ...{ fetchedAt: now, through, spans: [30], issue: null, ...change },
})
const period = { from: '2026-03-02', to: through }
const dates = Array.from({ length: 30 }, (_, i) => shiftDay(period.from, i))
const search = (clicks: (day: number) => number, availableTo = '2026-03-28', change = {}) => ({
  source: source(change),
  reports: [
    {
      kind: 'search' as const,
      current: {
        ...{ period, availableTo, values: { clicks: 0, impressions: 0, position: null } },
        days: dates
          .filter((date) => date <= availableTo)
          .map((date, i) => ({ date, clicks: clicks(i), impressions: 100, position: 5 })),
      },
      previous: null,
    },
  ],
})
const visitors = (visits: (day: number) => number | null) => {
  const row = (count: number | null) => ({
    ...{ visitors: count, visits: count, views: count, bounce: null, duration: null },
  })
  return {
    source: source({ provider: 'tracking' }),
    reports: [
      {
        kind: 'traffic' as const,
        current: {
          period,
          values: row(null),
          days: dates.map((date, i) => ({ date, ...row(visits(i)) })),
        },
        previous: null,
      },
    ],
  }
}

await test('a loss needs complete weeks and enough clicks before', () => {
  // Three open days at the end never count as a loss.
  assert.partialDeepStrictEqual(
    clicksDropped(
      search(() => 20),
      { percent: 20 },
    ),
    {
      ...{ state: 'quiet', before: 140, now: 140, from: '2026-03-22', to: '2026-03-28' },
    },
  )
  const halved = search((day) => (day >= 20 ? 10 : 20))
  assert.partialDeepStrictEqual(clicksDropped(halved, { percent: 50 }), { state: 'raised', percent: 50 })
  assert.equal(clicksDropped(halved, { percent: 51 }).state, 'quiet')
  assert.deepEqual(clicksDropped(halved, { percent: 50, minimum: 200 }), {
    ...{ state: 'unknown', reason: 'too_small' },
  })
  // Four weeks are not stored yet.
  assert.deepEqual(clicksDropped(halved, { percent: 50, days: 28 }), {
    ...{ state: 'unknown', reason: 'not_delivered' },
  })
  assert.deepEqual(clicksDropped(null, { percent: 50 }), { state: 'unknown', reason: 'not_connected' })
  assert.partialDeepStrictEqual(
    visitsDropped(
      visitors((day) => (day >= 23 ? 5 : 20)),
      { percent: 70 },
    ),
    {
      ...{ state: 'raised', before: 140, now: 35 },
    },
  )
})

await test('an outage is a refused read, a late source or sudden silence', () => {
  const quiet = { state: 'quiet' }
  assert.deepEqual(measurementStopped({ googleSearch: search(() => 1) }, now), quiet)
  assert.deepEqual(measurementStopped({ monitoring: visitors(() => 20) }, now), quiet)
  const refused = search(() => 1, '2026-03-28', { issue: 'access' })
  // One failed read is no outage yet.
  assert.deepEqual(measurementStopped({ googleSearch: refused }, now), quiet)
  assert.deepEqual(measurementStopped({ googleSearch: refused }, now + 2 * 86400000), {
    ...{ state: 'raised', cause: 'read', since: '2026-04-01' },
  })
  assert.deepEqual(measurementStopped({ googleSearch: search(() => 1, '2026-03-20') }, now), {
    ...{ state: 'raised', cause: 'late', since: '2026-03-21' },
  })
  assert.deepEqual(measurementStopped({ monitoring: visitors((day) => (day >= 28 ? null : 20)) }, now), {
    ...{ state: 'raised', cause: 'silent', since: '2026-03-30' },
  })
  // A small website often has days without a visit.
  assert.deepEqual(measurementStopped({ monitoring: visitors((day) => (day >= 28 ? null : 1)) }, now), {
    ...{ state: 'unknown', reason: 'too_small' },
  })
  assert.deepEqual(measurementStopped({ monitoring: null }, now), {
    ...{ state: 'unknown', reason: 'not_connected' },
  })
})
