import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shiftDay } from '@crawlfoundry/contracts/monitoring'
import {
  composeReport,
  defaultReportSettings,
  ReportTaskEntry,
  reportImpact,
  workPart,
} from '@crawlfoundry/contracts/shared-reports'
import { impactReading, pageExpressions } from '../../packages/core/src/impact-reading.ts'

const windows = {
  before: { from: '2026-05-11', to: '2026-06-07' },
  after: { from: '2026-06-11', to: '2026-07-08' },
}
const days = (from: string, count: number, clicks: number, position = 8) =>
  Array.from(
    { length: count },
    (_, i) => [shiftDay(from, i), { clicks, impressions: 10 * clicks, position }] as const,
  )

await test('a day without the page is zero only when Google delivered that day', () => {
  const website = new Map([
    ...days(windows.before.from, 28, 50),
    ...days(windows.after.from, 20, 60),
    ...days('2025-05-12', 28, 40),
    ...days('2025-06-12', 28, 40),
  ])
  // The page had impressions on 14 of 28 days before and on every day after.
  const pages = new Map([...days(windows.before.from, 14, 2), ...days(windows.after.from, 20, 3, 6)])
  const interim = impactReading(windows, website, pages)
  assert.deepEqual(interim.before, {
    days: 28,
    metrics: { clicks: 28, impressions: 280, ctr: 0.1, position: 8 },
  })
  // Eight days are missing, so the sum covers 20 and is no result.
  assert.equal(interim.after.days, 20)
  assert.equal(interim.after.metrics?.clicks, 60)
  assert.equal(interim.context.site, null)
  assert.deepEqual(interim.context.lastYear, { before: 0, after: 0 }, 'known days without a click')

  for (const [day, row] of days(windows.after.from, 28, 60)) website.set(day, row)
  for (const [day, row] of days('2025-05-12', 28, 1)) pages.set(day, row)
  const full = impactReading(windows, website, pages)
  assert.equal(full.after.days, 28)
  assert.equal(full.after.metrics?.clicks, 60, 'eight delivered days without the page are zero')
  assert.deepEqual(full.context, {
    site: { before: 1400, after: 1680 },
    lastYear: { before: 28, after: 0 },
  })
  assert.deepEqual(impactReading(windows, new Map(), new Map()).before, { days: 0, metrics: null })

  // The page has every day and the website lacks one: its clicks are unknown, not zero.
  for (const [day, row] of days(windows.before.from, 28, 2)) pages.set(day, row)
  website.delete(windows.before.from)
  const gap = impactReading(windows, website, pages)
  assert.equal(gap.before.days, 28)
  assert.equal(gap.context.site, null)
})

await test('page filters match the address of Google exactly, in bounded groups', () => {
  const [expression, ...rest] = pageExpressions([
    'https://garten.example/beete',
    'http://www.garten.example/beete/',
    'https://garten.example/',
    'https://garten.example/a.b',
  ])
  assert.equal(rest.length, 0)
  const match = new RegExp(expression ?? '')
  for (const url of [
    'https://garten.example/beete',
    'http://www.garten.example/beete/',
    'https://www.garten.example/',
    'https://garten.example/a.b',
  ])
    assert.match(url, match)
  for (const url of [
    'https://garten.example/beete/rosen',
    'https://garten.example/aXb',
    'https://garten.example.evil.example/',
    'https://garten.example/beete?x=1',
  ])
    assert.doesNotMatch(url, match)
  const many = Array.from({ length: 50 }, (_, i) => `https://garten.example/${'x'.repeat(200)}${i}`)
  const groups = pageExpressions(many)
  assert.ok(groups.length > 1 && groups.every((group) => group.length <= 2010))
  assert.ok(many.every((url) => groups.filter((group) => new RegExp(group).test(url)).length === 1))
})

await test('reports count finished results of their period and claim no cause', () => {
  const metrics = (clicks: number) => ({ clicks, impressions: 100, ctr: 0.1, position: 5 })
  const at = Date.parse('2026-07-11T07:00:00Z')
  const row = (state: 'done' | 'measuring', before: number, after: number, readAt = at) => ({
    state,
    readAt,
    before: metrics(before),
    after: metrics(after),
  })
  const items = [
    row('done', 10, 20),
    row('done', 10, 4),
    row('done', 7, 7),
    row('measuring', 1, 99),
    row('done', 1, 99, at + 40 * 86_400_000),
  ]
  const includes = (date: string) => date >= '2026-07-01' && date <= '2026-07-31'
  const impact = reportImpact({ modules: ['googleSearch'] }, items, includes)
  assert.equal(impact.length, 3)
  assert.deepEqual(impact[0], {
    date: '2026-07-11',
    before: { clicks: 10 },
    after: { clicks: 20 },
    change: 10,
    reason: null,
  })
  assert.deepEqual(reportImpact({ modules: [] }, items, includes), [])
  const label = (period: { from: string }) => period.from
  const part = workPart([], { language: 'de', label }, impact)
  assert.deepEqual(
    part?.section.table?.rows.map((entry) => entry.slice(1, 3)),
    [
      ['10', '20'],
      ['10', '4'],
      ['7', '7'],
    ],
  )
  const incomplete = reportImpact(
    { modules: ['googleSearch'] },
    [
      { ...row('done', 0, 0), number: 2, days: { before: 28, after: 28 } },
      { ...row('done', 30, 50), number: 3, days: { before: 27, after: 28 } },
      { ...row('measuring', 30, 50), number: 4, liveAt: at, days: { before: 28, after: 1 } },
      {
        ...row('measuring', 30, 50),
        ...{ number: 6, liveAt: at, dueAt: at + 31 * 86_400_000, days: { before: 28, after: 1 } },
      },
      {
        ...row('measuring', 30, 50),
        number: 5,
        liveAt: at,
        state: 'not_measurable',
        reason: 'no_pages',
      },
    ],
    includes,
    at,
  )
  assert.deepEqual(incomplete[1], { date: '2026-07-11', number: 3, reason: 'missing_days' })
  const section = workPart([], { language: 'en', label }, incomplete)?.section
  assert.deepEqual(section?.table?.rows, [
    ['#2', '0', '0', '0', '–'],
    ['#3', '–', '–', '–', 'Some days are missing'],
    ['#4, done on Jul 11, 2026', '–', '–', '–', 'Measurement in progress'],
    ['#6, done on Jul 11, 2026', '–', '–', '–', 'Result from Aug 11, 2026'],
    ['#5, done on Jul 11, 2026', '–', '–', '–', 'No page specified'],
  ])
  // The document draws both figures of a task as bars. What is not measured stays unknown.
  assert.deepEqual(
    section?.chart?.series.map(({ values }) => values),
    [
      [0, null, null, null, null],
      [0, null, null, null, null],
    ],
  )
  assert.deepEqual(
    part?.section.table?.rows.map((entry) => entry[3]),
    ['+10', '-6', '0'],
  )
  assert.deepEqual(
    section?.metrics?.map((metric) => metric.value),
    ['1', '0', '0'],
  )
  assert.deepEqual(
    part?.section.metrics?.map((metric) => metric.value),
    ['3', '1', '1'],
  )
  assert.match(part?.section.text ?? '', /belegt keine Ursache/)
  assert.equal(workPart([], { language: 'de', label }), undefined)
})

await test('completed work joins results by task, keeps next steps and skips an empty chapter', () => {
  const workspaceId = 'site'
  const site = { workspaceId, domain: 'garten.example', modules: ['agents', 'googleSearch'] }
  const window = { from: '2026-07-01', to: '2026-07-31' }
  const at = Date.parse(window.from)
  const task = (number: number, decidedAt: number | null, path = '/garten') =>
    ReportTaskEntry.parse({
      number,
      source: 'free',
      rule: null,
      path,
      createdAt: at - 1,
      decidedAt,
    })
  const items = [
    task(1, at),
    task(2, at - 1),
    task(3, null, '/garten?private=123'),
    task(4, Date.parse('2026-08-01')),
  ]
  const settings = { ...defaultReportSettings('de'), chapters: ['work' as const] }
  const steps = { workspaceId, items }
  const data = { readAt: at, window, steps }
  const metrics = (clicks: number) => ({ clicks, impressions: 100, ctr: clicks / 100, position: 5 })
  const impact = {
    workspaceId,
    measurements: [
      {
        number: 1,
        state: 'done' as const,
        readAt: at + 86400000,
        days: { before: 28, after: 28 },
        before: metrics(4),
        after: metrics(7),
      },
    ],
  }
  const report = composeReport(site, { ...data, impact }, { settings })
  const section = report.body?.sections[0]
  assert.equal(section?.heading, 'Erledigte Arbeit')
  const rows = section?.table?.rows
  assert.equal(rows?.length, 2)
  assert.match(rows?.[0]?.[0] ?? '', /#1/)
  assert.match(rows?.[0]?.[0] ?? '', /\/garten/)
  assert.deepEqual(rows?.[0]?.slice(1, 4), ['4', '7', '+3'])
  assert.match(rows?.[1]?.[0] ?? '', /#3/)
  assert.equal(rows?.[1]?.[4], 'Nächster Schritt')
  assert.doesNotMatch(JSON.stringify(section), /private|#2|#4|workspaceId|packageId/)
  const unavailable = composeReport({ ...site, modules: ['agents'] }, { ...data, impact }, { settings })
  assert.equal(unavailable.body?.sections[0]?.chart, undefined)
  assert.equal(unavailable.body?.sections[0]?.table?.rows[1]?.[1], 'Keine Seite angegeben')
  const hidden = composeReport(site, data, { settings: { ...settings, chapters: ['health'] } })
  assert.equal(hidden.body, null)
  for (const other of [
    { workspaceId: 'other', items },
    { workspaceId, items: [] },
  ]) {
    assert.equal(composeReport(site, { ...data, steps: other }, { settings, notes: true }).body, null)
  }
  const many = Array.from({ length: 25 }, (_, i) => task(i + 10, at))
  const full = composeReport(
    site,
    { ...data, steps: { workspaceId, items: [...many, task(42, null)] } },
    { settings: { ...settings, language: 'en' } },
  )
  const table = full.body?.sections[0]?.table
  assert.equal(table?.rows.length, 24)
  assert.equal(table?.total, 26)
  assert.ok(table?.rows.some((row) => row.includes('Next step')))
})

await test('an audit recheck names the finding and result without copying evidence', () => {
  const workspaceId = 'site'
  const domain = 'garten.example'
  const readAt = Date.parse('2026-07-14')
  const window = { from: '2026-07-01', to: '2026-07-31' }
  const entry = ReportTaskEntry.parse({
    source: 'audit',
    number: 8,
    rule: 'title_missing',
    path: '/baum',
    createdAt: readAt - 2,
    decidedAt: readAt - 1,
  })
  const before = {
    state: 'retained' as const,
    evidenceId: 'one',
    auditId: 'first',
    outcome: 'baseline',
    checkedAt: readAt - 2,
    snapshot: { domain, source: 'http' as const, excerpt: 'Private Alice' },
  }
  const after = { ...before, evidenceId: 'two', auditId: 'second', outcome: 'fixed', checkedAt: readAt }
  const work = [
    {
      workspaceId,
      number: 8,
      decision: 'applied',
      decidedAt: entry.decidedAt,
      state: 'fixed',
      before,
      after,
    },
  ]
  const steps = { workspaceId, items: [entry] }
  const notes = { settings: defaultReportSettings('de'), notes: true }
  const chapter = composeReport(
    { workspaceId, domain },
    { readAt, window, work, steps },
    notes,
  ).body?.sections.find((s) => s.chapter === 'work')
  assert.deepEqual(chapter?.table?.rows[0]?.slice(0, 2), ['#8 · Seitentitel fehlt', '/baum'])
  assert.match(chapter?.table?.rows[0]?.[2] ?? '', /Behoben/)
  assert.doesNotMatch(JSON.stringify(chapter), /Private|Alice|title_missing|evidenceId/)
})
