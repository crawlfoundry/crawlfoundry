import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { shiftDay, windowEnding } from '@crawlfoundry/contracts/monitoring'
import { readableEvent, type GoalChoice, type GoalReading } from '@crawlfoundry/contracts/visitor-goals'
import { goalReport } from '@crawlfoundry/core'
import { ga4, ProviderResponse, type ProviderRequest } from '@crawlfoundry/core/providers'
import { googleVisits, type GoogleVisits, type Question, type VisitsOptions } from '../google-visits.ts'

const last = '2026-11-17'
const definition = createHash('sha256').update('').digest('hex')
const usual: GoalChoice = { definition, counts: {} }
const day = 86_400_000

async function read(
  options: Partial<VisitsOptions> & { days: number },
  span: 7 | 30 | 90 | 365,
  choice = usual,
  fullEvents = false,
) {
  const world = googleVisits({ last, ...options })
  const calls: ProviderRequest[] = []
  const source = ga4('test-credential-only', (input) => {
    calls.push(input)
    const { pathname } = new URL(input.url)
    if (pathname.endsWith('/dataStreams'))
      return Promise.resolve(
        JSON.stringify({
          dataStreams: [
            {
              name: 'properties/42/dataStreams/1',
              type: 'WEB_DATA_STREAM',
              webStreamData: { defaultUri: 'https://garden.example' },
            },
          ],
        }),
      )
    if (pathname.endsWith('/keyEvents')) {
      if (world.refused) throw new ProviderResponse(403)
      return Promise.resolve(JSON.stringify(world.keyEvents))
    }
    const { requests } = JSON.parse(input.body ?? '{}') as { requests: Question[] }
    assert.ok(requests.length <= 5)
    const reports = requests.map(world.answer)
    if (fullEvents) {
      const events = reports.find(
        (report) =>
          report.dimensionHeaders[0]?.name === 'eventName' &&
          report.dimensionHeaders[1]?.name === 'dateRange',
      )
      if (events)
        events.rows = Array.from({ length: 600 }, (_, i) => ({
          dimensionValues: [{ value: 'sample_' + i }, { value: 'current' }],
          metricValues: [{ value: '1' }, { value: '0' }],
        }))
    }
    return Promise.resolve(JSON.stringify({ reports }))
  })
  const windows = windowEnding(Date.parse(last), span)
  const { course } = await source.history('42', 'garden.example', windows, choice)
  assert.equal(course?.definition, choice.definition)
  return { world, calls, windows, reading: course?.reading ?? null, choice }
}
function known(reading: GoalReading | null) {
  assert.ok(reading, 'the goals were read')
  return reading
}

type Fact = GoogleVisits['facts'][number]
const within = (from: string, to: string) => (fact: Fact) => fact.date >= from && fact.date <= to
const total = (facts: Fact[], key: 'sessions' | 'eventCount' | 'purchases' | 'revenue') =>
  facts.reduce((sum, fact) => sum + fact[key], 0)

await test('Totals, course, channels, pages and goals add up to what the source counted', async () => {
  const shop = { perHundred: 1.8, value: 84.5 }
  const { world, windows, reading } = await read({ days: 200, shop }, 90)
  const { current, previous } = windows
  const goals = new Set(['newsletter_anmeldung', 'kontakt_formular', 'anruf_klick', 'purchase'])
  const isGoal = (fact: Fact) => goals.has(fact.event)
  const report = goalReport(known(reading), current, {}, {})
  const now = world.facts.filter(within(current.from, current.to))
  const before = world.facts.filter(within(previous.from, previous.to))
  assert.deepEqual(report.totals.visits, {
    value: total(now, 'sessions'),
    before: total(before, 'sessions'),
  })
  assert.deepEqual(report.totals.goals, {
    value: total(now.filter(isGoal), 'eventCount'),
    before: total(before.filter(isGoal), 'eventCount'),
  })
  assert.deepEqual(report.totals.purchases, {
    value: total(now, 'purchases'),
    before: total(before, 'purchases'),
  })
  assert.equal(report.totals.revenue.value, Math.round(total(now, 'revenue') * 100))
  assert.equal(report.currency, 'EUR')
  assert.deepEqual(report.sells, { purchases: true, revenue: true })
  assert.equal(report.goalCount, 4)
  assert.equal(report.interval, 'day')
  assert.equal(report.series.length, 90)
  const sum = (key: 'visits' | 'goals' | 'purchases') =>
    report.series.reduce((n, row) => n + row.now[key], 0)
  for (const key of ['visits', 'goals', 'purchases'] as const)
    assert.equal(sum(key), report.totals[key].value, key)
  // Every visit has one channel and one first page.
  const over = (rows: readonly { visits: number; goals: number }[], key: 'visits' | 'goals') =>
    rows.reduce((n, row) => n + row[key], 0)
  for (const key of ['visits', 'goals'] as const) {
    assert.equal(over(report.channels, key), report.totals[key].value, 'channels ' + key)
    assert.equal(over(report.pages, key), report.totals[key].value, 'pages ' + key)
    assert.equal(over(report.flow, key), report.totals[key].value, 'flow ' + key)
  }
  assert.equal(report.channels.at(-1)?.name, null, 'visits without a channel are named as others')
  assert.equal(report.flow.length, 8)
  assert.equal(report.flow.at(-1)?.path, null)
  assert.deepEqual(
    report.goals.map(({ event, value }) => [event, value]),
    [...goals]
      .map(
        (name) =>
          [
            name,
            total(
              now.filter((fact) => fact.event === name),
              'eventCount',
            ),
          ] as const,
      )
      .sort((a, b) => b[1] - a[1]),
  )
  assert.equal(report.goals[0]?.label, 'Newsletter Anmeldung')
  const assisted = now.filter((fact) => /chatgpt|perplexity|copilot/.test(fact.source))
  assert.equal(report.ai.visits, total(assisted, 'sessions'))
  assert.equal(report.searches[0]?.term, 'hochbeet')
})

await test('A channel and a part of the period apply to every figure, the order of the pages stays', async () => {
  const { world, windows, reading } = await read({ days: 70 }, 30)
  const { current } = windows
  const whole = goalReport(known(reading), current, {}, {})
  const [from, to] = [shiftDay(current.from, 3), shiftDay(current.from, 11)]
  const channel = 'Organic Search'
  const part = goalReport(known(reading), current, {}, { from, to, channel })
  assert.deepEqual(part.section, { from, to })
  assert.deepEqual(part.compare, { from: shiftDay(from, -30), to: shiftDay(to, -30) })
  const own = (days: { from: string; to: string }) =>
    world.facts.filter((fact) => within(days.from, days.to)(fact) && fact.channel === channel)
  const marked = (facts: Fact[]) => facts.filter((fact) => world.marked.has(fact.event))
  assert.equal(part.totals.visits.value, total(own({ from, to }), 'sessions'))
  assert.equal(
    part.totals.visits.before,
    total(own({ from: shiftDay(from, -30), to: shiftDay(to, -30) }), 'sessions'),
  )
  assert.equal(part.totals.goals.value, total(marked(own({ from, to })), 'eventCount'))
  assert.equal(
    part.goals.reduce((n, row) => n + row.value, 0),
    part.totals.goals.value,
  )
  assert.equal(part.goals[0]?.before, null, 'a part has no goal by goal comparison')
  // In weeks a part means whole weeks, as far as they lie in the period.
  const weekly = goalReport(known(reading), current, {}, { from, to, interval: 'week' })
  const weeks = weekly.series.filter((week) => week.to >= from && week.from <= to)
  assert.ok(weeks.length > 1)
  assert.deepEqual(weekly.section, { from: weeks[0]?.from, to: weeks.at(-1)?.to })
  assert.equal(
    part.pages.reduce((n, row) => n + row.visits, 0),
    part.totals.visits.value,
  )
  // The course covers the whole period, only of the chosen channel.
  assert.equal(part.series.length, 30)
  assert.equal(
    part.series.reduce((n, row) => n + row.now.visits, 0),
    total(own(current), 'sessions'),
  )
  assert.equal(part.channels.length, whole.channels.length)
  const all = goalReport(known(reading), current, {}, { from, to })
  assert.deepEqual(
    part.flow.map((row) => [row.path, row.from]),
    all.flow.map((row) => [row.path, row.from]),
  )
  // A channel nobody came through changes nothing.
  assert.equal(goalReport(known(reading), current, {}, { channel: 'Affiliates' }).channel, null)
})

await test('Long periods know weeks, and a part of them is widened to whole weeks', async () => {
  const { world, windows, reading, calls } = await read(
    { days: 735, pages: ['/', '/shop/', '/kontakt/'], terms: ['hochbeet'] },
    365,
  )
  const { current } = windows
  assert.equal(known(reading).unit, 'week')
  const report = goalReport(known(reading), current, {}, { from: '2026-03-04', to: '2026-03-10' })
  assert.deepEqual(report.section, { from: '2026-03-02', to: '2026-03-15' })
  assert.equal(report.interval, 'week')
  const now = world.facts.filter(within('2026-03-02', '2026-03-15'))
  assert.equal(report.totals.visits.value, total(now, 'sessions'))
  assert.equal(
    report.pages.reduce((n, row) => n + row.visits, 0),
    report.totals.visits.value,
  )
  assert.equal(
    report.goals.reduce((n, row) => n + row.value, 0),
    report.totals.goals.value,
  )
  const daily = goalReport(known(reading), current, {}, { interval: 'day' })
  assert.equal(daily.series.length, 365)
  assert.ok(calls.filter(({ url }) => url.includes(':batchRunReports')).length < 25)
  assert.ok(calls.every(({ body }) => (body?.length ?? 0) < 60_000))
})

await test('The own choice decides what counts, also for events the source does not mark', async () => {
  const counts = { file_download: true, anruf_klick: false, messe_termin: true }
  const { world, windows, reading } = await read({ days: 70 }, 30, { definition, counts })
  const labels = { file_download: 'Pflanzplan geladen' }
  const report = goalReport(known(reading), windows.current, labels, {})
  assert.deepEqual(report.goals.map((goal) => goal.event).sort(), [
    'file_download',
    'kontakt_formular',
    'messe_termin',
    'newsletter_anmeldung',
  ])
  const own = report.goals.find((goal) => goal.event === 'file_download')
  assert.equal(own?.label, 'Pflanzplan geladen')
  assert.equal(own.own, true)
  // An event chosen here also counts for the days before the choice.
  const now = world.facts.filter(within(windows.current.from, windows.current.to))
  assert.equal(
    own.value,
    total(
      now.filter((fact) => fact.event === 'file_download'),
      'eventCount',
    ),
  )
  assert.equal(report.goals.find((goal) => goal.event === 'messe_termin')?.value, 0)
  const events = known(reading).events
  assert.equal(events.find((event) => event.name === 'kontakt_formular')?.once, true)
  assert.ok(!events.some((event) => event.name === 'page_view'), 'everybody has page views')
  assert.equal(report.sells.purchases, false)
})

await test('Without marks nothing counts, and an unreadable list falls back to counted goals', async () => {
  const events = [{ name: 'view_item', perHundred: 20 }]
  const bare = await read({ days: 70, events }, 30)
  const report = goalReport(known(bare.reading), bare.windows.current, {}, {})
  assert.equal(report.goalCount, 0)
  assert.equal(report.totals.goals.value, 0)
  assert.ok((report.totals.visits.value ?? 0) > 0)
  const refused = await read({ days: 70, listRefused: true }, 30)
  assert.equal(known(refused.reading).listed, false)
  assert.equal(known(refused.reading).goals.length, 3)
})

await test('A source younger than the period before is not compared, quiet days are', async () => {
  const young = await read({ days: 41 }, 30)
  const report = goalReport(known(young.reading), young.windows.current, {}, {})
  assert.equal(report.since, shiftDay(last, -40))
  assert.equal(report.compare, null)
  assert.equal(report.totals.visits.before, null)
  assert.equal(report.series[0]?.before, null)
  const quiet = await read({ days: 57, channels: [['Direct', 1]], pages: ['/'] }, 30)
  assert.equal(goalReport(known(quiet.reading), quiet.windows.current, {}, {}).since, null)
})

await test('Many channels and pages stay within the answers of the source and the store', async () => {
  const pages = Array.from({ length: 40 }, (_, i) => `/${'sehr-langer-pfad-'.repeat(18)}${String(i)}/`)
  const channels = Array.from({ length: 16 }, (_, i): [string, number] => [
    `Kanal ${String(i)}`,
    900 - i * 20,
  ])
  const { reading, world, windows } = await read(
    { days: 61, pages, channels, withheld: true, terms: [] },
    30,
  )
  const report = goalReport(known(reading), windows.current, {}, {})
  assert.equal(known(reading).channels.length, 12)
  assert.equal(report.withheld, true)
  assert.ok(known(reading).pages.length >= 6)
  const now = world.facts.filter(within(windows.current.from, windows.current.to))
  assert.equal(report.totals.visits.value, total(now, 'sessions'))
  assert.equal(
    report.flow.reduce((n, row) => n + row.visits, 0),
    report.totals.visits.value,
  )
})

await test('a full event list cannot establish a missing previous count', async () => {
  const { reading } = await read({ days: 65 }, 30, usual, true)
  assert.equal(known(reading).events.find((event) => event.name === 'sample_0')?.before, null)
})

await test('Names of events read as words', () => {
  assert.equal(readableEvent('newsletter_anmeldung'), 'Newsletter Anmeldung')
  assert.equal(readableEvent('generateLead'), 'Generate Lead')
  assert.equal(readableEvent('__'), '__')
  assert.equal((Date.parse('2026-11-17') - Date.parse(shiftDay('2026-11-17', -3))) / day, 3)
})
