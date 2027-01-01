import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  buildChapters,
  periodLabel,
  reportText,
  ReportSectionPart,
  ReportSnapshot,
  ScheduleCommand,
  templateParts,
} from '@crawlfoundry/contracts/shared-reports'
import { sharedReports } from '@crawlfoundry/core'

const workspaceId = WorkspaceId.parse(randomUUID())
const period = { from: '2026-11-01', to: '2026-11-30' }
type Section = { heading: string; part?: string; chapter?: string }
const named = (...headings: string[]): Section[] => headings.map((heading) => ({ heading }))
const base = (sections: Section[] = [], language = 'de') => ({
  cadence: 'monthly' as const,
  title: 'Overview',
  period,
  template: { language, intro: 'Monatsbericht', sections },
  brand: null,
})
const modules = [
  'keywords',
  'monitoring',
  'googleSearch',
  'competition',
  'backlinks',
  'visibility',
  'reports',
]
type Readings = Record<string, unknown>
const stored = (
  readings: Readings = {},
  { on = modules, latest = null as Record<string, unknown> | null } = {},
) =>
  ReportSnapshot.parse({
    site: {
      workspaceId,
      domain: 'garten.example',
      modules: on,
      origin: null,
      latest: latest && {
        auditId: randomUUID(),
        workspaceId,
        domain: 'garten.example',
        source: 'http',
        health: 61,
        levels: { error: 2, warning: 0, notice: 1 },
        ...latest,
      },
    },
    readings: {
      window: period,
      readAt: Date.parse('2026-12-01'),
      local: [],
      impact: { workspaceId, measurements: [] },
      work: [],
      ...readings,
    },
  })
const connection = (feature: string, provider: string, fetchedAt: string, snapshot: object) => ({
  [feature]: {
    workspaceId,
    feature,
    stale: false,
    source: {
      provider,
      restored: false,
      createdAt: 1,
      fetchedAt: Date.parse(fetchedAt),
      receivedAt: Date.parse(fetchedAt),
      failure: null,
      snapshot,
    },
  },
})
const dates = (from: string, count: number) =>
  Array.from({ length: count }, (_, i) =>
    new Date(Date.parse(from) + i * 86400000).toISOString().slice(0, 10),
  )
const searchReport = (from: string, to: string, days: { date: string; clicks: number }[]) => ({
  kind: 'search',
  current: {
    period: { from, to },
    values: { clicks: 0, impressions: 0, position: null },
    days,
  },
  previous: null,
  groups: {},
  partial: false,
})

await test('an edition without stored data stays empty', () => {
  assert.equal(sharedReports.composeEdition(base(), stored()), null)
})

await test('only standard titles and introductions qualify for both kinds of edition', () => {
  const day = (date: string) => ({ date, clicks: 5, impressions: 100, position: 4 })
  const snapshot = searchReport(period.from, period.to, dates(period.from, 30).map(day))
  const data = stored(connection('googleSearch', 'gsc', '2026-12-03', snapshot))
  const t = reportText('de')
  const title = t('rpDefault') + ' · ' + periodLabel(period, 'de')
  const intro = t('rpDefaultIntro', { domain: data.site.domain })
  for (const sections of [[], [{ heading: 'Google-Suche', chapter: 'search' }]]) {
    const edition = base(sections)
    const make = (name: string, text: string) =>
      sharedReports.composeEdition(
        { ...edition, title: name, template: { ...edition.template, period, intro: text } },
        data,
      )?.body
    const generated = make(title, intro)
    assert.equal(generated?.generatedText, true)
    assert.deepEqual(generated?.compare, { from: '2026-10-01', to: '2026-10-31' })
    assert.equal(make('Position 2', intro)?.generatedText, false)
    assert.equal(make(title, 'Position 2')?.generatedText, false)
  }
})

await test('a monthly edition compares the previous calendar month and notes gaps', () => {
  const day = (date: string) => ({ date, clicks: 5, impressions: 100, position: 4 })
  const days = [...dates('2026-10-01', 31), ...dates('2026-11-01', 28)].map(day)
  const audit = {
    checkedAt: Date.parse('2026-11-20T10:00:00Z'),
    pagesChecked: 12,
    findingCount: 3,
    warningCount: 1,
    coverage: 'complete',
    nextAction: 'review_findings',
  }
  const compose = (list: typeof days, to: string) =>
    sharedReports.composeEdition(
      base(),
      stored(connection('googleSearch', 'gsc', '2026-12-03', searchReport('2026-10-01', to, list)), {
        latest: audit,
      }),
    )
  const edition = compose(days, '2026-11-28')
  assert.ok(edition)
  assert.equal(edition.title, 'Overview · November 2026')
  const [first, second] = edition.body.sections
  assert.equal(first?.date, '2026-11-20')
  // The audit counts a notice apart from the warnings, and so does its report.
  assert.match(first?.text ?? '', /2 Fehler und 0 Warnungen/)
  assert.deepEqual(
    first?.metrics?.map(({ value }) => value),
    ['61/100', '12', '2', '0', '1'],
  )
  const clicks = second?.metrics?.find((metric) => metric.label === 'Klicks')
  // An open month compares as many days of the month before and says which ones it has.
  assert.deepEqual(clicks, { label: 'Klicks', value: '140', previous: '140', change: '0\u00a0%' })
  assert.match(second?.text ?? '', /Vergleich mit 1\. Okt\. 2026 bis 28\. Okt\. 2026/)
  assert.match(second?.text ?? '', /Messzeitraum 1\. Nov\. 2026 bis 28\. Nov\. 2026/)
  assert.equal(second?.date, '2026-11-30')
  // October has 31 days, so a complete November compares 150 with 155 clicks.
  const complete = compose([...days, ...dates('2026-11-29', 2).map(day)], '2026-11-30')
  assert.deepEqual(complete?.body.sections[1]?.metrics?.[0], {
    label: 'Klicks',
    value: '150',
    previous: '155',
    change: '-3,23\u00a0%',
  })
})

await test('weekly days stop at Sunday', () => {
  assert.equal(
    ScheduleCommand.safeParse({
      id: randomUUID(),
      version: null,
      action: 'save',
      cadence: 'weekly',
      day: 8,
    }).success,
    false,
  )
  assert.equal(
    ScheduleCommand.safeParse({
      id: randomUUID(),
      version: null,
      action: 'save',
      cadence: 'monthly',
      day: 28,
    }).success,
    true,
  )
})

const ranked = {
  keywords: {
    workspaceId,
    tracked: 12,
    unconfirmed: 0,
    withSerp: 10,
    topTen: 4,
    positionPeriod: {
      from: Date.parse('2026-11-03T08:00:00Z'),
      to: Date.parse('2026-11-24T08:00:00Z'),
    },
  },
}
const link = (from: string, first: string | null, lost: string | null) => ({
  from,
  to: 'https://garten.example/haus',
  anchor: null,
  follow: true,
  first,
  lost,
})
const inventory = {
  links: {
    workspaceId,
    body: {
      kind: 'links',
      domain: 'garten.example',
      date: '2026-11-20',
      partial: true,
      links: [
        link('https://a.example/1', '2026-11-05', null),
        link('https://a.example/2', '2025-01-01', null),
        link('https://b.example/1', '2025-01-01', null),
        link('https://c.example/1', '2026-11-06', null),
        link('https://c.example/2', '2025-01-01', null),
        link('https://b.example/2', '2025-01-01', '2026-11-07'),
      ],
    },
  },
}

await test('an edition follows the template sections and notes missing data', () => {
  // Headings match in either language. A manual section cannot be refreshed.
  const edition = sharedReports.composeEdition(
    base(named('Backlinks', 'Eigene Notiz', 'Rankings', 'Completed work', 'Rankings')),
    stored(ranked),
  )
  assert.ok(edition)
  assert.deepEqual(
    edition.body.sections.map((s) => s.heading),
    ['Backlinks', 'Rankings', 'Erledigte Arbeiten'],
  )
  const [links, rankings, work] = edition.body.sections
  assert.equal(links?.metrics, undefined)
  assert.equal(links?.text, 'Für diesen Zeitraum liegen keine gespeicherten Daten vor.')
  assert.equal(work?.date, '2026-11-30')
  assert.deepEqual(rankings?.metrics, [
    { label: 'Beobachtet', value: '12' },
    { label: 'Mit Suchergebnissen', value: '10' },
    { label: 'Keywords in den Top 10', value: '4' },
  ])
  assert.match(rankings?.text ?? '', /Für 10 von 12 beobachteten Keywords .* Bei 4 Keywords/)
  assert.equal(rankings?.date, '2026-11-24')
})

await test('a switched-off module drops its section and hints alone stay empty', () => {
  const on = modules.filter((m) => m !== 'keywords')
  const template = named('Rankings', 'Wettbewerbsanalyse', 'Backlinks')
  const withLinks = sharedReports.composeEdition(
    base(template),
    stored({ ...ranked, ...inventory }, { on }),
  )
  // Competition also needs the keyword module.
  assert.deepEqual(
    withLinks?.body.sections.map((s) => [s.heading, s.metrics?.map((m) => m.value)]),
    [['Backlinks', ['3', '5', '2', '1']]],
  )
  assert.match(withLinks?.body.sections[0]?.text ?? '', /nur einen Teil der Backlinks/)
  assert.equal(sharedReports.composeEdition(base(template), stored()), null)
})

await test('a template with chapters repeats their tables, order and place', () => {
  const ranks = {
    moved: {
      ...{ up: 1, down: 0, since: 'start' },
      rows: [{ phrase: 'rosen', before: 8, now: 3, depth: 100 }],
    },
    near: { total: 0, rows: [] },
    fresh: { total: 0, rows: [] },
    lost: { total: 0, rows: [] },
    cannibal: { total: 0, rows: [] },
    serp: { analyzed: 0, features: [] },
    timeline: [],
  }
  const chapters = ['summary', 'ai', 'links', 'nearFirst', 'movers', 'rankShare']
  const template = chapters.map((chapter) => ({ heading: 'Eigener Titel', chapter }))
  const compose = (on = modules) =>
    sharedReports.composeEdition(base(template), stored({ ...ranked, ...inventory, ranks }, { on }))
  const edition = compose()
  // Answers are missing and say so. Details such as the threshold to page one only appear with data.
  assert.deepEqual(
    edition?.body.sections.map((s) => [s.chapter, !!s.table]),
    [
      ['summary', false],
      ['ai', false],
      ['links', true],
      ['movers', true],
      ['rankShare', false],
    ],
  )
  assert.equal(
    edition?.body.sections[1]?.text,
    'Für diesen Zeitraum liegen keine gespeicherten Daten vor.',
  )
  assert.equal(edition?.body.depth, 'full')
  assert.deepEqual(
    compose(['keywords', 'reports'])?.body.sections.map((s) => s.chapter),
    ['summary', 'movers', 'rankShare'],
  )
})

await test('work, competition and answers count only what the period proves', () => {
  const evidence = (outcome: string, checkedAt: string, source: 'http' | 'export' = 'http') => ({
    state: 'retained' as const,
    evidenceId: randomUUID(),
    auditId: randomUUID(),
    checkedAt: Date.parse(checkedAt),
    outcome,
    snapshot: { domain: 'garten.example', source },
  })
  const task = (after: ReturnType<typeof evidence> | null, decidedAt = '2026-11-05') => ({
    kind: 'audit' as const,
    packageId: randomUUID(),
    workspaceId,
    decision: 'applied' as const,
    decidedAt: Date.parse(decidedAt),
    state: after?.outcome ?? 'waiting',
    before: evidence('baseline', '2026-10-28'),
    after,
  })
  const measured = (date: string, own: number | null, other: number | null) => ({
    latest: { observedAt: Date.parse(date), ranks: [own, other] },
  })
  const prompt = randomUUID()
  const answer = (date: string, mentioned: boolean, cited: boolean, model: string) => ({
    id: randomUUID(),
    prompt,
    model,
    provider: null,
    origin: 'unknown',
    observedAt: Date.parse(date),
    mentioned,
    cited,
  })
  const edition = sharedReports.composeEdition(
    base(named('AI visibility', 'Wettbewerbsanalyse', 'Erledigte Arbeiten'), 'en'),
    stored({
      work: [
        task(evidence('fixed', '2026-11-12')),
        task(evidence('still_present', '2026-12-02')),
        // Applied before the period and rechecked outside it does not count.
        task(evidence('fixed', '2026-10-30'), '2026-10-29'),
        {
          ...task(null),
          before: {
            ...evidence('baseline', '2026-10-28'),
            snapshot: { domain: 'other.example', source: 'http' as const },
          },
        },
      ],
      rival: {
        domain: 'rival.example',
        market: 'DE',
        language: 'de',
        results: {
          total: 3,
          rows: [
            measured('2026-11-10', 1, 4),
            measured('2026-11-11', 5, 2),
            measured('2026-11-12', null, 3),
          ],
        },
      },
      visibility: {
        workspaceId,
        observations: [
          answer('2026-11-08', true, false, 'Gartenwelten'),
          answer('2026-11-09', false, true, 'Other'),
        ],
      },
    }),
  )
  assert.ok(edition)
  const [ai, rival, work] = edition.body.sections
  assert.deepEqual(
    ai?.metrics?.map((m) => m.value),
    ['2', '1', '1'],
  )
  assert.deepEqual(
    rival?.metrics?.map((m) => m.value),
    ['2', '1', '1', '1'],
  )
  assert.match(rival?.text ?? '', /rival\.example covers 3 search terms/)
  assert.deepEqual(work?.metrics, [
    { label: 'Marked as applied', value: '2' },
    { label: 'Rechecked over HTTP or HTTPS', value: '1' },
    { label: 'Confirmed fixed over HTTP or HTTPS', value: '1' },
  ])
  assert.doesNotMatch(JSON.stringify(edition), /Gartenwelten|other\.example/)
})

await test('typed sections identify their part regardless of heading and only legacy templates fall back to headings', () => {
  assert.deepEqual(
    templateParts([
      { part: 'rankings', heading: 'Meine Suchbegriffe' },
      { part: 'search', heading: 'Backlinks' },
      { heading: 'Rankings' },
      { heading: 'Backlinks', part: null },
      { part: 'rankings', heading: 'Duplikat' },
    ]),
    ['keywords', 'googleSearch'],
  )
  assert.deepEqual(
    templateParts([
      { heading: 'Backlinks' },
      { heading: 'Eigene Notiz' },
      { heading: 'Completed work', part: null },
    ]),
    ['backlinks', 'work'],
  )
  const days = dates('2026-10-25', 37)
  const visits = { visitors: 2, visits: 3, views: 5, bounce: 40, duration: 20 }
  const window = { from: '2026-10-25', to: '2026-11-30' }
  const edition = sharedReports.composeEdition(
    base([
      { part: 'rankings', heading: 'Keyword-Fortschritt' },
      { part: 'visitors', heading: 'Besuche im Zeitraum' },
      { part: 'vitals', heading: 'Ladegeschwindigkeit' },
      { part: 'search', heading: 'Organische Klicks' },
      { part: 'audit', heading: 'Technik-Check' },
      { part: 'backlinks', heading: 'Verlinkungen' },
      { heading: 'Backlinks' },
    ]),
    stored(
      {
        ...ranked,
        ...connection('googleSearch', 'gsc', '2026-12-01', {
          ...searchReport(
            window.from,
            window.to,
            days.map((date) => ({ date, clicks: 4, impressions: 40, position: 3 })),
          ),
        }),
        monitoring: {
          ...connection('monitoring', 'umami', '2026-12-01', {
            kind: 'traffic',
            current: { period: window, values: visits, days: days.map((date) => ({ date, ...visits })) },
            previous: null,
            live: null,
            vitals: null,
            groups: {},
            groupMetric: 'views',
          })['monitoring'],
          vitals: {
            fetchedAt: Date.parse('2026-12-01'),
            period,
            vitals: { lcp: 1200, inp: 90, cls: 0.05, count: 10 },
          },
        },
      },
      {
        latest: {
          checkedAt: Date.parse('2026-11-15T10:00:00Z'),
          pagesChecked: 5,
          findingCount: 1,
          warningCount: 0,
          coverage: 'complete',
          nextAction: 'repeat_audit',
        },
      },
    ),
  )
  assert.ok(edition)
  assert.deepEqual(
    edition.body.sections.map((s) => s.part),
    ['rankings', 'visitors', 'vitals', 'search', 'audit', 'backlinks'],
  )
  const [rankings, visitors, vitals, search, audit, backlinks] = edition.body.sections
  assert.equal(rankings?.metrics?.[0]?.value, '12')
  assert.equal(visitors?.metrics?.[0]?.value, '90')
  assert.equal(vitals?.metrics?.[0]?.value, '1,2 s')
  assert.equal(search?.metrics?.[0]?.value, '120')
  assert.equal(audit?.metrics?.[1]?.value, '5')
  assert.equal(backlinks?.text, 'Für diesen Zeitraum liegen keine gespeicherten Daten vor.')
  assert.equal(ReportSectionPart.options.length, 9)
})

await test('query, page and channel changes require the comparison used for the figures', () => {
  const before = { from: '2026-10-02', to: '2026-10-31' }
  const current = { clicks: 0, impressions: 10, position: 2 }
  const previous = { ...current, clicks: 2 }
  const row = { name: 'garden', ...current, previous }
  const traffic = { visitors: null, visits: 6, views: 10, bounce: null, duration: null }
  const { site, readings } = stored({
    ...connection('googleSearch', 'gsc', '2026-12-01', {
      kind: 'search',
      current: { period, values: current, days: [] },
      previous: { period: before, values: previous, days: [{ date: before.to, ...previous }] },
      groups: { query: [row], page: [row] },
      partial: false,
    }),
    ...connection('monitoring', 'tracking', '2026-12-01', {
      kind: 'traffic',
      current: { period, values: traffic, days: [] },
      previous: { period: before, values: { ...traffic, visits: 3 }, days: [] },
      groups: { channel: [{ name: 'Direct', value: 6, before: 3, share: 100 }] },
      groupMetric: 'visits',
      live: null,
      vitals: null,
    }),
  })
  const changes = (compare: Parameters<typeof buildChapters>[5]) => {
    const chapters = buildChapters(site, readings, 'en', 'full', 'seo', compare)
    return ['search', 'searchPages', 'visitors'].map((key) =>
      chapters.find((c) => c.chapter === key)?.section.table?.rows[0]?.at(-1),
    )
  }
  assert.deepEqual(changes('previous'), ['-100%', '-100%', '+100%'])
  assert.deepEqual(changes('none'), ['–', '–', '–'])
  const lastDay = { from: before.to, to: before.to }
  const short = buildChapters(site, readings, 'en', 'full', 'seo', lastDay)
  const search = short.find((c) => c.chapter === 'search')?.section
  assert.equal(search?.metrics?.find((m) => m.label === 'Clicks')?.previous, '2')
  assert.deepEqual(changes(lastDay), ['\u2013', '\u2013', '\u2013'])
  assert.deepEqual(changes('year'), ['–', '–', '–'])
  assert.deepEqual(changes({ ...before, from: '2026-10-01' }), ['–', '–', '–'])
})

await test('a visit series leaves gaps and switches to page views only for a whole period', () => {
  const chart = (visits: (number | null)[]) => {
    const days = dates(period.from, visits.length).map((date, i) => ({
      date,
      visitors: null,
      visits: visits[i] ?? null,
      views: 20,
      bounce: null,
      duration: null,
    }))
    const { site, readings } = stored(
      connection('monitoring', 'tracking', '2026-12-01', {
        kind: 'traffic',
        groups: {},
        groupMetric: 'views',
        live: null,
        vitals: null,
        previous: null,
        current: {
          period,
          days,
          values: { visitors: null, visits: null, views: 600, bounce: null, duration: null },
        },
      }),
    )
    return buildChapters(
      site,
      { ...readings, window: { from: period.from, to: days.at(-1)!.date } },
      'en',
      'full',
      'seo',
    ).find((c) => c.chapter === 'visitors')?.section.chart?.series[0]
  }
  assert.deepEqual(chart([0, null, 3]), { name: 'Visits', values: [0, null, 3] })
  assert.deepEqual(chart([null, null, null]), { name: 'Page views', values: [20, 20, 20] })
})

await test('a short last bucket and a missing day do not reduce daily clicks', () => {
  const window = { from: '2026-10-01', to: '2026-10-31' }
  const days = dates(window.from, 31)
    .filter((_, i) => i !== 3)
    .map((date) => ({ date, clicks: 7, impressions: 20, position: 1 }))
  const { site, readings } = stored(
    connection('googleSearch', 'gsc', '2026-11-02', searchReport(window.from, window.to, days)),
  )
  const search = buildChapters(site, { ...readings, window }, 'en', 'full', 'seo').find(
    (c) => c.chapter === 'search',
  )
  assert.deepEqual(search?.section.chart?.series[0], {
    name: 'Clicks per day',
    values: Array(16).fill(7),
  })
})
