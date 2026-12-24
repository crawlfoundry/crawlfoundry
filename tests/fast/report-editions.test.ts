import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  ReportSectionPart,
  ScheduleCommand,
  templateParts,
} from '@crawlfoundry/contracts/shared-reports'
import { sharedReports } from '@crawlfoundry/core'

const base = {
  delivery: randomUUID(),
  cadence: 'monthly',
  domain: 'garten.example',
  title: 'Overview',
  language: 'de',
  layout: null,
  intro: 'Monatsbericht',
  period: { from: '2026-11-01', to: '2026-11-30' },
  measurements: [],
  audit: null,
} as const

await test('an edition without stored data stays empty', () => {
  assert.equal(sharedReports.composeEdition({ ...base, measurements: [] }), null)
})

await test('a monthly edition compares the previous calendar month and notes gaps', () => {
  const day = (date: string) => ({ date, clicks: 5, impressions: 100, position: 4 })
  const days = [
    ...Array.from({ length: 31 }, (_, i) => day('2026-10-' + String(i + 1).padStart(2, '0'))),
    ...Array.from({ length: 28 }, (_, i) => day('2026-11-' + String(i + 1).padStart(2, '0'))),
  ]
  const edition = sharedReports.composeEdition({
    ...base,
    measurements: [
      {
        feature: 'googleSearch',
        fetchedAt: Date.parse('2026-12-03'),
        kind: 'search',
        measuredThrough: null,
        currentTo: '2026-11-28',
        days,
      },
    ],
    audit: {
      checkedAt: Date.parse('2026-11-20T10:00:00Z'),
      pagesChecked: 12,
      findingCount: 3,
      warningCount: 1,
      coverage: 'complete',
      nextAction: 'review_findings',
    },
  })
  assert.ok(edition)
  assert.equal(edition.title, 'Overview · November 2026')
  const [audit, search] = edition.body.sections
  assert.equal(audit?.date, '2026-11-20')
  assert.match(audit?.text ?? '', /2 Fehler und eine Warnung/)
  const clicks = search?.metrics?.find((metric) => metric.label === 'Klicks')
  // An incomplete month has no comparison and says which days are missing.
  assert.deepEqual(clicks, { label: 'Klicks', value: '140' })
  assert.match(search?.text ?? '', /28 von 30 Tagen/)
  assert.equal(search?.date, '2026-11-30')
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

const input = { ...base, measurements: [] }
const parts = {
  modules: [
    'keywords',
    'monitoring',
    'googleSearch',
    'competition',
    'backlinks',
    'visibility',
    'reports',
  ],
  template: [] as string[],
  keywords: null,
  competition: null,
  backlinks: null,
  visibility: null,
  work: [],
  impact: [],
  vitals: null,
} satisfies Parameters<typeof sharedReports.composeEdition>[1]
const ranked = {
  tracked: 12,
  unconfirmed: 0,
  measured: 10,
  top: 4,
  from: Date.parse('2026-11-03T08:00:00Z'),
  to: Date.parse('2026-11-24T08:00:00Z'),
}

await test('an edition follows the template sections and notes missing data', () => {
  const edition = sharedReports.composeEdition(input, {
    ...parts,
    // Headings match in either language. A manual section cannot be refreshed.
    template: ['Backlinks', 'Eigene Notiz', 'Rankings', 'Completed work', 'Rankings'],
    keywords: ranked,
  })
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
    { label: 'Top 10', value: '4' },
  ])
  assert.match(rankings?.text ?? '', /Für 10 von 12 beobachteten Keywords .* Bei 4 Keywords/)
  assert.equal(rankings?.date, '2026-11-24')
})

await test('a switched-off module drops its section and hints alone stay empty', () => {
  const off = { ...parts, modules: parts.modules.filter((m) => m !== 'keywords') }
  const template = ['Rankings', 'Wettbewerbsanalyse', 'Backlinks']
  const withLinks = sharedReports.composeEdition(input, {
    ...off,
    template,
    keywords: ranked,
    backlinks: { date: '2026-11-20', partial: true, domains: 3, active: 5, recent: 2, lost: 1 },
  })
  // Competition also needs the keyword module.
  assert.deepEqual(
    withLinks?.body.sections.map((s) => [s.heading, s.metrics?.map((m) => m.value)]),
    [['Backlinks', ['3', '5', '2', '1']]],
  )
  assert.match(withLinks?.body.sections[0]?.text ?? '', /nur einen Teil der Backlinks/)
  assert.equal(sharedReports.composeEdition(input, { ...parts, template, keywords: null }), null)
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
    decision: 'applied' as const,
    decidedAt: Date.parse(decidedAt),
    before: evidence('baseline', '2026-10-28'),
    after,
  })
  const edition = sharedReports.composeEdition(
    { ...input, language: 'en' as const },
    {
      ...parts,
      template: ['AI visibility', 'Wettbewerbsanalyse', 'Erledigte Arbeiten'],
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
      competition: {
        domain: 'rival.example',
        market: 'DE',
        language: 'de',
        count: 3,
        shown: 3,
        total: 3,
        shared: 2,
        ahead: 1,
        behind: 1,
        onlyRival: 1,
        from: Date.parse('2026-11-10'),
        to: Date.parse('2026-11-12'),
      },
      visibility: {
        total: 2,
        domain: 'garten.example',
        answers: [
          {
            observedAt: Date.parse('2026-11-08'),
            response: 'Gartenwelt is good.',
            brand: 'Gartenwelt',
            citations: [],
          },
          {
            observedAt: Date.parse('2026-11-09'),
            response: 'Try Gartenwelten.',
            brand: 'Gartenwelt',
            citations: ['https://shop.garten.example/rosen'],
          },
        ],
      },
    },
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
  assert.doesNotMatch(JSON.stringify(edition), /rosen|Gartenwelten|other\.example/)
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
  const day = (date: string) => ({ date, clicks: 4, impressions: 40, position: 3 })
  const visitDay = (date: string) => ({
    date,
    visitors: 2,
    visits: 3,
    views: 5,
    bounce: 40,
    duration: 20,
  })
  const november = Array.from({ length: 30 }, (_, i) => day('2026-11-' + String(i + 1).padStart(2, '0')))
  const visitDays = Array.from({ length: 30 }, (_, i) =>
    visitDay('2026-11-' + String(i + 1).padStart(2, '0')),
  )
  const edition = sharedReports.composeEdition(
    {
      ...base,
      audit: {
        checkedAt: Date.parse('2026-11-15T10:00:00Z'),
        pagesChecked: 5,
        findingCount: 1,
        warningCount: 0,
        coverage: 'complete',
        nextAction: 'repeat_audit',
      },
      measurements: [
        {
          feature: 'monitoring',
          fetchedAt: Date.parse('2026-12-01'),
          kind: 'traffic',
          measuredThrough: null,
          currentTo: '2026-11-30',
          days: visitDays,
        },
        {
          feature: 'googleSearch',
          fetchedAt: Date.parse('2026-12-01'),
          kind: 'search',
          measuredThrough: null,
          currentTo: '2026-11-30',
          days: november,
        },
      ],
    },
    {
      ...parts,
      template: [
        { part: 'rankings', heading: 'Keyword-Fortschritt' },
        { part: 'visitors', heading: 'Besuche im Zeitraum' },
        { part: 'vitals', heading: 'Ladegeschwindigkeit' },
        { part: 'search', heading: 'Organische Klicks' },
        { part: 'audit', heading: 'Technik-Check' },
        { part: 'backlinks', heading: 'Verlinkungen' },
        { heading: 'Backlinks' },
      ],
      keywords: ranked,
      vitals: {
        fetchedAt: Date.parse('2026-12-01'),
        period: { from: '2026-11-01', to: '2026-11-30' },
        vitals: { lcp: 1200, inp: 90, cls: 0.05, count: 10 },
      },
    },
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
  assert.equal(audit?.metrics?.[0]?.value, '5')
  assert.equal(backlinks?.text, 'Für diesen Zeitraum liegen keine gespeicherten Daten vor.')
  assert.equal(ReportSectionPart.options.length, 9)
})
