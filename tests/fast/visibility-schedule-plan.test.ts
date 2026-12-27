import assert from 'node:assert/strict'
import { test } from 'node:test'
import { promptLimit, questionsWithin, visibilityRunCents } from '@crawlfoundry/contracts/visibility'
import { AutomationSchedule, ScheduleRhythm } from '@crawlfoundry/contracts/automation'
import { VisibilitySchedulePage, visibilityTotal } from '@crawlfoundry/contracts/visibility-schedule'
import { computeNextRunAt } from '@crawlfoundry/core/automation-schedule'
import { appProducts } from '../../packages/core/src/providers/dataforseo-products.ts'
import {
  inTwelveMonths,
  missingProviders,
  price,
  priceChanged,
  scheduledLines,
  startDraft,
  waitingQuestions,
} from '../../apps/web/src/visibility-schedule-plan.ts'

const lines = [
  { provider: 'openai', label: 'ChatGPT', model: 'a', estimatedMicros: 12_000, maximumMicros: 30_000 },
  { provider: 'gemini', label: 'Gemini', model: 'b', estimatedMicros: 36_000, maximumMicros: 141_000 },
]
const page = (count: number) =>
  VisibilitySchedulePage.parse({
    workspaceId: crypto.randomUUID(),
    canManage: true,
    canBuy: true,
    payer: 'wallet',
    availableCents: 500,
    offers: lines.map((line) => ({ ...line, webSearch: true })),
    questions: Array.from({ length: count }, (_, n) => ({
      prompt: crypto.randomUUID(),
      version: 1,
      text: `Frage ${n}`,
    })),
    schedule: null,
    plans: [],
    runs: [],
    missing: [],
    locked: [],
    reconfirm: false,
  })

await test('the suggested limit always covers the questions it was made for', () => {
  for (const count of [1, 2, 7, 40, promptLimit]) {
    const cost = visibilityRunCents(lines, count)
    assert.ok(questionsWithin(lines, cost.need) >= count)
    assert.ok(questionsWithin(lines, cost.advised) >= count)
    assert.ok(cost.estimated <= cost.need && cost.need <= cost.whole)
  }
  assert.equal(questionsWithin(lines as never, 14), 0)
})

await test('the window asks for one amount per run and per month and explains what is missing', () => {
  const data = page(3)
  const draft = startDraft(data)
  const offer = price(draft, data)
  assert.equal(offer.problem, null)
  assert.equal(offer.answers, 6)
  assert.equal(offer.runCents % 50, 0)
  assert.equal(offer.monthCents, offer.runCents * 5)
  assert.equal(price({ ...draft, frequency: 'daily' }, data).monthCents, offer.runCents * 31)
  const label = (part: object) => price({ ...draft, ...part }, data).problem?.label
  assert.equal(label({ providers: [] }), 'vsNeedProvider')
  assert.equal(label({ all: false, chosen: [] }), 'vsNeedQuestion')
  assert.equal(label({ runCap: 'viel' }), 'vsNeedAmount')
  assert.equal(label({ runCap: '0,01' }), 'vsNeedMore')
  assert.equal(label({ runCap: '5,00', monthCap: '1,00' }), 'vsNeedMonth')
  assert.equal(waitingQuestions(data), null)
  assert.equal(price({ ...draft, frequency: 'monthly', monthDay: 28 }, data).rhythm.monthDay, 28)
})

await test('the window starts with the assistants of the website and keeps what runs already', () => {
  const data = page(4)
  const [first, second] = data.questions.map((q) => q.prompt)
  assert.ok(first && second)
  // A new schedule asks every question, so no question of a single plan drops out unseen.
  const fresh = startDraft(data, ['gemini', 'perplexity'])
  assert.equal(fresh.all, true)
  assert.deepEqual(fresh.providers, ['gemini'])
  assert.equal(price(fresh, data).questions, 4)
  const single = { provider: 'openai', text: 'Frage', days: 7, remaining: 2, nextAt: 1 } as const
  assert.equal(startDraft({ ...data, plans: [{ ...single, prompt: first }] }).all, true)

  const existing = (scope: object) => ({
    ...data,
    schedule: AutomationSchedule.parse({
      id: crypto.randomUUID(),
      workspaceId: data.workspaceId,
      organizationId: crypto.randomUUID(),
      domain: 'garten.example',
      siteLabel: null,
      toolKind: 'visibility',
      name: 'KI-Sichtbarkeit',
      scope: { kind: 'visibility', providers: ['openai'], ...scope },
      rhythm: {
        frequency: 'weekly',
        weekdays: [1],
        timeOfDay: '06:00',
        timezone: 'Europe/Berlin',
        startDate: '2026-12-01',
      },
      state: 'active',
      endsAt: null,
      nextRunAt: null,
      lastRunAt: null,
      lastResult: null,
      capPerRunCents: 100,
      capPerMonthCents: 500,
      monthSpentCents: 0,
      quotaRef: null,
      estimatedRunCents: 0,
      runCount: 0,
      recentRuns: [],
      rules: [],
      version: 1,
      createdBy: crypto.randomUUID(),
      createdByName: null,
      createdAt: 1,
      updatedAt: 1,
    }),
  })
  const multi = existing({ prompts: 'tracked' })
  multi.schedule.rhythm.weekdays = [1, 4, 7]
  const edited = { ...startDraft(multi), time: '10:00' }
  assert.deepEqual(price(edited, multi).rhythm.weekdays, [1, 4, 7])
  assert.equal(price(edited, multi).runs, 14)
  const monthly = existing({ prompts: 'tracked' })
  monthly.schedule.rhythm = {
    ...monthly.schedule.rhythm,
    frequency: 'monthly',
    monthDay: 31,
    weekdays: undefined,
  }
  assert.equal(price(startDraft(monthly), monthly).rhythm.monthDay, 31)
  assert.deepEqual(price({ ...edited, weekdays: [5] }, multi).rhythm.weekdays, [5])
  const approved = existing({
    prompts: 'tracked',
    agreed: {
      payer: 'wallet',
      priceVersion: 1,
      markup: 1,
      agreedAt: 1,
      totalCents: 500,
      lines: [
        {
          provider: 'openai',
          model: 'a',
          estimatedMicros: 300000,
          maximumMicros: 500000,
          profile: 'a'.repeat(64),
        },
      ],
    },
  })
  assert.equal(scheduledLines(approved)[0]?.maximumMicros, 30000)
  assert.equal(waitingQuestions(approved), null)
  const dearer = { ...approved, offers: approved.offers.map((o) => ({ ...o, maximumMicros: 500001 })) }
  assert.equal(priceChanged(approved), false)
  assert.equal(priceChanged(dearer), true)
  assert.equal(
    priceChanged({
      ...approved,
      offers: approved.offers.map((o) => ({ ...o, model: 'replacement' })),
    }),
    true,
  )
  assert.equal(scheduledLines(dearer)[0]?.maximumMicros, 500000)
  assert.deepEqual(waitingQuestions(dearer), { within: 2, waiting: 2 })
  const selected = existing({ prompts: 'selected', promptIds: [first, second] })
  assert.equal(startDraft(selected).all, false)
  assert.deepEqual(startDraft(selected).chosen, [first, second])
  // A saved schedule keeps its assistants, whatever the website is measured with by hand.
  assert.deepEqual(startDraft(selected, ['gemini']).providers, ['openai'])
  assert.equal(startDraft(existing({ prompts: 'tracked' })).all, true)

  // An assistant without a price today must not leave the schedule unseen. An app that does not take
  // the language leaves it, and the window says so.
  const wide = existing({ prompts: 'tracked', providers: ['openai', 'perplexity', 'gemini_app'] })
  assert.deepEqual(missingProviders({ ...wide, locked: ['gemini_app'] }), {
    paused: ['perplexity'],
    dropped: ['gemini_app'],
  })
  // It stays chosen, and nobody can agree before it was deselected.
  const draft = startDraft({ ...wide, locked: ['gemini_app'] })
  assert.deepEqual(draft.providers, ['openai', 'perplexity'])
  assert.equal(price(draft, wide).problem?.label, 'vsNeedPrice')
  assert.equal(price({ ...draft, providers: ['openai'] }, wide).problem, null)
  assert.deepEqual(missingProviders(selected), { paused: [], dropped: [] })

  // The apps cost extra, so a new schedule starts with them only when the website is measured with
  // them. A saved one keeps its choice.
  const app = { ...data.offers[0], provider: 'chatgpt_app' }
  const { offers } = VisibilitySchedulePage.parse({ ...data, offers: [...data.offers, app] })
  assert.deepEqual(startDraft({ ...data, offers }).providers, ['openai', 'gemini'])
  assert.deepEqual(startDraft({ ...data, offers }, ['chatgpt_app']).providers, ['chatgpt_app'])
  const saved = existing({ prompts: 'tracked', providers: ['openai', 'chatgpt_app'] })
  assert.deepEqual(startDraft({ ...saved, offers }).providers, ['openai', 'chatgpt_app'])
})

await test('an app answer costs exactly twice as much when it is ordered right away', () => {
  // The window for missing answers says that they cost twice as much as in the schedule.
  for (const { standard, priority } of Object.values(appProducts))
    assert.equal(Number(priority), 2 * Number(standard))
})

const berlin = 'Europe/Berlin'
const plan = (part: object) =>
  ScheduleRhythm.parse({
    frequency: 'weekly',
    weekdays: [1],
    timeOfDay: '06:00',
    timezone: berlin,
    startDate: '2026-12-01',
    endDate: '2027-11-30',
    ...part,
  })

await test('the total counts exactly the dates the planner still starts', () => {
  const now = Date.parse('2026-12-24T09:30:00Z')
  const early = Date.parse('2026-12-24T02:00:00Z')
  for (const part of [
    {},
    { weekdays: [1, 4, 7] },
    { weekdays: undefined },
    { weekdays: [4], endDate: '2026-12-24' },
    { frequency: 'daily' },
    { frequency: 'daily', timeOfDay: '23:30', endDate: '2027-03-31' },
    { frequency: 'daily', timeOfDay: '02:30', timezone: 'America/New_York' },
    { frequency: 'monthly', monthDay: 1 },
    { frequency: 'monthly', monthDay: 31, endDate: '2028-02-29' },
    { frequency: 'monthly', monthDay: 28, endDate: '2027-02-27' },
    { frequency: 'monthly', monthDay: 24, endDate: '2026-12-31' },
    { startDate: '2027-05-05' },
    { endDate: '2026-12-25' },
  ])
    for (const at of [now, early]) {
      const rhythm = plan(part)
      const dates: number[] = []
      for (let next = computeNextRunAt(rhythm, at, true); next; next = computeNextRunAt(rhythm, next))
        dates.push(next)
      const total = visibilityTotal(rhythm, 100, 1_000_000, at)
      assert.equal(total?.runs, dates.length, JSON.stringify(part))
      assert.equal(total?.cents, dates.length * 100)
    }
})

await test('the total is the smaller of all runs and all calendar months', () => {
  const now = Date.parse('2026-12-24T09:30:00Z')
  const daily = plan({ frequency: 'daily', endDate: '2027-02-10' })
  // 25 December to 10 February: 48 dates in three calendar months.
  assert.deepEqual(visibilityTotal(daily, 50, 5000, now), { runs: 48, cents: 2400 })
  assert.deepEqual(visibilityTotal(daily, 50, 200, now), { runs: 48, cents: 600 })
  assert.deepEqual(visibilityTotal(plan({ endDate: '2026-12-26' }), 50, 200, now), { runs: 0, cents: 0 })
  assert.equal(visibilityTotal(plan({ endDate: null }), 50, 200, now), null)
})

await test('a paid schedule suggests twelve months and always names its end and total', () => {
  assert.equal(inTwelveMonths('2026-12-24'), '2027-12-23')
  assert.equal(inTwelveMonths('2028-02-29'), '2029-02-28')
  const now = Date.parse('2026-12-24T09:30:00Z')
  const data = page(3)
  const draft = startDraft(data)
  const offer = price(draft, data, now)
  assert.equal(offer.rhythm.endDate, inTwelveMonths(offer.rhythm.startDate))
  assert.equal(
    offer.totalCents,
    visibilityTotal(offer.rhythm, offer.runCents, offer.monthCents, now)?.cents,
  )
  assert.equal(price({ ...draft, endDate: '' }, data, now).problem?.label, 'vsNeedEnd')
  assert.equal(price({ ...draft, endDate: '20270-01-01' }, data, now).problem?.label, 'vsNeedEnd')
  assert.equal(price({ ...draft, endDate: '2026-12-01' }, data, now).problem?.label, 'vsNeedLater')

  // A smaller total is somebody's own choice, a larger one would never be spent.
  const own = (totalCap: string) => price({ ...draft, totalCap }, data, now)
  assert.equal(own('5,00').totalCents, 500)
  assert.equal(own('99999').totalCents, offer.totalCents)
  assert.equal(own('0,01').problem?.label, 'vsNeedTotal')
  assert.equal(own('viel').problem?.label, 'vsNeedAmount')

  // Free answers may go on without an end.
  const free = {
    ...data,
    offers: data.offers.map((o) => ({ ...o, estimatedMicros: 0, maximumMicros: 0 })),
  }
  const open = price(draft, free, now)
  assert.equal(open.problem, null)
  assert.equal(open.rhythm.endDate, null)
  assert.equal(open.totalCents, null)

  // An own end date stays, an ended schedule suggests a new one.
  const saved = (state: string) =>
    ({ state, rhythm: plan({ endDate: '2027-03-01' }), scope: { kind: 'audit' } }) as AutomationSchedule
  assert.equal(startDraft({ ...data, schedule: saved('active') }).endDate, '2027-03-01')
  assert.equal(startDraft({ ...data, schedule: saved('ended') }).endDate, null)
})
