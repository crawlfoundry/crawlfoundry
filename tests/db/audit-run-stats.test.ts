import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { AuditStatsQuery, healthHistory, runHealth } from '@crawlfoundry/contracts/audit-stats'
import { getAuditStats, getOperation, organizationAudits, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { listScopes } from '@crawlfoundry/database'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { samples } from '@crawlfoundry/worker/sample'
import { setup } from '../setup.ts'

await test('stored run figures keep statistics and comparisons after page details expire', async () => {
  await using t = await setup()
  const { a, b, org, owner, reader, other } = t.fixture
  await using resources = new AsyncDisposableStack()
  const worker = await t.worker()
  resources.defer(() => worker.close())
  await authorizedHttps(t, t.admin, worker)

  // Run n leaves the title out on the pages listed for it.
  const untitled = [['/b'], ['/c'], ['/c', '/d'], []]
  const runs: string[] = []
  for (const missing of untitled) {
    const source = samples(undefined, ({ path }) =>
      Promise.resolve({
        ok: true,
        path,
        redirects: 0,
        status: path === '/d' && runs.length === 0 ? 404 : 200,
        html:
          '<html lang="en">' +
          (path === '/b' ? '<!--' + 'x'.repeat(50000) + '-->' : '') +
          (missing.includes(path) ? '' : '<title>T ' + path + '</title>') +
          '<h1>T</h1><nav><a href="/b">B</a><a href="/c">C</a><a href="/d">D</a></nav>',
      }),
    )
    const job = await startAudit(t.app, owner, a, randomUUID(), { mode: 'http', pageLimit: 25 })
    await processAudit(worker, source, job.operationId)
    const { auditId } = await getOperation(t.app, owner, a, job.operationId)
    assert.ok(auditId)
    runs.push(auditId)
  }
  const [first, second, third, fourth] = runs
  assert.ok(first && second && third && fourth)

  const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
  assert.ok(scope)
  const actor = { ...owner, expectedAccess: scope.stamp }
  const ask = (query: Record<string, string>) =>
    getAuditStats(t.app, actor, { workspaceId: a }, AuditStatsQuery.parse(query))

  // Every run keeps its figures. The fourth newest keeps pages without single links.
  const series = await ask({ part: 'series' })
  assert.ok(series.part === 'series')
  assert.deepEqual(
    series.runs.map((r) => [r.auditId, r.details, r.stats?.checked]),
    [
      [fourth, true, 4],
      [third, true, 4],
      [second, true, 4],
      [first, true, 4],
    ],
  )
  const oldest = await ask({ part: 'run', auditId: first })
  assert.ok(oldest.part === 'run' && oldest.run.stats)
  assert.deepEqual(
    series.runs.map((r) => r.number),
    [4, 3, 2, 1],
  )
  assert.equal(oldest.run.number, 1)
  const grants = await t.admin.query(`SELECT
    has_column_privilege('cf_app','data.audit','number','SELECT') AS read_number,
    has_column_privilege('cf_app','data.audit','operation_id','SELECT') AS read_operation,
    has_column_privilege('cf_app','data.audit','number','UPDATE') AS write_number`)
  assert.deepEqual(grants.rows, [{ read_number: true, read_operation: false, write_number: false }])
  assert.deepEqual(
    healthHistory(series.runs.slice(0, 2)).map((r) => r.runNumber),
    [3, 4],
  )
  assert.equal(oldest.run.stats.rules.title_missing, 1)
  assert.equal(oldest.run.stats.http.clientError, 1)
  assert.equal(oldest.run.stats.size?.under100, 1)
  assert.ok(oldest.run.stats.errors >= 1)
  assert.equal(oldest.run.stats.depth?.zero, 1)
  assert.equal(oldest.run.stats.depth?.one, 3)

  // Page level changes for runs that still keep details.
  const compare = await ask({ part: 'compare', before: second, after: third })
  assert.ok(compare.part === 'compare')
  assert.deepEqual(compare.pages?.title_missing, { new: 1, fixed: 0, unchanged: 1 })
  await t.admin.query('UPDATE data.audit SET rule_version=2 WHERE id=$1', [second])
  const earlier = await ask({ part: 'compare', before: second, after: third })
  assert.ok(earlier.part === 'compare' && earlier.common && compare.common)
  assert.ok(earlier.common.after.findings < compare.common.after.findings)
  await t.admin.query('UPDATE data.audit SET rule_version=$2 WHERE id=$1', [
    second,
    compare.before.ruleVersion,
  ])
  const paths = async (state: string) => {
    const result = await ask({
      part: 'changes',
      before: second,
      after: third,
      rule: 'title_missing',
      state,
    })
    assert.ok(result.part === 'changes')
    return result.rows.map((r) => r.path)
  }
  assert.deepEqual(await paths('new'), ['/d'])
  assert.deepEqual(await paths('unchanged'), ['/c'])
  assert.deepEqual(await paths('fixed'), [])
  const fixed = await ask({
    part: 'changes',
    before: third,
    after: fourth,
    rule: 'title_missing',
    state: 'fixed',
  })
  assert.ok(fixed.part === 'changes')
  assert.deepEqual(
    fixed.rows.map((r) => r.path),
    ['/c', '/d'],
  )

  // A reduced run keeps its findings, so page level changes remain.
  const reduced = await ask({ part: 'compare', before: first, after: fourth })
  assert.ok(reduced.part === 'compare' && reduced.pages)
  assert.equal(reduced.before.retention, 'reduced')
  // Beyond ten runs only the stored counts remain. Simulate that for the oldest.
  await t.admin.query('DELETE FROM data.audit_page WHERE audit_id=$1', [first])
  const summary = await ask({ part: 'series' })
  assert.ok(summary.part === 'series')
  assert.deepEqual(
    summary.runs.map((r) => [r.details, r.retention]),
    [
      [true, 'full'],
      [true, 'full'],
      [true, 'full'],
      [false, 'none'],
    ],
  )
  const counts = await ask({ part: 'compare', before: first, after: fourth })
  assert.ok(counts.part === 'compare')
  assert.equal(counts.pages, null)
  assert.equal(counts.before.stats?.rules.title_missing, 1)
  assert.equal(counts.after.stats?.rules.title_missing, undefined)
  await assert.rejects(
    ask({ part: 'changes', before: first, after: fourth, rule: 'title_missing', state: 'fixed' }),
    { code: 'detail_expired' },
  )
  await assert.rejects(ask({ part: 'compare', before: fourth, after: first }), {
    code: 'invalid_request',
  })

  // Tenant boundaries: another site, another organization and missing stamps.
  await assert.rejects(getAuditStats(t.app, actor, { workspaceId: b }, { part: 'series' }))
  await assert.rejects(getAuditStats(t.app, other, { workspaceId: a }, { part: 'series' }))
  await assert.rejects(getAuditStats(t.app, owner, { workspaceId: a }, { part: 'series' }), {
    code: 'forbidden',
  })
  const [foreign] = await t.app.read(owner, (tx) => listScopes(tx, b))
  assert.ok(foreign)
  await assert.rejects(
    getAuditStats(
      t.app,
      { ...owner, expectedAccess: foreign.stamp },
      { workspaceId: a },
      { part: 'series' },
    ),
  )

  // Organization table: one row per readable site, newest run first.
  const table = await organizationAudits(t.app, owner, org)
  const rowA = table.rows.find((r) => r.workspaceId === a)
  assert.equal(rowA?.latest?.auditId, fourth)
  assert.equal(rowA?.previous?.auditId, third)
  // Every page of the newest run still has findings, such as a missing
  // description, so its health follows the stored figures and stays below 100.
  const newest = await ask({ part: 'run', auditId: fourth })
  assert.ok(newest.part === 'run' && newest.run.stats)
  assert.equal(rowA?.latest?.health, runHealth(newest.run.stats))
  assert.equal(rowA?.latest?.health, 70)
  assert.ok(table.rows.some((r) => r.workspaceId === b && r.latest === null))
  const limited = await organizationAudits(t.app, reader, org)
  assert.deepEqual(
    limited.rows.map((r) => r.workspaceId),
    [a],
  )
  await assert.rejects(organizationAudits(t.app, other, org), { code: 'not_found' })
})
