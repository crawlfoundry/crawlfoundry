import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Edge } from '@crawlfoundry/contracts/evidence'
import { getOperation, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { samples } from '@crawlfoundry/worker/sample'
import { setup } from '../setup.ts'

await test('link blocks stored across calls keep current, missing and earlier templates exact', async () => {
  await using t = await setup()
  const { a, editor } = t.fixture
  await using resources = new AsyncDisposableStack()
  const worker = await t.worker()
  resources.defer(() => worker.close())
  await authorizedHttps(t, t.admin, worker)
  // Five pages. Only the home page links, so ordinals 1 to 4 have no edges yet.
  const home =
    '<html lang="en"><title>Home</title><h1>Home</h1><main>' +
    ['/a', '/b', '/c', '/d'].map((path) => '<a href="' + path + '">Page</a>').join('') +
    '</main>'
  const source = samples(undefined, ({ path }) =>
    Promise.resolve({
      ok: true,
      path,
      redirects: 0,
      status: 200,
      html: path === '/' ? home : '<title>Page</title>',
    }),
  )
  const job = await startAudit(t.app, editor, a, randomUUID(), { mode: 'http', pageLimit: 25 })
  await processAudit(worker, source, job.operationId)
  const { auditId } = await getOperation(t.app, editor, a, job.operationId)
  assert.ok(auditId)
  const pages = await t.admin.query('SELECT FROM data.audit_page WHERE audit_id=$1', [auditId])
  assert.equal(pages.rowCount, 5)

  const edge = (from: number, to: number, placement: Edge['placement']) =>
    Edge.parse({ from, to, placement, occurrences: [{ flags: 0, anchor: 'Page', requested: null }] })
  const menu = (from: number) => [edge(from, 0, 'navigation'), edge(from, 3, 'navigation')]
  const store = (links: Edge[]) =>
    t.admin.query('SELECT data.store_links($1,$2,$3::jsonb)', [a, auditId, JSON.stringify(links)])

  // Block one templates source 2 within the call.
  await store([...menu(1), ...menu(2)])
  // Block two repeats the menu. Exemplars are chosen per call, a lone footer has no template.
  await store([...menu(3), ...menu(4), edge(3, 1, 'footer')])
  // Block three repeats source 2. Its earlier template still drops the navigation edge only.
  await store([edge(2, 4, 'navigation'), edge(2, 4, 'content')])
  // A repeated block is rejected as before and leaves no partial rows.
  await assert.rejects(store([...menu(1), ...menu(2)]), { code: '23505' })

  const stored = await t.admin.query(
    `SELECT src,dst,placement FROM data.audit_edge WHERE audit_id=$1 AND src>0 ORDER BY src,placement,dst`,
    [auditId],
  )
  assert.deepEqual(stored.rows, [
    { src: 1, dst: 0, placement: 'navigation' },
    { src: 1, dst: 3, placement: 'navigation' },
    { src: 2, dst: 4, placement: 'content' },
    { src: 3, dst: 1, placement: 'footer' },
    { src: 3, dst: 0, placement: 'navigation' },
    { src: 3, dst: 3, placement: 'navigation' },
  ])
  const templates = await t.admin.query(
    'SELECT src,placement,exemplar FROM data.edge_template WHERE audit_id=$1 ORDER BY src',
    [auditId],
  )
  assert.deepEqual(templates.rows, [
    { src: 2, placement: 'navigation', exemplar: 1 },
    { src: 4, placement: 'navigation', exemplar: 3 },
  ])
  const graph = await t.admin.query(
    `SELECT src,array_agg(dst ORDER BY dst) AS targets FROM data.graph
     WHERE audit_id=$1 AND placement='navigation' GROUP BY src ORDER BY src`,
    [auditId],
  )
  assert.deepEqual(
    graph.rows,
    [1, 2, 3, 4].map((src) => ({ src, targets: [0, 3] })),
  )
})
