import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { startSiteCrawl } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import { work } from '@crawlfoundry/database'
import { samples } from '@crawlfoundry/worker/sample'
import { setup } from '../setup.ts'

// Plan 13a. Synthetic pages only. The fetch adapter never opens a connection.
const garden = 'garten.auditfixture'
const blog = 'blog.' + garden
const pages: FetchPage = ({ origin, path, resource }) => {
  if (resource === 'probe')
    return Promise.resolve({
      ok: true,
      path,
      status: 301,
      redirects: 0,
      html: '',
      location: 'https://' + new URL(origin).hostname + path,
      probe: true,
    })
  if (resource) return Promise.resolve({ ok: false, reason: 'unsupported' })
  const onBlog = origin === 'https://' + blog
  return Promise.resolve({
    ok: true,
    path,
    status: 200,
    redirects: 0,
    html:
      '<html lang="de"><title>' +
      (onBlog ? 'Blog ' : 'Garten ') +
      path +
      '</title><main><p>' +
      'Rasen und Beete brauchen Pflege. '.repeat(20) +
      '</p><a href="/a">A</a>' +
      (onBlog ? '' : '<a href="https://' + blog + '/">Blog</a>') +
      '</main></html>',
  })
}

await test('a crawl with subdomains stores further hosts by number and keeps paths apart', async () => {
  await using t = await setup()
  const { a, editor } = t.fixture
  const worker = await t.worker()
  try {
    await t.admin.query(`UPDATE app.workspace SET offline=true,domain=$2 WHERE id=$1`, [a, garden])
    await work.markSiteCrawl(worker, true)
    // Only a crawl that follows links may include subdomains.
    await assert.rejects(
      startSiteCrawl(t.app, editor, a, randomUUID(), {
        pageLimit: 3,
        crawl: 'list',
        urls: ['/'],
        subdomains: true,
      } as never),
    )
    // The choice is recorded only through the admission.
    await assert.rejects(t.admin.query('SELECT jobs.include_subdomains($1)', [randomUUID()]))
    const key = randomUUID()
    const started = await startSiteCrawl(t.app, editor, a, key, { pageLimit: 10, subdomains: true })
    const chosen = await t.admin.query<{ workspace_id: string }>(
      'SELECT workspace_id FROM jobs.crawl_hosts WHERE operation_id=$1',
      [started.operationId],
    )
    assert.equal(chosen.rows[0]?.workspace_id, a)
    // The same key with another choice is a different request.
    await assert.rejects(startSiteCrawl(t.app, editor, a, key, { pageLimit: 10 }), /conflict/)
    await processAudit(worker, samples(undefined, pages), started.operationId)
    const done = await t.admin.query<{ status: string }>(
      'SELECT status FROM jobs.operation WHERE id=$1',
      [started.operationId],
    )
    assert.equal(done.rows[0]?.status, 'completed')
    const stored = await t.admin.query<{ path: string; host: number; name: string | null }>(
      `SELECT u.path,u.host,h.name FROM data.audit_page p
       JOIN jobs.operation j ON j.result_id=p.audit_id
       JOIN data.url_ref u ON u.workspace_id=p.workspace_id AND u.id=p.url_id
       LEFT JOIN data.site_host h ON h.workspace_id=u.workspace_id AND h.id=u.host
       WHERE j.id=$1 ORDER BY p.ordinal`,
      [started.operationId],
    )
    assert.deepEqual(stored.rows.map((row) => (row.name ?? '') + row.path).toSorted(), [
      '/',
      '/a',
      blog + '/',
      blog + '/a',
    ])
    assert.ok(stored.rows.every((row) => (row.name === null) === (row.host === 0)))
    // A crawl without the choice records nothing beside the job.
    const plain = await startSiteCrawl(t.app, editor, a, randomUUID(), { pageLimit: 10 })
    assert.equal(
      (await t.admin.query('SELECT FROM jobs.crawl_hosts WHERE operation_id=$1', [plain.operationId]))
        .rowCount,
      0,
    )
  } finally {
    await worker.close()
  }
})
