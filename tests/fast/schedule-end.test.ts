// Optional end date of shared schedules and the ranking schedule check of a priced order.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { ScheduleRhythm, UnifiedScheduleRow } from '@crawlfoundry/contracts/automation'
import { KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import { KeywordRow } from '@crawlfoundry/contracts/keywords'
import {
  computeNextRunAt,
  occurrencesInRange,
  scheduleEndsAt,
} from '@crawlfoundry/core/automation-schedule'
import { scheduleIssue } from '../../apps/web/src/ranking-schedule.ts'

await test('the end date is the last local day with a run and ends at the next local midnight', () => {
  const rhythm = ScheduleRhythm.parse({
    frequency: 'daily',
    timeOfDay: '23:30',
    timezone: 'Europe/Berlin',
    startDate: '2026-12-01',
    endDate: '2026-12-20',
  })
  // 21 Dec 00:00 in Berlin (UTC+1) is 20 Dec 23:00 UTC.
  assert.equal(scheduleEndsAt(rhythm), Date.UTC(2026, 11, 20, 23, 0))
  assert.equal(scheduleEndsAt({ ...rhythm, endDate: null }), null)
  assert.equal(scheduleEndsAt({ ...rhythm, endDate: undefined }), null)
  // The last run is on the end date itself. Nothing follows it.
  const last = computeNextRunAt(rhythm, Date.UTC(2026, 11, 19, 23, 0), false)
  assert.equal(last, Date.UTC(2026, 11, 20, 22, 30))
  assert.ok(last < scheduleEndsAt(rhythm)!)
  assert.equal(computeNextRunAt(rhythm, last, false), null)
  assert.equal(occurrencesInRange(rhythm, Date.UTC(2026, 11, 18), Date.UTC(2027, 0, 31)).length, 3)
  // Without an end date the series continues.
  assert.ok(computeNextRunAt({ ...rhythm, endDate: null }, last, false))
  // The contract keeps an end date before the start date out.
  assert.equal(ScheduleRhythm.safeParse({ ...rhythm, endDate: '2026-11-30' }).success, false)
})

await test('a schedule past its end reads as ended in the shared list', () => {
  const row = {
    id: randomUUID(),
    source: 'automation',
    isLegacy: false,
    workspaceId: randomUUID(),
    domain: 'garten.example',
    siteLabel: null,
    toolKind: 'tracking',
    name: 'Rankings',
    scopeSummary: 'tracking',
    rhythmSummary: 'daily',
    timeOfDay: '07:00',
    timezone: 'UTC',
    state: 'ended',
    nextRunAt: null,
    lastRunAt: null,
    lastStatus: null,
    estimatedRunCents: 0,
    capPerMonthCents: 0,
    monthSpentCents: 0,
    runCount: 0,
    automationSchedule: null,
  }
  assert.equal(UnifiedScheduleRow.parse(row).state, 'ended')
  // Former rank campaigns no longer appear as a legacy source.
  assert.equal(UnifiedScheduleRow.safeParse({ ...row, source: 'legacy_rank_campaign' }).success, false)
})

await test('only fresh individual units of one tracked market can become a ranking schedule', () => {
  const now = Date.UTC(2026, 11, 17)
  const market = { engine: 'google', market: 'DE', language: 'de', device: 'mobile', location: null }
  const rows = ['Rosen', 'Narzissen'].map((phrase) =>
    KeywordRow.parse({
      ...market,
      id: randomUUID(),
      phrase,
      topic: null,
      version: 3,
      tracked: true,
      source: 'manual',
      lists: [],
      createdAt: now,
      updatedAt: now,
      position: null,
      previous: null,
      metrics: null,
    }),
  )
  const quote = KeywordQuote.parse({
    id: randomUUID(),
    workspaceId: randomUUID(),
    organizationId: randomUUID(),
    depth: 100,
    simulated: true,
    channel: 'cloud',
    maximumCents: 7,
    priceVersion: 4,
    externalUsd: null,
    kind: 'tracking',
    fresh: true,
    createdAt: now,
    expiresAt: now + 300000,
    items: rows.map(({ id, version }) => ({ id, version, unit: id, measuredAt: now })),
  })
  assert.equal(scheduleIssue(rows, quote), null)
  for (const patch of [{ tracked: false }, { version: 4 }])
    assert.equal(
      scheduleIssue(
        rows.map((row) => ({ ...row, ...patch })),
        quote,
      ),
      'rcSelection',
    )
  for (const patch of [
    { market: 'AT' },
    { language: 'en' },
    { device: 'desktop' },
    { location: 'Bonn' },
  ] as const)
    assert.equal(
      scheduleIssue(
        rows.map((row, i) => (i ? row : { ...row, ...patch })),
        quote,
      ),
      'rcMarket',
    )
  for (const patch of [{ fresh: false }, { kind: 'serp' as const }, { depth: null }])
    assert.equal(scheduleIssue(rows, { ...quote, ...patch }), 'rcSelection')
  for (const patch of [{ pending: true as const, unit: null }, { unit: rows[0]!.id }])
    assert.equal(
      scheduleIssue(rows, {
        ...quote,
        items: quote.items.map((row, i) => (i ? { ...row, ...patch } : row)),
      }),
      'rcPending',
    )
})
