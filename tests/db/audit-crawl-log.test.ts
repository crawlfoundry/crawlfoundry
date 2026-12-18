import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { getAuditCrawlLog, getOperation, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import type { OperationId } from '@crawlfoundry/contracts/access'
import { PublicHttpsProfile, type Fetched, type FetchPage } from '@crawlfoundry/contracts/fetch'
import { installation, listScopes, type Database } from '@crawlfoundry/database'
import { maintain } from '@crawlfoundry/database/operator'
import { samples } from '@crawlfoundry/worker/sample'
import { setup, type TestSystem } from '../setup.ts'

// Synthetic pages only. The fetch adapter never opens a connection.
const domain = 'garten.auditfixture'
const origin = 'https://' + domain
function page(path: string, size: number): Fetched {
  const n = path === '/' ? 0 : Number(path.split('/')[2])
  if (path !== '/' && !(n >= 1 && n <= size))
    return { ok: true, path, status: 404, html: '', redirects: 0 }
  const links = [1, 2, 3, 7]
    .map((step) => n + step)
    .filter((next) => next <= size)
    .map((next) => '<a href="/artikel/' + next + '">Artikel ' + next + ' lesen</a>')
    .join('')
  return {
    ok: true,
    path,
    status: 200,
    redirects: n % 50 === 1 ? 1 : 0,
    elapsed: 40 + (n % 7),
    headers: n % 2 ? 5 : 0,
    html:
      '<html lang="de"><title>Gartenpflege Teil ' +
      n +
      '</title><meta name="description" content="Tipps zur Gartenpflege, Teil ' +
      n +
      '"><h1>Gartenpflege ' +
      n +
      '</h1><main><p>' +
      'Rasen, Beete und Hecken brauchen im Jahr unterschiedliche Pflege. '.repeat(20) +
      '</p>' +
      links +
      '</main></html>',
  }
}

async function publicRun(t: TestSystem, worker: Database, pageLimit: number) {
  const { a, org, owner } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  await t.admin.query('UPDATE app.workspace SET domain=$2 WHERE id=$1', [a, domain])
  const { operationId } = await startAudit(t.app, owner, a, randomUUID(), {
    mode: 'sample',
    pageLimit: 2,
  })
  await t.admin.query('UPDATE app.workspace SET offline=true WHERE id=$1', [a])
  const result = await maintain(t.urls.migrate, t.epoch, {
    action: 'approve-public-https',
    email: 'owner@demo.example',
    organization: org,
    workspace: a,
    origin,
    verification: 'file',
    minutes: 60,
    confirmed: true,
  })
  assert.ok('profile' in result)
  const profile = PublicHttpsProfile.parse(result.profile)
  await installation.heartbeat(worker, true, profile)
  await t.admin.query(
    `UPDATE jobs.operation SET input=jsonb_build_object('mode','http','pageLimit',$3::int),
     public_https_approval_id=$2,owner_verified_at=floor(extract(epoch FROM clock_timestamp())*1000) WHERE id=$1`,
    [operationId, profile.approvalId, pageLimit],
  )
  return operationId
}
const journal = async (t: TestSystem, id: OperationId) =>
  Number(
    (
      await t.admin.query<{ n: string }>(
        'SELECT count(*) AS n FROM jobs.audit_crawl WHERE operation_id=$1',
        [id],
      )
    ).rows[0]?.n,
  )

await test('after a hard process loss another worker finishes the audit from the journal and keeps a request log', async () => {
  await using t = await setup()
  const lost = await t.worker()
  const next = await t.worker()
  try {
    const id = await publicRun(t, lost, 400)
    const requested: string[] = []
    // The first process stops answering after 150 requests and loses its database.
    let hang = () => {}
    const hung = new Promise<void>((resolve) => (hang = resolve))
    const first: FetchPage = async ({ path }) => {
      requested.push(path)
      if (requested.length > 150) {
        await hung
        return { ok: false, reason: 'unreachable' }
      }
      return page(path, 600)
    }
    const running = processAudit(lost, samples(undefined, first), id, Date.now).catch(() => undefined)
    while ((await journal(t, id)) < 140) await new Promise((resolve) => setTimeout(resolve, 50))
    await lost.close()
    const recorded = await journal(t, id)
    assert.ok(recorded >= 140 && recorded <= 150, String(recorded))
    // The lease of the lost process ends. Another worker continues.
    await t.admin.query('UPDATE jobs.operation SET lease_until=0 WHERE id=$1', [id])
    const before = requested.length
    // The rule set 12 http probe of the homepage is no page request.
    const second: FetchPage = ({ path, resource }) => {
      if (resource !== 'probe') requested.push(path)
      return Promise.resolve(page(path, 600))
    }
    await processAudit(next, samples(undefined, second), id, Date.now)
    hang()
    await running
    const done = (
      await t.admin.query<{ status: string; reason: string | null }>(
        'SELECT status,reason FROM jobs.operation WHERE id=$1',
        [id],
      )
    ).rows[0]
    assert.deepEqual(done, { status: 'completed', reason: null })
    // Only requests in flight at the loss repeat, never the journaled pages.
    const journaled = new Set(requested.slice(0, recorded))
    const repeated = requested.slice(before).filter((path) => journaled.has(path))
    assert.equal(repeated.length, 0, repeated.join(','))
    const audit = (
      await t.admin.query<{
        id: string
        pages_checked: number
        coverage: string
        crawl_mode: string
        crawl_stop: string | null
        crawl_blocked: number
        crawl_blocked_paths: string[]
        crawl_sitemap_unchecked: number | null
      }>(
        `SELECT a.id,a.pages_checked,a.coverage,a.crawl_mode,a.crawl_stop,a.crawl_blocked,
         a.crawl_blocked_paths,a.crawl_sitemap_unchecked
         FROM data.audit a JOIN jobs.operation j ON j.result_id=a.id WHERE j.id=$1`,
        [id],
      )
    ).rows[0]
    assert.ok(audit)
    assert.equal(audit.pages_checked, 400)
    assert.equal(audit.coverage, 'partial')
    assert.equal(audit.crawl_mode, 'links')
    assert.equal(audit.crawl_stop, 'limit')
    assert.equal(audit.crawl_blocked, 0)
    assert.deepEqual(audit.crawl_blocked_paths, [])
    assert.equal(audit.crawl_sitemap_unchecked, null)
    const log = (
      await t.admin.query<{
        logged: string
        timed: string
        rendered: string
        hops: string
        elapsed: string
        headers: string
        bytes: string
        facts: string
      }>(
        `SELECT count(fetched_at) AS logged,count(fetch_ms) AS timed,count(*) FILTER (WHERE rendered) AS rendered,
         count(*) FILTER (WHERE fetch_hops>0) AS hops,
         count(*) FILTER (WHERE facts->'technical'->>'elapsed' IS NOT NULL) AS elapsed,
         count(*) FILTER (WHERE (facts->'technical'->>'headers')::int=5) AS headers,
         sum(coalesce(pg_column_size(fetched_at),0)+coalesce(pg_column_size(fetch_ms),0)
           +coalesce(pg_column_size(fetch_hops),0)+coalesce(pg_column_size(fetch_tries),0)
           +coalesce(pg_column_size(rendered),0)) AS bytes,
         sum(pg_column_size(facts)) AS facts
         FROM data.audit_page WHERE audit_id=$1`,
        [audit.id],
      )
    ).rows[0]
    assert.ok(log)
    // Every page has its log entry. The duration lives once, in the page facts.
    assert.equal(Number(log.logged), 400)
    assert.equal(Number(log.timed), 0)
    assert.equal(Number(log.rendered), 0)
    assert.ok(Number(log.hops) >= 7)
    assert.equal(Number(log.elapsed), 400)
    assert.ok(Number(log.headers) >= 150)
    console.log(
      JSON.stringify({
        logBytesPerPage: Number(log.bytes) / 400,
        factsBytesPerPage: Number(log.facts) / 400,
      }),
    )
    // A forged log is refused for a finished operation.
    await assert.rejects(
      t.admin.query(`SET ROLE cf_worker; SELECT data.store_crawl($1,'{}'::jsonb)`, [id]),
    )
    await t.admin.query('RESET ROLE')
  } finally {
    await next.close()
    await lost.close().catch(() => undefined)
  }
})

await test('unanswered pages, broken redirects and a rate limited path do not end a run (rule set 7)', async () => {
  await using t = await setup()
  const worker = await t.worker()
  try {
    const id = await publicRun(t, worker, 12)
    // Rule set 13 asks each page a second time as desktop. Retries belong to the crawl.
    const requested: string[] = []
    const desktop: string[] = []
    const fetch: FetchPage = ({ path, device }) => {
      ;(device ? desktop : requested).push(path)
      if (path === '/artikel/2') return Promise.resolve({ ok: false, reason: 'unreachable' })
      if (path === '/artikel/3') return Promise.resolve({ ok: false, reason: 'redirect' })
      if (path === '/artikel/4')
        return Promise.resolve({ ok: false, reason: 'throttled', retryAfter: 5, status: 429 })
      return Promise.resolve(page(path, 8))
    }
    await processAudit(worker, samples(undefined, fetch), id, Date.now)
    // Two retries after 2 and 5 seconds, then the page is stored as failed.
    assert.equal(requested.filter((path) => path === '/artikel/2').length, 3)
    assert.equal(requested.filter((path) => path === '/artikel/3').length, 1)
    assert.equal(requested.filter((path) => path === '/artikel/4').length, 3)
    // The desktop pass never repeats a page and never asks a page without an answer.
    assert.equal(new Set(desktop).size, desktop.length)
    assert.ok(!desktop.includes('/artikel/2'))
    const audit = (
      await t.admin.query<{
        id: string
        crawl_stop: string | null
        crawl_failed: number
        crawl_failed_pages: { path: string; reason: string }[]
      }>(
        `SELECT a.id,a.crawl_stop,a.crawl_failed,a.crawl_failed_pages
         FROM data.audit a JOIN jobs.operation j ON j.result_id=a.id WHERE j.id=$1`,
        [id],
      )
    ).rows[0]
    assert.ok(audit)
    assert.equal(audit.crawl_failed, 2)
    assert.deepEqual(
      audit.crawl_failed_pages.toSorted((x, y) => x.path.localeCompare(y.path)),
      [
        { path: '/artikel/2', reason: 'unreachable' },
        { path: '/artikel/3', reason: 'redirect' },
      ],
    )
    // The path that kept answering 429 is an error page with that status.
    const statuses = (
      await t.admin.query<{ path: string; status: number }>(
        `SELECT u.path,p.status FROM data.audit_page p JOIN data.url_ref u ON u.id=p.url_id
         WHERE p.audit_id=$1 AND u.path IN ('/artikel/4','/artikel/8')`,
        [audit.id],
      )
    ).rows
    assert.deepEqual(
      statuses.toSorted((x, y) => x.path.localeCompare(y.path)),
      [
        { path: '/artikel/4', status: 429 },
        { path: '/artikel/8', status: 200 },
      ],
    )
  } finally {
    await worker.close()
  }
})

await test('query pages are stored, read back and counted when a path has more than 50 variants (rule set 8)', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const worker = await t.worker()
  try {
    const id = await publicRun(t, worker, 100)
    const requested: string[] = []
    const fetch: FetchPage = ({ path }) => {
      requested.push(path)
      const html =
        path === '/'
          ? Array.from(
              { length: 55 },
              (_, i) => '<a href="/liste?seite=' + i + '&utm_source=x">' + i + '</a>',
            ).join('') + '<a href="/liste?token=abc">x</a>'
          : '<html lang="de"><title>Liste ' + path + '</title></html>'
      return Promise.resolve({ ok: true, path, status: 200, redirects: 0, html })
    }
    await processAudit(worker, samples(undefined, fetch), id, Date.now)
    assert.ok(!requested.some((path) => /utm_|token/.test(path)))
    const { auditId } = await getOperation(t.app, owner, a, id)
    assert.ok(auditId)
    const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const actor = { ...owner, expectedAccess: scope.stamp }
    const timeline = await getAuditCrawlLog(
      t.app,
      actor,
      { workspaceId: a },
      { part: 'timeline', auditId },
    )
    assert.ok(timeline?.part === 'timeline')
    assert.equal(timeline.crawl?.variantsSkipped, 5)
    const pages = await getAuditCrawlLog(t.app, actor, { workspaceId: a }, { part: 'pages', auditId })
    assert.ok(pages?.part === 'pages')
    const stored = pages.rows.map((row) => row.path)
    assert.ok(stored.includes('/liste?seite=7'))
    assert.equal(stored.filter((path) => path.startsWith('/liste?')).length, 50)
    // A forged count is refused.
    await assert.rejects(
      t.admin.query(`SET ROLE cf_worker; SELECT data.store_crawl($1,'{"variantsSkipped":-1}'::jsonb)`, [
        id,
      ]),
    )
    await t.admin.query('RESET ROLE')
  } finally {
    await worker.close()
  }
})
