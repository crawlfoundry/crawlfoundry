import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Cents, OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  CreateScheduleInput,
  AuditScopeConfig,
  scheduledCrawl,
  NotificationRuleInput,
  ScheduleRhythm,
  ScheduleScope,
  type UnifiedScheduleRow,
} from '@crawlfoundry/contracts/automation'
import { SchedulePreviewInput } from '@crawlfoundry/contracts/schedules'
import {
  buildCalendarData,
  computeNextRunAt,
  monthWindowMs,
  occurrencesInRange,
  upcomingRuns,
  zonedParts,
} from '@crawlfoundry/core/automation-schedule'

await test('scheduled audits keep the website crawler contract without broadening a bad plan', () => {
  const job = (fields: object) =>
    scheduledCrawl(AuditScopeConfig.parse({ kind: 'audit', maxPages: 3, ...fields }))
  assert.deepEqual(job({ include: ['/shop'], exclude: ['/shop/old'] }), {
    mode: 'http',
    pageLimit: 3,
    assets: true,
    sitemap: true,
    scope: { include: ['/shop'], exclude: ['/shop/old'] },
  })
  assert.deepEqual(job({ mode: 'sitemap', assets: false, render: false, include: ['/shop'] }), {
    mode: 'http',
    pageLimit: 3,
    crawl: 'sitemap',
    rendering: 'off',
    scope: { include: ['/shop'] },
  })
  assert.deepEqual(job({ mode: 'list', urls: ['/a/', '/b'] }), {
    mode: 'http',
    pageLimit: 3,
    assets: true,
    crawl: 'list',
    urls: ['/a/', '/b'],
  })
  for (const bad of [
    { mode: 'sample' },
    { mode: 'render' },
    { render: true },
    { sitemap: false },
    { mode: 'list' },
    { mode: 'list', urls: ['/a', '/a'] },
    { mode: 'list', urls: ['https://elsewhere.example/a'] },
    { mode: 'list', urls: ['/a', '/b'], maxPages: 1 },
    { mode: 'list', urls: ['/a'], include: ['/a'] },
    { mode: 'sitemap', urls: ['/a'] },
    { urls: ['/a'] },
    { include: [] },
    { exclude: ['/private'] },
    { include: ['/shop'], maxPages: 1 },
  ])
    assert.equal(job(bad), null, JSON.stringify(bad))
})

const ws1 = '11111111-1111-4111-8111-111111111111' as WorkspaceId
const ws2 = '22222222-2222-4222-8222-222222222222' as WorkspaceId

await test('strict Zod contracts validate per-tool scopes and caps', () => {
  const validAudit = CreateScheduleInput.safeParse({
    toolKind: 'audit',
    name: 'Wöchentlicher Crawl',
    scope: { kind: 'audit', mode: 'standard', maxPages: 100 },
    rhythm: {
      frequency: 'weekly',
      weekdays: [1, 4],
      timeOfDay: '07:00',
      timezone: 'Europe/Berlin',
      startDate: '2026-03-01',
    },
  })
  assert.equal(validAudit.success, true)

  // Mismatched scope kind vs toolKind must fail
  const mismatch = CreateScheduleInput.safeParse({
    toolKind: 'audit',
    name: 'Mismatch',
    scope: { kind: 'tracking', depth: 10, filter: 'all' },
    rhythm: {
      frequency: 'daily',
      timeOfDay: '07:00',
      timezone: 'Europe/Berlin',
      startDate: '2026-03-01',
    },
  })
  assert.equal(mismatch.success, false)

  // Monthly ceiling < per-run ceiling must fail
  const badCaps = CreateScheduleInput.safeParse({
    toolKind: 'tracking',
    name: 'Bad caps',
    scope: { kind: 'tracking', depth: 10, filter: 'all' },
    rhythm: {
      frequency: 'daily',
      timeOfDay: '08:00',
      timezone: 'Europe/Berlin',
      startDate: '2026-03-01',
    },
    capPerRunCents: 1000,
    capPerMonthCents: 500,
  })
  assert.equal(badCaps.success, false)

  // Invalid timezone rejected
  const badTz = ScheduleRhythm.safeParse({
    frequency: 'daily',
    timeOfDay: '08:00',
    timezone: 'Invalid/Zone_XYZ',
    startDate: '2026-03-01',
  })
  assert.equal(badTz.success, false)

  // Unknown extra properties rejected (strictObject)
  const extraProp = ScheduleScope.safeParse({
    kind: 'audit',
    mode: 'standard',
    maxPages: 50,
    evil: true,
  })
  assert.equal(extraProp.success, false)

  assert.equal(
    NotificationRuleInput.safeParse({
      event: 'finished',
      enabled: true,
      channels: ['in_app', 'email'],
      recipients: ['user-1'],
      bundling: 'daily_08',
    }).success,
    true,
  )

  assert.equal(
    SchedulePreviewInput.safeParse({
      tool: 'tracking',
      scope: { kind: 'tracking', depth: 100, filter: 'starred' },
      rhythm: {
        frequency: 'daily',
        timeOfDay: '07:00',
        timezone: 'Europe/Berlin',
        startDate: '2026-03-01',
      },
    }).success,
    true,
  )
})

await test('next run computation handles DST spring-forward, fall-back, and month ends cleanly', () => {
  // 1) Month-end clamping: 31st across Jan -> Feb (non-leap 2026: 28) -> Mar (31) -> Apr (30)
  const monthEndRhythm = ScheduleRhythm.parse({
    frequency: 'monthly',
    monthDay: 31,
    timeOfDay: '09:00',
    timezone: 'Europe/Berlin',
    startDate: '2026-01-31',
  })
  const jan31 = Date.UTC(2026, 0, 31, 0, 0)
  const slots = upcomingRuns(monthEndRhythm, jan31, 5)
  assert.equal(slots.length, 5)

  const datesBerlin = slots.map((ms) => {
    const p = zonedParts(ms, 'Europe/Berlin')
    return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')} ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`
  })
  assert.deepEqual(datesBerlin, [
    '2026-01-31 09:00',
    '2026-02-28 09:00',
    '2026-03-31 09:00',
    '2026-04-30 09:00',
    '2026-05-31 09:00',
  ])

  // Leap-year February 29 clamping (2028)
  const leapSlots = upcomingRuns(
    ScheduleRhythm.parse({
      frequency: 'monthly',
      monthDay: 31,
      timeOfDay: '12:00',
      timezone: 'Europe/Berlin',
      startDate: '2028-02-01',
    }),
    Date.UTC(2028, 1, 1, 0, 0),
    2,
  )
  const feb29 = zonedParts(leapSlots[0]!, 'Europe/Berlin')
  assert.equal(`${feb29.year}-${feb29.month}-${feb29.day}`, '2028-2-29')

  // 2) DST transition Europe/Berlin: clocks spring forward 2026-03-29 (01:00Z -> 03:00 CEST)
  const berlinDaily = ScheduleRhythm.parse({
    frequency: 'daily',
    timeOfDay: '07:00',
    timezone: 'Europe/Berlin',
    startDate: '2026-03-28',
  })
  const beforeDst = computeNextRunAt(berlinDaily, Date.UTC(2026, 2, 28, 0, 0), true)!
  const onDstDay = computeNextRunAt(berlinDaily, beforeDst + 1, false)!
  // On Mar 28 (CET, UTC+1), 07:00 Berlin == 06:00Z; on Mar 29 (CEST, UTC+2), 07:00 Berlin == 05:00Z (23h gap!)
  assert.equal(new Date(beforeDst).toISOString(), '2026-03-28T06:00:00.000Z')
  assert.equal(new Date(onDstDay).toISOString(), '2026-03-29T05:00:00.000Z')
  assert.equal(onDstDay - beforeDst, 23 * 3600_000)

  // 3) America/New_York weekly Mo/Fr obeys US timezone offset
  const nyRhythm = ScheduleRhythm.parse({
    frequency: 'weekly',
    weekdays: [1, 5],
    timeOfDay: '08:30',
    timezone: 'America/New_York',
    startDate: '2026-01-01',
  })
  const nySlot = computeNextRunAt(nyRhythm, Date.UTC(2026, 0, 1, 0, 0), true)!
  const pNy = zonedParts(nySlot, 'America/New_York')
  assert.equal(`${pNy.year}-${pNy.month}-${pNy.day} ${pNy.hour}:${pNy.minute}`, '2026-1-2 8:30')
})

await test('calendar months include the last millisecond and assign midnight only to the next month', () => {
  for (const [timezone, startMs, endMs, days] of [
    ['Europe/Berlin', Date.UTC(2026, 1, 28, 23), Date.UTC(2026, 2, 31, 22), 31],
    ['America/New_York', Date.UTC(2026, 10, 1, 4), Date.UTC(2026, 11, 1, 5), 30],
    ['UTC', Date.UTC(2026, 11, 1), Date.UTC(2027, 0, 1), 31],
  ] as const) {
    const month = monthWindowMs(endMs - 1, timezone)
    assert.equal(month.startMs, startMs)
    assert.equal(month.endMs, endMs)
    assert.equal(monthWindowMs(endMs, timezone).startMs, endMs)
    const rhythm = ScheduleRhythm.parse({
      frequency: 'daily',
      timeOfDay: '00:00',
      timezone,
      startDate: '2026-01-01',
    })
    const slots = occurrencesInRange(rhythm, startMs, endMs)
    assert.equal(slots[0], startMs)
    assert.equal(slots.length, days)
    assert.deepEqual(occurrencesInRange(rhythm, endMs, endMs), [])
    assert.deepEqual(occurrencesInRange(rhythm, endMs, endMs + 1), [endMs])
  }
})

await test('4-week calendar aggregation computes day totals, ISO weeks, website grouping, and filters', () => {
  const s1Id = randomUUID()
  const s2Id = randomUUID()
  const baseSched = (overrides: Partial<UnifiedScheduleRow>): UnifiedScheduleRow => ({
    id: s1Id,
    source: 'automation',
    isLegacy: false,
    workspaceId: ws1,
    domain: 'alpha.example',
    siteLabel: 'Alpha',
    toolKind: 'tracking',
    name: 'Mo–Fr Rankings',
    scopeSummary: 'All · Top 10',
    rhythmSummary: 'Mo–Fr · 07:00',
    timeOfDay: '07:00',
    timezone: 'Europe/Berlin',
    state: 'active',
    nextRunAt: Date.UTC(2026, 2, 2, 6, 0),
    lastRunAt: null,
    lastStatus: null,
    estimatedRunCents: 250 as Cents,
    capPerMonthCents: 5000 as Cents,
    monthSpentCents: 0 as Cents,
    runCount: 0,
    automationSchedule: {
      id: s1Id,
      workspaceId: ws1,
      organizationId: '33333333-3333-4333-8333-333333333333' as OrganizationId,
      domain: 'alpha.example',
      siteLabel: 'Alpha',
      toolKind: 'tracking',
      name: 'Mo–Fr Rankings',
      scope: { kind: 'tracking', depth: 10, filter: 'all' },
      rhythm: {
        frequency: 'weekly',
        weekdays: [1, 2, 3, 4, 5],
        timeOfDay: '07:00',
        timezone: 'Europe/Berlin',
        startDate: '2026-03-01',
      },
      state: 'active',
      endsAt: null,
      nextRunAt: Date.UTC(2026, 2, 2, 6, 0),
      lastRunAt: null,
      lastResult: null,
      capPerRunCents: 500 as Cents,
      capPerMonthCents: 5000 as Cents,
      monthSpentCents: 0 as Cents,
      quotaRef: null,
      estimatedRunCents: 250 as Cents,
      runCount: 0,
      recentRuns: [],
      rules: [],
      version: 1,
      createdBy: 'u1',
      createdByName: 'Tester',
      createdAt: Date.UTC(2026, 2, 1),
      updatedAt: Date.UTC(2026, 2, 1),
    },
    ...overrides,
  })

  const schedules: UnifiedScheduleRow[] = [
    baseSched({}),
    baseSched({
      id: s2Id,
      workspaceId: ws2,
      domain: 'beta.example',
      siteLabel: 'Beta',
      toolKind: 'audit',
      name: 'Site Audit Weekly',
      estimatedRunCents: 0 as Cents,
      automationSchedule: {
        ...baseSched({}).automationSchedule!,
        id: s2Id,
        workspaceId: ws2,
        domain: 'beta.example',
        siteLabel: 'Beta',
        toolKind: 'audit',
        name: 'Site Audit Weekly',
        scope: { kind: 'audit', mode: 'standard', maxPages: 100 },
        rhythm: {
          frequency: 'weekly',
          weekdays: [1],
          timeOfDay: '06:00',
          timezone: 'Europe/Berlin',
          startDate: '2026-03-01',
        },
        estimatedRunCents: 0 as Cents,
        quotaRef: { model: 'site_audit_monthly', siteLimit: 5, accountLimit: 30 },
      },
    }),
  ]

  const calAll = buildCalendarData({
    schedules,
    runs: [],
    startDate: '2026-03-02',
    nowMs: Date.UTC(2026, 2, 2, 0, 0),
  })

  assert.equal(calAll.days.length, 28)
  assert.equal(calAll.weeks.length, 4)
  // 5 tracking runs per week * 250 = 1250 cents per week, 4 weeks = 5000 cents
  for (const w of calAll.weeks) {
    assert.equal(w.totalCostCents, 1250)
    assert.equal(w.runCount, 6) // 5 tracking + 1 audit on Monday
  }
  assert.equal(calAll.summary.totalMonthCostCents, 5000)
  assert.equal(calAll.byWebsite.length, 2)
  // The current month includes both March 30 and 31, outside the four-week grid.
  assert.equal(calAll.byWebsite.find((site) => site.workspaceId === ws1)?.monthCostCents, 22 * 250)
  const monthEnd = buildCalendarData({
    schedules: [baseSched({ monthSpentCents: 600 as Cents })],
    runs: [],
    startDate: '2026-04-04',
    nowMs: Date.UTC(2026, 2, 30, 9),
  })
  assert.equal(monthEnd.byWebsite[0]?.monthCostCents, 600 + 250)

  // Filtered by site ws2 + tool 'audit'
  const calFiltered = buildCalendarData({
    schedules,
    runs: [],
    startDate: '2026-03-02',
    nowMs: Date.UTC(2026, 2, 2, 0, 0),
    siteFilter: ws2,
    toolFilter: 'audit',
  })
  assert.equal(calFiltered.byWebsite.length, 1)
  assert.equal(calFiltered.byWebsite[0]?.domain, 'beta.example')
  assert.equal(calFiltered.summary.totalMonthCostCents, 0)
  assert.equal(calFiltered.summary.totalRunsInWindow, 4)
})
