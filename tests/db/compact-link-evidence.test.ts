import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { AuditInsightQuery } from '@crawlfoundry/contracts/audit-insights'
import { Edge } from '@crawlfoundry/contracts/evidence'
import { getAuditDetails, getAuditInsights, getOperation, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { listScopes } from '@crawlfoundry/database'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { samples } from '@crawlfoundry/worker/sample'
import { setup } from '../setup.ts'

await test('repeated link evidence stays exact across template expansion and historical formats', async (context) => {
  await using t = await setup()
  const { a, editor, reader } = t.fixture
  await using resources = new AsyncDisposableStack()
  const worker = await t.worker()
  resources.defer(() => worker.close())
  await authorizedHttps(t, t.admin, worker)
  const count = 400
  const html =
    '<html lang="en"><title>Home</title><h1>Home</h1><a href="/other">Other</a><nav>' +
    '<a href="/old" rel="nofollow">Contact</a>'.repeat(count) +
    '</nav><footer><a href="/other"></a><a href="/other"></a></footer>'
  const source = samples(undefined, ({ path }) =>
    Promise.resolve(
      path === '/old'
        ? { ok: true, path: '/gone', redirects: 1, status: 404, html: '' }
        : { ok: true, path, redirects: 0, status: 200, html },
    ),
  )
  const run = async () => {
    const job = await startAudit(t.app, editor, a, randomUUID(), { mode: 'http', pageLimit: 25 })
    await processAudit(worker, source, job.operationId)
    const { auditId } = await getOperation(t.app, reader, a, job.operationId)
    assert.ok(auditId)
    return auditId
  }
  const before = await run()
  // Give the first test run the exact pre-compaction representation. Compare
  // actual stored column sizes after PostgreSQL compression, not JSON lengths.
  await t.admin.query(
    `UPDATE data.audit_edge e SET extra=g.extra,empty_anchor=g.empty_anchor
     FROM data.graph g WHERE e.audit_id=$1 AND e.amount>1
       AND (e.audit_id,e.src,e.dst,e.placement)=(g.audit_id,g.src,g.dst,g.placement)`,
    [before],
  )
  const auditId = await run()
  const stored = await t.admin.query<{ audit_id: string; bytes: number; compact: boolean }>(
    `SELECT audit_id,coalesce(pg_column_size(extra),0)+coalesce(pg_column_size(empty_anchor),0) AS bytes,
            extra IS NULL AND empty_anchor IS FALSE AS compact
     FROM data.audit_edge WHERE workspace_id=$1 AND placement='navigation' ORDER BY audit_id=$2`,
    [a, auditId],
  )
  const [original, packed] = stored.rows
  assert.ok(original && packed && stored.rowCount === 2)
  assert.equal(original.audit_id, before)
  assert.equal(packed.audit_id, auditId)
  assert.ok(packed.compact && packed.bytes < original.bytes)
  context.diagnostic(
    'Repeated navigation link metadata, bytes before and after packing: ' +
      original.bytes +
      ' / ' +
      packed.bytes,
  )
  const graph = await t.admin.query(
    `SELECT src,amount,flags,anchor,requested,extra,empty_anchor FROM data.graph
     WHERE audit_id=$1 AND placement='navigation' ORDER BY src`,
    [auditId],
  )
  const link = { flags: 1, anchor: 'Contact', requested: '/old' }
  assert.deepEqual(
    graph.rows,
    [0, 1].map((src) => ({
      src,
      amount: count,
      ...link,
      extra: Array.from({ length: count - 1 }, () => link),
      empty_anchor: null,
    })),
  )
  const empty = { flags: 0, anchor: null, requested: null, emptyAnchor: true }
  const footer = await t.admin.query(
    "SELECT empty_anchor,extra FROM data.graph WHERE audit_id=$1 AND placement='footer'",
    [auditId],
  )
  assert.deepEqual(
    footer.rows,
    [0, 1].map(() => ({ empty_anchor: true, extra: [empty] })),
  )
  const target = { workspaceId: a, auditId }
  const details = await getAuditDetails(t.app, reader, target)
  const missing = details.pages.find((page) => page.path === '/gone')
  assert.equal(missing?.incoming, count * 2)
  assert.equal(missing?.findings[0]?.requested, '/old')
  const [scope] = await t.app.read(reader, (tx) => listScopes(tx, a))
  assert.ok(scope)
  const changes = await getAuditInsights(
    t.app,
    { ...reader, expectedAccess: scope.stamp },
    target,
    AuditInsightQuery.parse({ part: 'linkChanges', before }),
  )
  assert.ok(changes.part === 'linkChanges' && changes.total === 0)
  await assert.rejects(t.app.read(reader, (tx) => tx.execute(sql`SELECT * FROM data.graph`)))

  // Earlier count-only edges do not prove any additional anchor observations.
  await t.admin.query(
    `INSERT INTO data.audit_edge(workspace_id,audit_id,src,dst,placement,amount)
     VALUES($1,$2,0,0,'content',8)`,
    [a, auditId],
  )
  const legacy = await t.admin.query(
    'SELECT amount,extra,empty_anchor FROM data.graph WHERE audit_id=$1 AND src=0 AND dst=0',
    [auditId],
  )
  assert.deepEqual(legacy.rows, [{ amount: 8, extra: null, empty_anchor: null }])
  const mixed = [
    link,
    { ...link, flags: 2 },
    { ...link, anchor: 'Help' },
    { ...link, requested: null },
    { ...link, emptyAnchor: false },
    { ...link, emptyAnchor: null },
    empty,
  ]
  const edge = Edge.parse({ from: 1, to: 0, placement: 'content', occurrences: mixed })
  await t.admin.query('SELECT data.store_links($1,$2,$3::jsonb)', [a, auditId, JSON.stringify([edge])])
  const tail = await t.admin.query(
    'SELECT amount,extra FROM data.audit_edge WHERE audit_id=$1 AND src=1 AND dst=0',
    [auditId],
  )
  assert.deepEqual(tail.rows, [{ amount: mixed.length, extra: mixed.slice(1) }])
})
