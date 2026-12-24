import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { WorkspaceId, AuditId } from '@crawlfoundry/contracts/access'
import { WorkPackage, SearchWorkPackage } from '@crawlfoundry/contracts/evidence'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import { DocumentId, Report } from '@crawlfoundry/contracts/documents'
import { ReportSectionPart, reportText } from '@crawlfoundry/contracts/shared-reports'
import { SourceState } from '@crawlfoundry/contracts/sources'
import { Comparison, Library } from '@crawlfoundry/contracts/keywords'
import { Visibility } from '@crawlfoundry/contracts/visibility'
import { reportParts, reportPeriod, reportSections } from '../../apps/web/src/reports-data.ts'
import { measuredPeriod, dayCoverage } from '../../apps/web/src/reports-period.ts'
import {
  TrafficReport,
  GoogleReport,
  reportSpans,
  periodWindow,
} from '@crawlfoundry/contracts/monitoring'

const workspaceId = WorkspaceId.parse(randomUUID())
const domain = 'garden.example'
const readAt = Date.parse('2026-03-08T23:59:59Z')
const latest: AuditSummary = {
  auditId: AuditId.parse(randomUUID()),
  workspaceId,
  domain,
  revision: 1,
  source: 'http',
  checkedAt: Date.parse('2026-03-03T00:00:00Z'),
  pageLimit: 25,
  pagesChecked: 25,
  findingCount: 3,
  warningCount: 2,
  coverage: 'partial',
  nextAction: 'review_findings',
}
const site = { workspaceId, domain, latest }
const current = { from: '2026-03-05', to: '2026-03-07' }
const previous = { from: '2026-03-02', to: '2026-03-04' }
function source(partial = false, before = previous) {
  return SourceState.parse({
    workspaceId,
    feature: 'googleSearch',
    canManage: true,
    providers: ['gsc'],
    install: null,
    source: {
      id: randomUUID(),
      provider: 'gsc',
      target: 'private-property',
      label: 'private-name',
      restored: false,
      createdAt: readAt,
      attemptedAt: readAt,
      fetchedAt: readAt,
      receivedAt: null,
      loading: false,
      failure: null,
      snapshot: {
        kind: 'search',
        partial,
        current: { period: current, days: [], values: { clicks: 0, impressions: 80, position: null } },
        previous: { period: before, days: [], values: { clicks: 5, impressions: 100, position: 9 } },
        groups: {
          query: [{ name: 'private-query', clicks: 0, impressions: 10, position: 1, previous: null }],
        },
      },
    },
  })
}

await test('report excludes sample audits, foreign workspaces, unrelated domains and inactive sources', () => {
  const data = { readAt, googleSearch: source() }
  assert.deepEqual(reportParts({ ...site, latest: { ...latest, source: 'sample' } }, data, 'de', ''), [])
  assert.deepEqual(reportParts({ ...site, domain: 'other.example' }, data, 'de', ''), [])
  assert.deepEqual(
    reportParts(
      { ...site, workspaceId: WorkspaceId.parse(randomUUID()), modules: ['googleSearch'] },
      data,
      'de',
      '',
    ),
    [],
  )
  assert.equal(reportPeriod([]), undefined)
})

await test('reports preserve measured zero, omit unavailable values and keep source periods distinct from retrieval dates', () => {
  const parts = reportParts(
    { ...site, modules: ['googleSearch'] },
    { readAt, googleSearch: source() },
    'de',
    '',
  )
  assert.deepEqual(
    parts.map((item) => item.key),
    ['audit', 'googleSearch'],
  )
  const body = Report.parse({
    kind: 'report',
    language: 'de',
    intro: domain,
    period: reportPeriod(parts),
    sections: parts.map((part) => part.section),
  })
  assert.deepEqual(body.period, { from: '2026-03-03', to: current.to })
  const [audit, google] = body.sections
  assert.ok(audit && google)
  assert.match(audit.text, /einen Fehler und 2 Warnungen/)
  assert.match(audit.text, /nur einen Teil/)
  assert.match(audit.text, /isolierten Netzwerk/)
  assert.equal(google.date, '2026-03-08')
  assert.match(google.source, /Google Search Console/)
  assert.deepEqual(google.metrics?.[0], {
    label: 'Klicks',
    value: '0',
    previous: '5',
    change: '-100\u00a0%',
  })
  assert.doesNotMatch(JSON.stringify(google), /Position/)
  const shared = reportSections(parts, body.period, 'de').map(({ heading, text, date, metrics }) => ({
    heading,
    text,
    date,
    metrics,
  }))
  assert.match(shared[1]?.text ?? '', /Messzeitraum 5\. März 2026 bis 7\. März 2026/)
  assert.doesNotMatch(JSON.stringify(shared), /Google Search Console|private-/)
  assert.doesNotMatch(JSON.stringify(body), /private-|undefined|null|NaN/)
})

await test('isolated audits keep the transport label internal and explain the scope in customer text', () => {
  const section = (origin: string | null, source: AuditSummary['source'] = 'http') =>
    reportParts({ ...site, origin, latest: { ...latest, source } }, { readAt }, 'en', '')[0]?.section
  assert.equal(section('https://garden.example')?.source, 'Isolated HTTPS lab')
  assert.equal(section('http://garden.example')?.source, 'Isolated HTTP preview')
  assert.equal(section(null)?.source, 'HTML on the isolated network')
  assert.match(section(null, 'export')?.text ?? '', /HTML export/)
  assert.match(section('https://garden.example')?.text ?? '', /isolated network/)
  const published = (source: 'rendered' | 'http', renderFallback?: true) =>
    reportParts(
      {
        ...site,
        origin: null,
        latest: { ...latest, source, publicHttps: true, ...(renderFallback && { renderFallback }) },
      },
      { readAt },
      'en',
      '',
    )[0]?.section
  const rendered = published('rendered')
  assert.equal(rendered?.source, 'HTTPS with JavaScript')
  assert.match(rendered?.text ?? '', /running JavaScript in isolation/)
  const fallback = published('http', true)
  assert.equal(fallback?.source, 'HTTPS · HTML only after rendering failed')
  assert.match(fallback?.text ?? '', /original HTML/)
  const live = published('http')
  assert.equal(live?.source, 'Public site over HTTPS')
  assert.match(live?.text ?? '', /public HTML served over HTTPS/)
  assert.doesNotMatch(live?.text ?? '', /isolated network/)
})

await test('host totals fetched directly remain comparable even when result lists are capped', () => {
  const googleSearch = source(true)
  const snapshot = googleSearch.source?.snapshot
  assert.ok(snapshot?.kind === 'search')
  snapshot.totals = 'direct'
  const [part] = reportParts(
    { ...site, latest: null, modules: ['googleSearch'] },
    { readAt, googleSearch },
    'en',
    '',
  )
  assert.equal(part?.section.metrics?.[0]?.previous, '5')
  assert.doesNotMatch(part?.section.text ?? '', /preliminary|incomplete/)
})

await test('a partial reading, overlapping dates or a different window length suppresses the baseline', () => {
  for (const googleSearch of [
    source(true),
    source(false, current),
    source(false, { ...previous, from: '2026-03-01' }),
  ]) {
    const [part] = reportParts(
      { ...site, latest: null, modules: ['googleSearch'] },
      { readAt, googleSearch },
      'en',
      '',
    )
    assert.ok(part)
    assert.deepEqual(part.section.metrics?.[0], { label: 'Clicks', value: '0' })
    assert.doesNotMatch(JSON.stringify(part.section), /previous|Compared with|change/)
  }
})

await test('tracking totals come from the full library and AI counts only the last answer per model and prompt', () => {
  const keywords = Library.parse({
    workspaceId,
    revision: 1,
    total: 42,
    tracked: 42,
    withMetrics: 25,
    withSerp: 32,
    positionPeriod: { from: readAt - 86400000 * 10, to: readAt - 86400000 },
    topTen: 7,
    unconfirmed: 3,
    lists: [],
    items: [],
    page: 1,
    costCents: 0,
  })
  const base = {
    origin: 'api',
    prompt: DocumentId.parse(randomUUID()),
    model: 'Example',
    cited: false,
    citations: 0,
    sources: 0,
    followUps: 0,
  }
  const visibility = Visibility.parse({
    workspaceId,
    total: 1,
    questions: [],
    observationsTotal: 3,
    observations: [
      { ...base, id: randomUUID(), observedAt: readAt - 1000, mentioned: true },
      { ...base, id: randomUUID(), observedAt: readAt, mentioned: false },
    ],
  })
  const [rankings, ai] = reportParts(
    { ...site, latest: null, modules: ['keywords', 'visibility'] },
    { readAt, keywords, visibility },
    'en',
    '',
  )
  assert.ok(rankings && ai)
  assert.match(rankings.section.text, /32 of 42 tracked keywords/)
  assert.match(rankings.section.text, /top ten organic results for 7/)
  assert.match(rankings.section.text, /3 keywords were missing from the last measurement/)
  assert.deepEqual(rankings.period, { from: '2026-02-26', to: '2026-03-07' })
  assert.equal(rankings.section.date, '2026-03-07')
  assert.deepEqual(
    reportParts(
      { ...site, latest: null, modules: ['keywords'] },
      { readAt, span: '7', keywords },
      'en',
      '',
    ),
    [],
  )
  assert.match(ai.section.text, /One answer was analysed. 0 answers mention the brand/)
  assert.match(ai.section.text, /latest 2 of 3/)
  assert.doesNotMatch(JSON.stringify(ai), /Example/)

  // Answers of the apps are no part of the figures while another origin has more.
  const mixed = Visibility.parse({
    ...visibility,
    observations: [
      ...visibility.observations,
      { ...base, id: randomUUID(), origin: 'app', model: 'App', observedAt: readAt, mentioned: true },
    ],
  })
  const [alone] = reportParts(
    { ...site, latest: null, modules: ['visibility'] },
    { readAt, visibility: mixed },
    'en',
    '',
  )
  assert.match(alone?.section.text ?? '', /One answer was analysed. 0 answers mention the brand/)
  assert.doesNotMatch(alone?.section.text ?? '', /latest \d+ of/)
  assert.ok(alone?.section.source.includes(reportText('en')('rpOriginApi')))
})

await test('all header periods clip audit events at inclusive UTC boundaries but preserve source cutoffs', () => {
  for (const end of ['2024-02-29', '2026-01-01', '2026-03-31']) {
    const now = Date.parse(end + 'T23:59:59Z')
    for (const span of reportSpans) {
      const start = Date.parse(periodWindow(span, now).current.from)
      const parts = (checkedAt: number) =>
        reportParts(
          { ...site, latest: { ...latest, checkedAt }, modules: ['googleSearch'] },
          { readAt: now, span: `${span}`, googleSearch: source() },
          'en',
          '',
        )
      assert.deepEqual(
        parts(start - 1).map((part) => part.key),
        ['googleSearch'],
      )
      assert.deepEqual(
        parts(start).map((part) => part.key),
        ['audit', 'googleSearch'],
      )
      assert.deepEqual(parts(start)[1]?.period, current)
    }
  }
})

const totals = { visitors: 5, visits: 8, views: 42, bounce: 40, duration: 31 }
const traffic = TrafficReport.parse({
  kind: 'traffic',
  groups: {},
  groupMetric: 'views',
  live: null,
  vitals: { lcp: 1340, inp: 110, cls: 0.02, count: 19 },
  previous: {
    period: previous,
    values: totals,
    days: [
      { date: '2026-03-02', ...totals },
      { date: '2026-03-03', ...totals },
      { date: '2026-03-04', ...totals },
    ],
  },
  current: {
    period: current,
    values: totals,
    days: [
      { date: '2026-03-05', visitors: 3, visits: 3, views: 11, bounce: 10, duration: 120 },
      { date: '2026-03-06', visitors: 1, visits: 1, views: 4, bounce: 70, duration: 60 },
      { date: '2026-03-07', visitors: 2, visits: 4, views: 27, bounce: null, duration: null },
    ],
  },
})
await test('report readiness counts distinct days and excludes readings retained during a Google account change', () => {
  const first = traffic.current.days[0]
  assert.ok(first)
  assert.deepEqual(dayCoverage(current, traffic), { available: 3, total: 3 })
  assert.deepEqual(
    dayCoverage(current, { ...traffic, current: { ...traffic.current, days: [first, first] } }),
    { available: 0, total: 3 },
  )
  assert.deepEqual(dayCoverage({ from: '2026-03-04', to: '2026-03-06' }, traffic), {
    available: 3,
    total: 3,
  })
  const state = source()
  assert.ok(state.source)
  state.source.createdAt = readAt + 1
  const parts = reportParts(
    { ...site, latest: null, modules: ['googleSearch'] },
    { readAt, googleSearch: state },
    'de',
    '',
  )
  assert.deepEqual(parts, [])
})

await test('a tracker must have a first signal before its empty snapshot counts as a measured zero', () => {
  const snapshot = {
    ...traffic,
    current: {
      ...traffic.current,
      values: { views: 0, visitors: 0, visits: 0, bounce: null, duration: null },
    },
  }
  const data = source()
  const readings = (receivedAt: number | null) => {
    const monitoring = SourceState.parse({
      ...data,
      feature: 'monitoring',
      providers: ['tracking'],
      source: { ...data.source, provider: 'tracking', snapshot, receivedAt },
    })
    return reportParts(
      { ...site, latest: null, modules: ['monitoring'] },
      { readAt, monitoring },
      'en',
      'Tracking',
    )
  }
  assert.deepEqual(readings(null), [])
  assert.deepEqual(readings(readAt + 1), [])
  assert.equal(readings(readAt - 1)[0]?.section.metrics?.find((m) => m.label === 'Visitors')?.value, '0')
})

await test('new tracking clips totals, vitals and coverage to its actual first day', () => {
  const snapshot = {
    ...traffic,
    previous: null,
    current: { ...traffic.current, availableFrom: '2026-03-06' },
  }
  const actual = { from: '2026-03-06', to: current.to }
  assert.deepEqual(measuredPeriod(snapshot)?.period, actual)
  assert.deepEqual(measuredPeriod(snapshot, actual)?.values, totals)
  assert.equal(measuredPeriod(snapshot, current), undefined)
  assert.deepEqual(dayCoverage(current, snapshot), { available: 2, total: 3 })
  const base = source()
  const monitoring = SourceState.parse({
    ...base,
    feature: 'monitoring',
    providers: ['tracking'],
    source: { ...base.source, provider: 'tracking', snapshot },
  })
  const active = { ...site, latest: null, modules: ['monitoring'] as ['monitoring'] }
  const parts = reportParts(active, { readAt, monitoring }, 'en', 'Tracking')
  assert.deepEqual(
    parts.map((p) => [p.key, p.period]),
    [
      ['monitoring', actual],
      ['vitals', actual],
    ],
  )
  assert.equal(parts[0]?.section.metrics?.find((m) => m.label === 'Visitors')?.value, '5')
  assert.deepEqual(
    reportParts(active, { readAt, monitoring }, 'en', 'Tracking', { period: current }),
    [],
  )
})

await test('a partial prior day cannot become a full day inside another reporting period', () => {
  const snapshot = { ...traffic, measuredThrough: Date.parse('2026-03-07T10:12:34Z') }
  const matched = measuredPeriod(snapshot)
  assert.equal(matched?.through, '10:12')
  assert.deepEqual(matched?.before, totals)
  assert.deepEqual(measuredPeriod(snapshot, previous)?.values, totals)
  assert.deepEqual(dayCoverage(previous, snapshot), { available: 2, total: 3 })
  assert.equal(measuredPeriod(snapshot, { from: '2026-03-03', to: '2026-03-06' }), undefined)
  assert.equal(measuredPeriod(snapshot, { from: '2026-03-05', to: '2026-03-06' })?.before, undefined)
  assert.equal(measuredPeriod(snapshot, { from: '2026-03-06', to: '2026-03-07' }), undefined)
  const row = traffic.current.days[0]
  assert.ok(row)
  const empty = { ...row, visits: null, visitors: null, views: null, bounce: null, duration: null }
  const date = { from: row.date, to: row.date }
  assert.deepEqual(dayCoverage(date, { ...traffic, current: { ...traffic.current, days: [empty] } }), {
    available: 0,
    total: 1,
  })
  assert.deepEqual(
    dayCoverage(date, { ...traffic, current: { ...traffic.current, days: [{ ...empty, views: 0 }] } }),
    { available: 1, total: 1 },
  )
})

await test('daily slices use weighted averages, preserve true zeroes and never add unique visitors', () => {
  assert.deepEqual(measuredPeriod(traffic)?.values, totals)
  const period = { from: '2026-03-05', to: '2026-03-06' }
  const values = measuredPeriod(traffic, period)
  assert.deepEqual(values?.values, { visitors: null, visits: 4, views: 15, bounce: 25, duration: 105 })
  assert.deepEqual(values?.previous, { from: '2026-03-03', to: '2026-03-04' })
  assert.equal(values?.before?.views, 84)
  assert.equal(measuredPeriod(traffic, { from: '2026-03-06', to: '2026-03-07' })?.values.duration, null)
  const [first, second] = traffic.current.days
  assert.ok(first && second)
  for (const days of [[first], [first, first], [first, second, second]]) {
    assert.equal(
      measuredPeriod({ ...traffic, current: { ...traffic.current, days } }, period),
      undefined,
    )
  }
  assert.equal(measuredPeriod(traffic, { from: '2025-01-01', to: '2025-01-31' }), undefined)
})

await test('organic search slices weight position by impressions and compare only complete readings', () => {
  const data = GoogleReport.parse({
    kind: 'search',
    partial: false,
    previous: null,
    groups: {},
    current: {
      period: current,
      values: { clicks: 6, impressions: 200, position: 5 },
      days: [
        { date: current.from, clicks: 2, impressions: 25, position: 1 },
        { date: '2026-03-06', clicks: 1, impressions: 75, position: 5 },
        { date: current.to, clicks: 3, impressions: 100, position: 6 },
      ],
    },
  })
  assert.deepEqual(measuredPeriod(data, { from: current.from, to: '2026-03-06' })?.values, {
    clicks: 3,
    impressions: 100,
    ctr: 3,
    position: 4,
  })
  const partial = reportParts(
    { ...site, modules: ['googleSearch'] },
    { readAt, googleSearch: source(true) },
    'en',
    '',
    { changes: true },
  )
  assert.deepEqual(partial, [])
  const parts = reportParts(
    { ...site, modules: ['googleSearch'] },
    { readAt, googleSearch: source() },
    'en',
    '',
    { changes: true },
  )
  assert.deepEqual(
    parts.map((p) => p.key),
    ['googleSearch'],
  )
  assert.ok(parts[0]?.section.metrics?.every((r) => r.previous !== undefined && r.change !== undefined))
})

await test('only full traffic snapshots can carry web vitals, never individual paths', () => {
  const base = source()
  const monitoring = SourceState.parse({
    ...base,
    feature: 'monitoring',
    providers: ['tracking'],
    source: { ...base.source, provider: 'tracking', snapshot: traffic },
  })
  const active = { ...site, latest: null, modules: ['monitoring'] as ['monitoring'] }
  const parts = reportParts(active, { readAt, monitoring }, 'en', 'Tracking')
  assert.deepEqual(
    parts.map((p) => p.key),
    ['monitoring', 'vitals'],
  )
  assert.equal(parts[1]?.section.metrics?.[0]?.value, '1.34 s')
  const excerpt = reportParts(active, { readAt, monitoring }, 'de', 'Tracking', {
    period: { from: current.from, to: '2026-03-06' },
  })
  assert.deepEqual(
    excerpt.map((p) => p.key),
    ['monitoring'],
  )
  assert.doesNotMatch(JSON.stringify(excerpt), /private-|undefined|null|NaN|alpenrad/)
})

await test('completed work freezes only comparable evidence and decisions in the selected UTC window', () => {
  const snapshot = {
    domain,
    source: 'export',
    coverage: 'complete',
    ruleVersion: 3,
    normalization: 1,
    pageLimit: 25,
    criterion: 'rule_passes',
    urlId: randomUUID(),
    rule: 'title_missing',
    severity: 'error',
    path: '/blumen/',
    status: 200,
    from: null,
    requested: null,
    placement: null,
    count: 0,
    excerpt: null,
  }
  const before = {
    state: 'retained',
    evidenceId: randomUUID(),
    auditId: randomUUID(),
    checkedAt: latest.checkedAt,
    expiresAt: readAt + 100000,
    outcome: 'baseline',
    snapshot,
  }
  const after = {
    ...before,
    evidenceId: randomUUID(),
    auditId: randomUUID(),
    checkedAt: readAt,
    outcome: 'fixed',
    snapshot: { ...snapshot, count: 1, excerpt: 'Private text' },
  }
  const task = WorkPackage.parse({
    workspaceId,
    packageId: randomUUID(),
    revision: 2,
    state: 'fixed',
    createdAt: latest.checkedAt,
    before,
    after,
    decision: 'applied',
    decidedAt: Date.parse('2026-03-07T23:59:59Z'),
  })
  const work = (tasks: WorkPackage[], period?: typeof current, changes = false) =>
    reportParts(site, { work: tasks, readAt }, 'en', '', { period, changes }).find(
      (p) => p.key === 'work',
    )
  const complete = work([task])
  assert.deepEqual(complete?.period, { from: '2026-03-07', to: '2026-03-08' })
  const received = { ...latest, source: 'export' as const, auditId: AuditId.parse(before.auditId) }
  const recipient = { ...site, receivedAudits: [received.auditId] }
  const activities = { readAt, work: [task] }
  assert.deepEqual(reportParts({ ...recipient, latest: received }, activities, 'en', ''), [])
  assert.deepEqual(
    reportParts(recipient, activities, 'de', '').map((part) => part.key),
    ['audit'],
  )
  assert.deepEqual(
    complete?.section.metrics?.map((m) => m.value),
    ['1', '1', '1'],
  )
  assert.doesNotMatch(
    JSON.stringify(complete),
    /blumen|private|title_missing|urlId|packageId|workspaceId|evidenceId/i,
  )
  assert.deepEqual(work([task], current)?.section.metrics, [{ label: 'Marked as applied', value: '1' }])
  const last = { from: '2026-03-08', to: '2026-03-08' }
  assert.deepEqual(work([task], last)?.section.metrics, [
    { label: 'Rechecked in HTML export', value: '1' },
    { label: 'Fixed in HTML export', value: '1' },
  ])
  assert.match(complete?.section.text ?? '', /do not confirm/)
  const http = WorkPackage.parse({
    ...task,
    packageId: randomUUID(),
    before: { ...before, snapshot: { ...snapshot, source: 'http' } },
    after: { ...after, snapshot: { ...after.snapshot, source: 'http' } },
  })
  assert.doesNotMatch(work([http])?.section.text ?? '', /HTML export/)
  assert.deepEqual(
    work([task, http], last)?.section.metrics?.map((m) => m.label),
    [
      'Rechecked over HTTP or HTTPS',
      'Confirmed fixed over HTTP or HTTPS',
      'Rechecked in HTML export',
      'Fixed in HTML export',
    ],
  )
  assert.equal(work([task], previous), undefined)
  assert.equal(work([task], undefined, true), undefined)
  for (const entry of [
    { ...task, state: 'expired' },
    { ...task, workspaceId: randomUUID() },
    { ...task, before: { ...before, snapshot: { ...snapshot, domain: 'other.example' } } },
    { ...task, before: { ...before, snapshot: { ...snapshot, source: 'sample' } } },
    { ...task, before: { ...before, snapshot: null } },
    { ...task, after: { state: 'expired', expiresAt: 1, evidenceId: randomUUID() } },
    { ...task, decision: 'declined', state: 'declined', after: null },
  ])
    assert.equal(work([WorkPackage.parse(entry)]), undefined)
  for (const observation of [
    { ...after, outcome: 'not_checked' },
    { ...after, snapshot: null },
    { ...after, snapshot: { ...snapshot, source: 'sample' } },
    { ...after, snapshot: { ...snapshot, domain: 'other.example' } },
    { ...after, auditId: before.auditId },
  ])
    assert.equal(work([WorkPackage.parse({ ...task, after: observation })], last), undefined)
  const pending = WorkPackage.parse({
    ...task,
    state: 'still_present',
    after: { ...after, outcome: 'still_present' },
  })
  assert.deepEqual(
    work([pending], last)?.section.metrics?.map((m) => m.value),
    ['1', '0'],
  )
})

await test('search improvements stay separate from verified technical fixes and never disclose private task evidence', () => {
  const baseline = {
    url: 'https://garden.example/private-landing/',
    query: 'private search',
    span: 7,
    criterion: 'clicks',
    period: { from: '2026-02-22', to: '2026-02-28' },
    values: { clicks: 1, impressions: 8, position: 2 },
    previous: null,
  }
  const before = {
    state: 'retained',
    evidenceId: randomUUID(),
    expiresAt: readAt + 1000,
    checkedAt: latest.checkedAt,
    outcome: 'baseline',
    snapshot: baseline,
  }
  // The seven-day report window ends yesterday, so the recheck lies inside it.
  const after = {
    ...before,
    evidenceId: randomUUID(),
    checkedAt: Date.parse('2026-03-07T23:00:00Z'),
    outcome: 'improved',
    snapshot: {
      ...baseline,
      period: { from: '2026-03-01', to: '2026-03-07' },
      values: { ...baseline.values, clicks: 5 },
    },
  }
  const task = SearchWorkPackage.parse({
    kind: 'search',
    workspaceId,
    packageId: randomUUID(),
    revision: 3,
    state: 'improved',
    createdAt: latest.checkedAt,
    decision: 'applied',
    decidedAt: latest.checkedAt + 1,
    assignment: {
      name: 'Private agent',
      approvedBy: 'Private owner',
      approvedAt: latest.checkedAt,
      mine: true,
    },
    before,
    after,
  })
  const work = (entry: SearchWorkPackage) =>
    reportParts(
      { ...site, latest: null, modules: ['googleSearch'] },
      { readAt, span: '7', work: [entry] },
      'en',
      '',
    )
  const [part] = work(task)
  assert.deepEqual(
    part?.section.metrics?.map((metric) => metric.value),
    ['1', '1', '1', '0', '0'],
  )
  assert.match(part?.section.text ?? '', /cannot confirm a technical fix/)
  assert.doesNotMatch(
    JSON.stringify(part),
    /private|workspaceId|packageId|evidenceId|fixed on the isolated network/i,
  )
  assert.deepEqual(work({ ...task, state: 'expired' }), [])
  assert.deepEqual(work({ ...task, workspaceId: WorkspaceId.parse(randomUUID()) }), [])
  const changed = SearchWorkPackage.parse({
    ...task,
    after: { ...after, snapshot: { ...after.snapshot, query: 'different' } },
  })
  assert.deepEqual(work(changed)[0]?.section.metrics, [{ label: 'Marked as applied', value: '1' }])
})

await test('standard report sections carry fixed part types while legacy and manual sections stay valid without part', () => {
  const legacy = Report.parse({
    kind: 'report',
    period: current,
    intro: domain,
    sections: [{ heading: 'Eigene Notiz', date: current.to, source: 'Manual', text: 'Freitext' }],
  })
  assert.equal(legacy.sections[0]?.part, undefined)
  for (const part of ReportSectionPart.options) {
    const parsed = Report.parse({
      kind: 'report',
      period: current,
      intro: domain,
      sections: [
        { part, heading: 'Eigene Überschrift', date: current.to, source: 'Manual', text: 'Ok' },
      ],
    })
    assert.equal(parsed.sections[0]?.part, part)
  }
  for (const invalid of ['monitoring', 'googleSearch', 'keywords', 'manual', '', null]) {
    assert.equal(
      Report.safeParse({
        kind: 'report',
        period: current,
        intro: domain,
        sections: [
          { part: invalid, heading: 'Section', date: current.to, source: 'Manual', text: 'Text' },
        ],
      }).success,
      false,
    )
  }

  const monitoring = SourceState.parse({
    ...source(),
    feature: 'monitoring',
    providers: ['tracking'],
    source: { ...source().source, provider: 'tracking', snapshot: traffic },
  })
  const keywords = Library.parse({
    workspaceId,
    revision: 1,
    total: 10,
    tracked: 10,
    withMetrics: 10,
    withSerp: 5,
    positionPeriod: { from: Date.parse(current.from), to: Date.parse(current.to) },
    topTen: 2,
    unconfirmed: 0,
    lists: [],
    items: [],
    page: 1,
    costCents: 0,
  })
  const rivalResults = Comparison.parse({
    workspaceId,
    total: 1,
    domains: [domain, 'rival.example'],
    rows: [
      {
        id: randomUUID(),
        phrase: 'garden',
        version: 1,
        tracked: true,
        volume: 10,
        latest: {
          observedAt: Date.parse(current.to + 'T12:00:00Z'),
          depth: 100,
          source: 'manual',
          ranks: [2, 1],
        },
        prior: null,
      },
    ],
    suggestions: [],
  })
  const visibility = Visibility.parse({
    workspaceId,
    total: 1,
    questions: [],
    observationsTotal: 1,
    observations: [
      {
        id: randomUUID(),
        origin: 'api',
        prompt: DocumentId.parse(randomUUID()),
        model: 'Example',
        observedAt: Date.parse(current.to + 'T12:00:00Z'),
        mentioned: true,
        cited: false,
        citations: 0,
        sources: 0,
        followUps: 0,
      },
    ],
  })
  const workTask = WorkPackage.parse({
    workspaceId,
    packageId: randomUUID(),
    revision: 1,
    state: 'open',
    createdAt: latest.checkedAt,
    decision: 'applied',
    decidedAt: Date.parse(current.to + 'T10:00:00Z'),
    before: {
      state: 'retained',
      evidenceId: randomUUID(),
      auditId: randomUUID(),
      checkedAt: latest.checkedAt,
      expiresAt: readAt + 100000,
      outcome: 'baseline',
      snapshot: {
        domain,
        source: 'http',
        coverage: 'complete',
        ruleVersion: 3,
        normalization: 1,
        pageLimit: 25,
        criterion: 'rule_passes',
        urlId: randomUUID(),
        rule: 'title_missing',
        severity: 'error',
        path: '/',
        status: 200,
        from: null,
        requested: null,
        placement: null,
        count: 0,
        excerpt: null,
      },
    },
    after: null,
  })
  const parts = reportParts(
    {
      ...site,
      modules: ['monitoring', 'googleSearch', 'keywords', 'competition', 'backlinks', 'visibility'],
    },
    {
      readAt,
      monitoring,
      googleSearch: source(),
      keywords,
      rival: { domain: 'rival.example', market: 'DE', language: 'de', results: rivalResults },
      links: {
        workspaceId,
        body: {
          kind: 'links',
          domain,
          date: current.to,
          partial: false,
          links: [
            {
              from: 'https://blog.example/post',
              to: 'https://garden.example/',
              anchor: null,
              follow: true,
              first: current.from,
              lost: null,
            },
          ],
        },
      },
      visibility,
      work: [workTask],
    },
    'de',
    'Tracking',
  )
  const sections = reportSections(parts, reportPeriod(parts), 'de')
  assert.deepEqual(
    sections.map((section) => section.part),
    [
      'audit',
      'visitors',
      'vitals',
      'search',
      'work',
      'rankings',
      'competition',
      'backlinks',
      'visibility',
    ],
  )
})
