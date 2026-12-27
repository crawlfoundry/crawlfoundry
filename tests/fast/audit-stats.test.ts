import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  AuditStatsQuery,
  comparedFindings,
  healthBreak,
  chartBounds,
  RunStats,
  runHealth,
} from '@crawlfoundry/contracts/audit-stats'

await test('the health score weighs error pages and pages with any finding, 100 only without findings', () => {
  assert.equal(runHealth(null), null)
  assert.equal(runHealth({ checked: 0, errors: 0 }), null)
  assert.equal(runHealth({ checked: 10, errors: 0, affected: 0 }), 100)
  assert.equal(runHealth({ checked: 1000, errors: 1, affected: 1 }), 99)
  assert.equal(runHealth({ checked: 4, errors: 1, affected: 1 }), 35)
  assert.equal(runHealth({ checked: 3, errors: 3, affected: 3 }), 0)
  // Warnings and notices on every page cost 30 points, a single page a few.
  assert.equal(runHealth({ checked: 179, errors: 0, affected: 179 }), 70)
  assert.equal(runHealth({ checked: 179, errors: 0, affected: 60 }), 78)
  assert.equal(runHealth({ checked: 100, errors: 0, affected: 1 }), 97)
  // Readers without the affected count fall back to the error pages.
  assert.equal(runHealth({ checked: 10, errors: 0 }), 100)
  assert.equal(runHealth({ checked: 4, errors: 1 }), 35)
})

await test('notices carry less weight and excess warnings stop at the affected page count', () => {
  const run = { checked: 100, errors: 5, affected: 60 }
  assert.equal(runHealth(run), 53)
  assert.equal(runHealth({ ...run, levels: undefined }), 53)
  assert.equal(runHealth({ ...run, levels: { error: 5, warning: 5, notice: 50 } }), 62)
  assert.equal(runHealth({ ...run, levels: { error: 5, warning: 50, notice: 5 } }), 53)
  assert.equal(runHealth({ ...run, levels: { error: 5, warning: 999, notice: 0 } }), 53)
  assert.equal(runHealth({ ...run, checked: 0 }), null)
})

const legacy = {
  version: 1,
  checked: 5000,
  http: { ok: 4900, redirect: 50, clientError: 40, serverError: 10, unknown: 0 },
  errors: 60,
  affected: 800,
  rules: { title_missing: 10, http_error: 50 },
  indexable: 4800,
  noindex: 100,
  canonical: { self: 4500, other: 300, none: 150, problem: 50, unmeasured: 0 },
  hreflang: { with: 1000, problems: 20, without: 4000 },
  markup: { measured: 4900, with: 3000, attention: 40 },
  sitemap: { listed: 4500, outside: 500 },
  links: { noSources: 10, oneSource: 200, noContent: 300, weak: 400 },
  depth: {
    zero: 1,
    one: 40,
    two: 900,
    three: 3000,
    fourFive: 1000,
    sixPlus: 50,
    unreachable: 9,
    median: 3,
    p90: 4,
    max: 8,
  },
  structure: { hierarchy: 79, distribution: 96, density: 94 },
}

await test('older runs still parse without charts, levels or page sizes', () => {
  assert.deepEqual(RunStats.parse(legacy), legacy)
  assert.ok(RunStats.safeParse({ ...legacy, size: null }).success)
  assert.ok(
    RunStats.safeParse({
      ...legacy,
      size: { measured: 10, under50: 5, under100: 2, under250: 1, under500: 1, large: 1, median: 40000 },
    }).success,
  )
  assert.equal(RunStats.safeParse({ ...legacy, version: 2 }).success, false)
  assert.equal(RunStats.safeParse({ ...legacy, html: '<p>' }).success, false)
  assert.equal(RunStats.safeParse({ ...legacy, rules: { 'Bad Key': 1 } }).success, false)
  assert.equal(
    RunStats.safeParse({ ...legacy, structure: { ...legacy.structure, density: 101 } }).success,
    false,
  )
})

await test('stored run figures accept compact buckets, link totals, levels and types only', () => {
  const stats = {
    ...legacy,
    size: null,
    sitemap: null,
    links: null,
    depth: null,
    structure: null,
    levels: { error: 60, warning: 200, notice: 540 },
    charts: {
      title: { bounds: chartBounds.title, counts: [0, 100, 500, 2000, 1500, 500, 400] },
      description: null,
      words: null,
      outgoing: null,
      elapsed: { bounds: chartBounds.elapsed, counts: [4000, 500, 250, 150, 50, 50] },
      bytes: null,
    },
    linkTotals: {
      all: 900,
      content: 300,
      navigation: 500,
      footer: 100,
      nofollow: 4,
      redirect: 12,
      broken: 3,
    },
    structuredTypes: {
      Product: { pages: 12, occurrences: 30 },
      Article: { pages: 3, occurrences: null },
    },
  }
  assert.deepEqual(RunStats.parse(stats), stats)
  const bad = (patch: object) => assert.equal(RunStats.safeParse({ ...stats, ...patch }).success, false)
  bad({ charts: { ...stats.charts, title: { bounds: [5, 1], counts: [0, 0, 0] } } })
  bad({ charts: { ...stats.charts, title: { bounds: [1, 5], counts: [0, 0] } } })
  bad({ structuredTypes: { 'https://evil': { pages: 1, occurrences: 1 } } })
  bad({ linkTotals: { ...stats.linkTotals, all: -1 } })
  bad({ levels: { ...stats.levels, notice: -1 } })
  bad({ charts: { ...stats.charts, title: { bounds: [1, 1], counts: [0, 0, 0] } } })
  bad({ charts: { ...stats.charts, title: { ...stats.charts.title, pages: ['/private'] } } })
})

await test('page lists of a comparison are paged and need a known state', () => {
  const before = '00000000-0000-4000-8000-000000000001'
  const after = '00000000-0000-4000-8000-000000000002'
  assert.ok(
    AuditStatsQuery.safeParse({
      part: 'changes',
      before,
      after,
      rule: 'title_missing',
      state: 'fixed',
      page: '2',
    }).success,
  )
  assert.equal(
    AuditStatsQuery.safeParse({ part: 'changes', before, after, rule: 'title_missing', state: 'gone' })
      .success,
    false,
  )
  assert.equal(
    AuditStatsQuery.safeParse({
      part: 'changes',
      before,
      after,
      rule: 'title_missing',
      state: 'new',
      page: '0',
    }).success,
    false,
  )
})

await test('the comparison excludes newly checked rules from changes and sums', () => {
  const old = {
    ruleVersion: 4,
    stats: { rules: { title_missing: 1 } },
    findingCount: 1,
    warningCount: 0,
  }
  const next = {
    ...old,
    ruleVersion: 5,
    stats: { rules: { title_missing: 1, title_short: 2 } },
    findingCount: 3,
    warningCount: 2,
  }
  const pair = comparedFindings(old, next)
  assert.equal(pair.keep('title_short'), false)
  assert.deepEqual(pair.after, pair.before)
  assert.equal(pair.after.asFindings, 1)
})

await test('a change of rule set breaks a health trend even without new findings', () => {
  assert.ok(healthBreak({ ruleVersion: 12 }, { ruleVersion: 13 }))
  assert.equal(healthBreak({ ruleVersion: 13 }, { ruleVersion: 13 }), undefined)
})
