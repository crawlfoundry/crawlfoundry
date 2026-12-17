import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Hono } from 'hono'
import { startSiteCrawl } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { auditImagePreview, imagePreviewGuard } from '@crawlfoundry/core/audit-image'
import type { AuditImageInput } from '@crawlfoundry/contracts/audit-image'
import type { Fetched, FetchJob, FetchPage } from '@crawlfoundry/contracts/fetch'
import { work, type Principal } from '@crawlfoundry/database'
import { samples } from '@crawlfoundry/worker/sample'
import { auditImageRoutes } from '../../apps/server/src/routes/audit-image.ts'
import { setup } from '../setup.ts'

// Synthetic pages and images only. No adapter opens a connection.
const garden = 'garten.auditfixture'
const png = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(64, 7)])
const site: FetchPage = ({ path }) =>
  Promise.resolve({
    ok: true,
    path,
    status: 200,
    redirects: 0,
    html:
      '<html lang="de"><title>Garten</title><main><p>' +
      'Rasen und Beete brauchen Pflege. '.repeat(20) +
      '</p><img src="/bilder/apfel.png" alt="Apfel" width="40" height="30">' +
      '<img src="/logo.svg" alt="Logo"><script src="/app.js"></script></main></html>',
  })
const image: Fetched = {
  ok: true,
  path: '/bilder/apfel.png',
  status: 200,
  redirects: 0,
  html: '',
  image: { type: 'image/png', data: png.toString('base64') },
}

await test('a preview loads only a stored image of a run in the caller’s workspace', async () => {
  await using t = await setup()
  const { a, b, c, owner, reader, other } = t.fixture
  const worker = await t.worker()
  try {
    await t.admin.query('UPDATE app.workspace SET offline=true,domain=$2 WHERE id=$1', [a, garden])
    await work.markSiteCrawl(worker, true)
    const { operationId } = await startSiteCrawl(t.app, owner, a, randomUUID(), {
      pageLimit: 1,
      crawl: 'list',
      urls: ['/'],
    })
    await processAudit(worker, samples(undefined, site), operationId)
    const [row] = (
      await t.admin.query<{ auditId: string; urlId: string; assets: { kind: string; path: string }[] }>(
        `SELECT p.audit_id AS "auditId",p.url_id AS "urlId",p.facts->'relations'->'assets' AS assets
         FROM data.audit_page p JOIN jobs.operation o ON o.result_id=p.audit_id WHERE o.id=$1`,
        [operationId],
      )
    ).rows
    assert.ok(row)
    const at = (path: string) => row.assets.findIndex((item) => item.path === path)
    assert.ok(at('/bilder/apfel.png') >= 0)
    const ref = {
      workspaceId: a,
      auditId: row.auditId,
      urlId: row.urlId,
      index: at('/bilder/apfel.png'),
    } as AuditImageInput
    const jobs: FetchJob[] = []
    let answer: Fetched = image
    let checks: boolean[] = []
    const fetch: FetchPage = async (job, _signal, authorize) => {
      jobs.push(job)
      checks.push((await authorize?.()) ?? false)
      return answer
    }
    const preview = (actor: Principal, input: AuditImageInput, adapter: FetchPage | undefined = fetch) =>
      auditImagePreview(t.app, actor, input, adapter, imagePreviewGuard(), AbortSignal.timeout(5000))

    // A reader of the workspace gets the bytes. The job carries the stored path only.
    const shown = await preview(reader, ref)
    assert.equal(shown.type, 'image/png')
    assert.deepEqual(shown.bytes, png)
    assert.deepEqual(jobs, [
      {
        run: row.auditId,
        origin: 'https://' + garden,
        path: '/bilder/apfel.png',
        resource: 'image',
        binding: {
          kind: 'public',
          organizationId: t.fixture.org,
          workspaceId: a,
          approvalId: row.auditId,
        },
      },
    ])
    assert.deepEqual(checks, [true])

    // Another organization, a foreign workspace and a mismatched workspace are refused.
    jobs.length = 0
    await assert.rejects(preview(other, ref))
    await assert.rejects(preview(other, { ...ref, workspaceId: c }))
    await assert.rejects(preview(owner, { ...ref, workspaceId: b }), /not_found/)
    // References the run does not hold as a raster image are refused: SVG, a script,
    // an unknown position and an unknown page.
    for (const index of [at('/logo.svg'), at('/app.js'), 40])
      await assert.rejects(preview(reader, { ...ref, index }), /not_found|invalid_request/)
    await assert.rejects(
      preview(reader, { ...ref, urlId: randomUUID() } as AuditImageInput),
      /not_found/,
    )
    assert.equal(jobs.length, 0)

    // The fetch service's refusals: a private address, too large, not an image.
    answer = { ok: false, reason: 'dns' }
    await assert.rejects(preview(reader, ref), /not_found/)
    answer = { ok: false, reason: 'oversize' }
    await assert.rejects(preview(reader, ref), /too_large/)
    answer = {
      ...image,
      image: { type: 'image/png' as const, data: Buffer.from('<html></html>').toString('base64') },
    }
    await assert.rejects(preview(reader, ref), /invalid_request/)
    answer = image
    // Without a fetch service previews are unavailable.
    await assert.rejects(
      auditImagePreview(t.app, reader, ref, undefined, imagePreviewGuard(), AbortSignal.timeout(5000)),
      /unavailable/,
    )

    // The route answers with a fixed image type and strict headers. It keeps nothing.
    const app = new Hono()
      .onError((error, c) => c.text(error.message, 400))
      .use('*', async (c, next) => {
        c.header('Cache-Control', 'private, no-store')
        c.header('Content-Security-Policy', "default-src 'self'")
        await next()
      })
      .route('/', auditImageRoutes({ db: t.app, actor: () => Promise.resolve(reader) }, fetch))
    const path = `/api/v1/workspaces/${a}/audits/${row.auditId}/urls/${row.urlId}/images/${ref.index}`
    const reply = await app.request(path, { headers: { 'Sec-Fetch-Site': 'same-origin' } })
    assert.equal(reply.status, 200)
    assert.equal(reply.headers.get('Content-Type'), 'image/png')
    assert.equal(reply.headers.get('X-Content-Type-Options'), 'nosniff')
    assert.match(reply.headers.get('Content-Security-Policy') ?? '', /^default-src 'none'/)
    assert.match(reply.headers.get('Cache-Control') ?? '', /^private, max-age=\d+$/)
    assert.equal(reply.headers.get('Set-Cookie'), null)
    assert.deepEqual(Buffer.from(await reply.arrayBuffer()), png)
    // Other sites and API keys are refused before any lookup.
    jobs.length = 0
    for (const headers of [{ 'Sec-Fetch-Site': 'cross-site' }, { Authorization: 'Bearer x' }])
      assert.equal(await (await app.request(path, { headers })).text(), 'forbidden')
    assert.equal(jobs.length, 0)

    // Access revoked during the fetch fails the next permission check.
    // Like the gateway, the adapter asks again before its request and stops on a denial.
    checks = []
    const revoking: FetchPage = async (_job, _signal, authorize) => {
      await t.admin.query('DELETE FROM app.assignment WHERE user_id=$1', [reader.subject])
      const allowed = (await authorize?.()) ?? false
      checks.push(allowed)
      return allowed ? image : { ok: false, reason: 'denied' }
    }
    await assert.rejects(preview(reader, ref, revoking), /not_found/)
    assert.deepEqual(checks, [false])
  } finally {
    await worker.close()
  }
})
