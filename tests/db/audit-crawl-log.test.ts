import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import type { OperationId } from '@crawlfoundry/contracts/access'
import { PublicHttpsProfile, type Fetched, type FetchPage } from '@crawlfoundry/contracts/fetch'
import { installation, type Database } from '@crawlfoundry/database'
import { maintain } from '@crawlfoundry/database/operator'
import { samples } from '@crawlfoundry/worker/sample'
import { setup, type TestSystem } from '../setup.ts'

// Synthetic pages only. The fetch adapter never opens a connection.
const domain = 'garten.auditfixture'
const origin = 'https://' + domain
function page(path: string, size: number): Fetched {
  const n = path === '/' ? 0 : Number(path.split('/')[2])
  if (path !== '/' && !(n >= 1 && n <= size)) return { ok: true, path, status: 404, html: '', redirects: 0 }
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
  const { operationId } = await startAudit(t.app, owner, a, randomUUID(), { mode: 'sample', pageLimit: 2 })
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
    (await t.admin.query<{ n: string }>('SELECT count(*) AS n FROM jobs.audit_crawl WHERE operation_id=$1', [id]))
      .rows[0]?.n,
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
    const second: FetchPage = ({ path }) => {
      requested.push(path)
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
