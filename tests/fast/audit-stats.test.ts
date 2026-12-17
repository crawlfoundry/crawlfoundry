import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { AuditStatsQuery, RunStats, errorRules, runHealth } from '@crawlfoundry/contracts/audit-stats'

const migration = new URL('../../packages/database/migrations/audit_run_stats.sql', import.meta.url)

await test('the stored error count uses exactly the rules rated as errors', async () => {
  const sql = await readFile(migration, 'utf8')
  const match = /'errors',count\(\*\) FILTER\(WHERE issues && ARRAY\[([^\]]+)\]\)/.exec(sql)
  assert.ok(match?.[1])
  // Rule set 9 recounts the errors from data.error_rules(), the shared list of all error rules.
  const nine = await readFile(new URL('rule_set_nine.sql', migration), 'utf8')
  const list = /FUNCTION data\.error_rules\(\)[\s\S]*?ARRAY\[([^\]]+)\]/.exec(nine)?.[1] ?? ''
  const stored = [...list.matchAll(/'([a-z_0-9]+)'/g)].map((m) => m[1])
  assert.deepEqual(stored.sort(), [...errorRules].sort())
  assert.match(nine, /'errors',count\(\*\) FILTER\(WHERE p\.issues && e\)/)
})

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

const stats = {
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

await test('stored run figures stay compact and strict', () => {
  assert.ok(RunStats.safeParse(stats).success)
  assert.ok(RunStats.safeParse({ ...stats, size: null }).success)
  assert.ok(
    RunStats.safeParse({
      ...stats,
      size: { measured: 10, under50: 5, under100: 2, under250: 1, under500: 1, large: 1, median: 40000 },
    }).success,
  )
  assert.equal(RunStats.safeParse({ ...stats, version: 2 }).success, false)
  assert.equal(RunStats.safeParse({ ...stats, html: '<p>' }).success, false)
  assert.equal(RunStats.safeParse({ ...stats, rules: { 'Bad Key': 1 } }).success, false)
  assert.equal(
    RunStats.safeParse({ ...stats, structure: { ...stats.structure, density: 101 } }).success,
    false,
  )
  assert.ok(JSON.stringify(stats).length < 16384)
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
