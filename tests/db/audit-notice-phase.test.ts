import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { AuditStatsQuery, ruleComparable } from '@crawlfoundry/contracts/audit-stats'
import { Rule, ruleVersion } from '@crawlfoundry/contracts/evidence'
import { automationService, getAuditStats, getOperation, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { listScopes } from '@crawlfoundry/database'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { samples } from '@crawlfoundry/worker/sample'
import { setup } from '../setup.ts'

await test('a page that turned noindex is not fixed and the series carries rule sets', async (suite) => {
  await using t = await setup()
  await suite.test('PostgreSQL and the contract agree on every rule and version pair', async () => {
    const versions = [null, ...Array.from({ length: ruleVersion }, (_, i) => i + 1)]
    const result = await t.admin.query<{
      rule: string
      earlier: number | null
      later: number | null
      matches: boolean
    }>(
      `SELECT rule,earlier,later,data.rule_matches(earlier,later,rule) AS matches
       FROM unnest($1::text[]) rule CROSS JOIN unnest($2::int[]) earlier CROSS JOIN unnest($2::int[]) later`,
      [Rule.options, versions],
    )
    assert.equal(result.rowCount, Rule.options.length * versions.length ** 2)
    for (const { rule, earlier, later, matches } of result.rows)
      assert.equal(matches, ruleComparable(earlier, later, rule), `${rule} ${earlier}→${later}`)
  })

  await suite.test('missing inputs cannot clear a finding', async () => {
    const { rows } = await t.admin.query<{ measured: boolean }>(
      `SELECT data.rule_measured(k,f) AS measured FROM (VALUES
         ('title_missing',NULL::jsonb),
         ('security_headers','{"technical":{}}'::jsonb),
         ('device_content_delta','{}'::jsonb),
         ('render_script_error','{}'::jsonb),
         ('render_script_error','{"render":{"why":"all","failure":"timeout"}}'::jsonb),
         ('links_orphan','{"links":{}}'::jsonb)
       ) checks(k,f)`,
    )
    assert.deepEqual(
      rows.map((row) => row.measured),
      Array(6).fill(false),
    )
    const clean = await t.admin.query<{ ok: boolean }>(
      `SELECT data.rule_measured('render_script_error','{"render":{"why":"all","ms":0}}') AS ok`,
    )
    assert.equal(clean.rows[0]?.ok, true)
  })
  const { a, owner } = t.fixture
  await using resources = new AsyncDisposableStack()
  const worker = await t.worker()
  resources.defer(() => worker.close())
  await authorizedHttps(t, t.admin, worker)

  const runs: string[] = []
  for (const hidden of [false, true]) {
    const source = samples(undefined, ({ path }) =>
      Promise.resolve({
        ok: true,
        path,
        redirects: 0,
        status: 200,
        html:
          '<html lang="en"><title>T ' +
          path +
          '</title>' +
          (hidden && path === '/b' ? '<meta name="robots" content="noindex">' : '') +
          '<h1>T ' +
          path +
          '</h1><main>' +
          (path === '/b' ? 'Short.' : 'Gardens need care every week of the year. '.repeat(40)) +
          '</main><nav><a href="/b">B</a><a href="/c">C</a></nav></html>',
      }),
    )
    const job = await startAudit(t.app, owner, a, randomUUID(), { mode: 'http', pageLimit: 10 })
    await processAudit(worker, source, job.operationId)
    const { auditId } = await getOperation(t.app, owner, a, job.operationId)
    assert.ok(auditId)
    runs.push(auditId)
  }
  const [first, second] = runs
  assert.ok(first && second)
  const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
  assert.ok(scope)
  const actor = { ...owner, expectedAccess: scope.stamp }
  const ask = (query: Record<string, string>) =>
    getAuditStats(t.app, actor, { workspaceId: a }, AuditStatsQuery.parse(query))

  const series = await ask({ part: 'series' })
  assert.ok(series.part === 'series')
  for (const run of series.runs) {
    assert.ok(typeof run.ruleVersion === 'number')
    assert.ok(run.stats?.rules)
  }

  // The short page left the scope of content rules with noindex. Not a fix.
  const before = await ask({ part: 'run', auditId: first })
  assert.ok(before.part === 'run' && before.run.stats)
  const content = (['content_short', 'content_thin'] as const).filter(
    (rule) => (before.run.stats?.rules[rule] ?? 0) > 0,
  )
  assert.ok(content.length > 0, 'the short page has a content finding')
  const compare = await ask({ part: 'compare', before: first, after: second })
  assert.ok(compare.part === 'compare')
  for (const rule of content) assert.equal(compare.pages?.[rule]?.fixed ?? 0, 0, rule)
  for (const rule of content) {
    const fixed = await ask({ part: 'changes', before: first, after: second, rule, state: 'fixed' })
    assert.ok(fixed.part === 'changes')
    assert.deepEqual(fixed.rows, [], rule)
  }
})

await test('the cloud quota counts planned audits of every website of the organization', async (suite) => {
  await using t = await setup()
  // On the last day of a month a daily audit has no run left in it.
  const today = new Date()
  suite.mock.timers.enable({
    apis: ['Date'],
    now: Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 15),
  })
  const { a, b, owner } = t.fixture
  const svc = automationService(t.app)
  const same = await t.admin.query<{ same: boolean }>(
    `SELECT x.organization_id=y.organization_id AS same FROM app.workspace x,app.workspace y
     WHERE x.id=$1 AND y.id=$2`,
    [a, b],
  )
  const schedule = await svc.createSchedule(owner, a, {
    toolKind: 'audit',
    name: 'Daily audit',
    scope: { kind: 'audit', mode: 'standard', maxPages: 3 },
    rhythm: { frequency: 'daily', timeOfDay: '03:00', timezone: 'UTC', startDate: '2026-01-01' },
    rules: [],
  })
  const own = (await svc.listWorkspaceSchedules(owner, a)).siteQuota
  assert.ok(own.sitePlannedThisMonth > 0)
  assert.equal(own.accountPlannedThisMonth, own.sitePlannedThisMonth)

  // The same plan on the other website still counts for the account, not for this site.
  await t.admin.query(
    `UPDATE jobs.automation_schedule SET workspace_id=$2,
       organization_id=(SELECT organization_id FROM app.workspace WHERE id=$2) WHERE id=$1`,
    [schedule.id, b],
  )
  const moved = (await svc.listWorkspaceSchedules(owner, a)).siteQuota
  assert.equal(moved.sitePlannedThisMonth, 0)
  assert.equal(moved.accountPlannedThisMonth, same.rows[0]?.same ? own.accountPlannedThisMonth : 0)
})
