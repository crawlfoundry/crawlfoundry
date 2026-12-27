import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { siteCrawlStatus, startSiteCrawl } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import { work } from '@crawlfoundry/database'
import { samples } from '@crawlfoundry/worker/sample'
import { setup } from '../setup.ts'

// Synthetic pages only. The fetch adapter never opens a connection.
const garden = 'garten.auditfixture'
const shop = 'laden.auditfixture'
const pages: FetchPage = ({ path }) =>
  Promise.resolve({
    ok: true,
    path,
    status: 200,
    redirects: 0,
    html:
      '<html lang="de"><title>Seite ' +
      path +
      '</title><main><p>' +
      'Rasen und Beete brauchen Pflege. '.repeat(20) +
      '</p><a href="/a">A</a><a href="/b">B</a></main></html>',
  })

await test('reserved names are refused before a public crawl is admitted', async () => {
  await using t = await setup()
  const { a, editor, other } = t.fixture
  for (const domain of [
    'example.com',
    'www.example.com',
    'site.test',
    'site.invalid',
    'site.example',
    'site.localhost',
  ]) {
    await t.admin.query('UPDATE app.workspace SET offline=true,domain=$2 WHERE id=$1', [a, domain])
    await assert.rejects(startSiteCrawl(t.app, editor, a, randomUUID(), { pageLimit: 25 }), {
      code: 'invalid_request',
      details: { fields: [{ path: 'domain', issue: 'host_is_not_a_public_domain' }] },
    })
    assert.equal((await siteCrawlStatus(t.app, editor, a)).origin, null)
  }
  await assert.rejects(startSiteCrawl(t.app, other, a, randomUUID(), { pageLimit: 25 }), {
    code: 'not_found',
  })
  assert.equal(
    (await t.admin.query('SELECT FROM jobs.operation WHERE workspace_id=$1', [a])).rowCount,
    0,
  )
})

await test('a member with write access crawls the workspace website without owner proof', async () => {
  await using t = await setup()
  const { a, b, c, owner, editor, reader, other } = t.fixture
  const worker = await t.worker()
  try {
    await t.admin.query(
      `UPDATE app.workspace SET offline=true,domain=CASE id WHEN $1 THEN $3 ELSE $4 END WHERE id IN ($1,$2)`,
      [a, b, garden, shop],
    )
    const status = (id: string) =>
      t.admin.query<{ status: string; approval: string | null; pages: number }>(
        `SELECT status,public_https_approval_id AS approval,(input->>'pageLimit')::int AS pages
         FROM jobs.operation WHERE id=$1`,
        [id],
      )
    // Without a reporting fetch service a crawl cannot start.
    await assert.rejects(
      startSiteCrawl(t.app, editor, a, randomUUID(), { pageLimit: 500 }),
      /not_configured/,
    )
    await work.markSiteCrawl(worker, true)
    assert.deepEqual(await siteCrawlStatus(t.app, reader, a), {
      workspaceId: a,
      origin: 'https://' + garden,
      online: true,
      ownerConfirmed: false,
      defaults: { pageLimit: 5000, rendering: 'auto', maxDepth: null, exclude: [] },
    })
    await assert.rejects(siteCrawlStatus(t.app, other, a))
    // A reader, another organization and a foreign workspace are refused.
    await assert.rejects(startSiteCrawl(t.app, reader, a, randomUUID(), { pageLimit: 500 }))
    await assert.rejects(startSiteCrawl(t.app, other, a, randomUUID(), { pageLimit: 500 }))
    await assert.rejects(startSiteCrawl(t.app, editor, c, randomUUID(), { pageLimit: 500 }))
    await assert.rejects(startSiteCrawl(t.app, owner, a, randomUUID(), { pageLimit: 5001 }))
    assert.equal(
      (await t.admin.query('SELECT FROM jobs.operation WHERE workspace_id IN ($1,$2)', [a, c])).rowCount,
      0,
    )
    // No owner proof, operator step or confirmation. 5,000 pages are accepted.
    const key = randomUUID()
    const started = await startSiteCrawl(t.app, editor, a, key, { pageLimit: 5000 })
    const row = (await status(started.operationId)).rows[0]
    assert.equal(row?.status, 'queued')
    assert.equal(row?.pages, 5000)
    assert.ok(row?.approval)
    // The same request replays. A second crawl of the same website is refused.
    assert.equal(
      (await startSiteCrawl(t.app, editor, a, key, { pageLimit: 5000 })).operationId,
      started.operationId,
    )
    await assert.rejects(startSiteCrawl(t.app, owner, a, randomUUID(), { pageLimit: 25 }), /conflict/)
    // Another website runs in parallel and completes through the worker checks.
    const second = await startSiteCrawl(t.app, owner, b, randomUUID(), {
      pageLimit: 3,
      crawl: 'list',
      urls: ['/', '/a', '/b'],
    })
    await processAudit(worker, samples(undefined, pages), second.operationId)
    assert.equal((await status(second.operationId)).rows[0]?.status, 'completed')
    // A lost write permission ends the approval before the next request.
    await t.admin.query(`UPDATE app.membership SET level='read' WHERE user_id=$1`, [editor.subject])
    await processAudit(worker, samples(undefined, pages), started.operationId)
    assert.notEqual((await status(started.operationId)).rows[0]?.status, 'completed')
  } finally {
    await worker.close()
  }
})
