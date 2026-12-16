import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { AuditId, type OperationId } from '@crawlfoundry/contracts/access'
import { CrawlLogQuery } from '@crawlfoundry/contracts/audit-crawl-log'
import { PublicHttpsProfile, type Fetched, type FetchPage } from '@crawlfoundry/contracts/fetch'
import {
  auditPerformance,
  getAuditCrawlLog,
  getAuditInsights,
  getAuditStats,
  getOperation,
  startAudit,
} from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { installation, listScopes, work, type Database } from '@crawlfoundry/database'
import { maintain } from '@crawlfoundry/database/operator'
import { samples } from '@crawlfoundry/worker/sample'
import { labsIdle, storePerformance } from '../../apps/worker/src/lab-metrics.ts'
import { setup, type TestSystem } from '../setup.ts'

// Synthetic pages only. The fetch adapter never opens a connection. Every page
// links /kuendigen in its navigation, a page that asks not to be indexed.
const domain = 'garten.auditfixture'
const origin = 'https://' + domain
function page(path: string, size: number): Fetched {
  if (path === '/kuendigen')
    return {
      ok: true,
      path,
      status: 200,
      redirects: 0,
      html: '<html lang="de"><title>Kündigen</title><meta name="robots" content="noindex"><h1>Kündigen</h1></html>',
    }
  const n = path === '/' ? 0 : Number(path.split('/')[2])
  if (path !== '/' && !(n >= 1 && n <= size))
    return { ok: true, path, status: 404, html: '', redirects: 0 }
  const links = [1, 2, 3]
    .map((step) => n + step)
    .filter((next) => next <= size)
    .map((next) => '<a href="/artikel/' + next + '">Artikel ' + next + ' lesen</a>')
    .join('')
  return {
    ok: true,
    path,
    status: 200,
    redirects: n === 1 ? 1 : 0,
    elapsed: 40,
    html:
      '<html lang="de"><head><title>Gartenpflege Teil ' +
      n +
      '</title><script src="/app.js"></script><link rel="stylesheet" href="/s.css"></head><body>' +
      '<nav><a href="/kuendigen">Abo kündigen</a></nav><h1>Gartenpflege ' +
      n +
      '</h1><main><p>' +
      'Rasen, Beete und Hecken brauchen im Jahr unterschiedliche Pflege. '.repeat(10) +
      '</p>' +
      links +
      '</main></body></html>',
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
const count = async (t: TestSystem, sql: string, id: string) =>
  Number((await t.admin.query<{ n: string }>(sql, [id])).rows[0]?.n)
const journal = (t: TestSystem, id: OperationId) =>
  count(t, 'SELECT count(*) AS n FROM jobs.audit_crawl WHERE operation_id=$1', id)
const pulses = (t: TestSystem, id: OperationId) =>
  count(t, 'SELECT count(*) AS n FROM jobs.crawl_pulse WHERE operation_id=$1', id)

await test('a running crawl shows requests in flight, parallelism, outcomes and its series since the start', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const worker = await t.worker()
  // /artikel/40 hangs until the live state was read.
  let release = () => {}
  let running: Promise<unknown> = Promise.resolve()
  try {
    const id = await publicRun(t, worker, 150)
    const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const actor = { ...owner, expectedAccess: scope.stamp }
    const ask = (query: Record<string, string>) =>
      getAuditCrawlLog(t.app, actor, { workspaceId: a }, CrawlLogQuery.parse(query))
    const held = new Promise<void>((resolve) => (release = resolve))
    const fetch: FetchPage = async ({ path }) => {
      if (path === '/artikel/40') await held
      return page(path, 200)
    }
    running = processAudit(worker, samples(undefined, fetch), id, Date.now)
    while ((await journal(t, id)) < 35 || !(await pulses(t, id)))
      await new Promise((resolve) => setTimeout(resolve, 100))
    // Wait for a live state written while the request hangs.
    let live = await ask({ part: 'live', operationId: id })
    for (let i = 0; i < 60; i++) {
      if (live.part === 'live' && live.progress?.active?.some((r) => r.path === '/artikel/40')) break
      await new Promise((resolve) => setTimeout(resolve, 250))
      live = await ask({ part: 'live', operationId: id })
    }
    assert.ok(live.part === 'live' && live.progress)
    const progress = live.progress
    const hanging = progress.active?.find((request) => request.path === '/artikel/40')
    assert.ok(hanging, JSON.stringify(progress.active))
    assert.ok(hanging.ms >= 0 && hanging.startedAt <= Date.now())
    assert.ok(progress.concurrency)
    assert.ok(progress.concurrency.current >= 1)
    assert.ok(progress.concurrency.maximum >= progress.concurrency.current)
    assert.equal(progress.concurrency.limited, null)
    assert.ok(progress.outcomes)
    // /kuendigen and the redirected article 1 are among the answers.
    assert.equal(progress.outcomes.errors + progress.outcomes.failed, 0)
    assert.equal(progress.outcomes.redirected, 1)
    assert.ok(progress.outcomes.ok >= 30)
    assert.ok(progress.series && progress.series.length >= 1)
    const last = progress.series.at(-1)
    assert.ok(last && last.ok === progress.outcomes.ok + progress.outcomes.redirected)
    assert.ok(progress.updatedAt && progress.startedAt && progress.updatedAt >= progress.startedAt)

    // Only the worker writes the row and only for its own generation and effect.
    const readable = await t.admin.query<{ app: boolean; worker: boolean }>(
      `SELECT has_table_privilege('cf_app','jobs.crawl_pulse','SELECT') AS app,
       has_table_privilege('cf_worker','jobs.crawl_pulse','INSERT') AS worker`,
    )
    assert.deepEqual(readable.rows[0], { app: false, worker: false })
    const { concurrency, outcomes } = progress
    const forged = { v: 1 as const, at: Date.now(), active: [], series: [], concurrency, outcomes }
    assert.equal(await work.saveCrawlPulse(worker, { id, generation: 999 }, randomUUID(), forged), false)

    release()
    await running
    const { status } = await getOperation(t.app, owner, a, id)
    assert.equal(status, 'completed')
    // Every final state removes the live row with the journal.
    assert.equal(await pulses(t, id), 0)
  } finally {
    release()
    await running.catch(() => undefined)
    await worker.close()
  }
})

await test('a continued crawl keeps the resource counts of replayed pages, the lab weight and template links', async () => {
  await using t = await setup()
  const { a, b, owner } = t.fixture
  const lost = await t.worker()
  const next = await t.worker()
  const previous = process.env.CF_LAB_BROWSER
  process.env.CF_LAB_BROWSER = '0'
  try {
    const id = await publicRun(t, lost, 100)
    // The first process stops answering after 60 requests and loses its database.
    let requests = 0
    let hang = () => {}
    const hung = new Promise<void>((resolve) => (hang = resolve))
    const first: FetchPage = async ({ path }) => {
      if (++requests > 60) {
        await hung
        return { ok: false, reason: 'unreachable' }
      }
      return page(path, 200)
    }
    const running = processAudit(lost, samples(undefined, first), id, Date.now).catch(() => undefined)
    while ((await journal(t, id)) < 50) await new Promise((resolve) => setTimeout(resolve, 50))
    await lost.close()
    await t.admin.query('UPDATE jobs.operation SET lease_until=0 WHERE id=$1', [id])
    const second: FetchPage = ({ path }) => Promise.resolve(page(path, 200))
    await processAudit(next, samples(undefined, second), id, Date.now)
    hang()
    await running
    const errors: unknown[] = []
    await storePerformance(next, id, AbortSignal.timeout(60_000), (e) => errors.push(e))
    await labsIdle()
    assert.equal(errors.length, 0)
    const { auditId: published, status } = await getOperation(t.app, owner, a, id)
    assert.equal(status, 'completed')
    const auditId = AuditId.parse(published)
    // Every measured page has its counts, the replayed ones included.
    const pages = await count(
      t,
      `SELECT count(*) AS n FROM data.audit_page WHERE audit_id=$1 AND status=200 AND facts IS NOT NULL`,
      auditId,
    )
    const counted = await count(
      t,
      'SELECT count(*) AS n FROM data.audit_page_performance WHERE audit_id=$1 AND scripts=1 AND blocking_styles=1',
      auditId,
    )
    assert.equal(pages, 100)
    assert.equal(counted, pages - 1)

    // Two pages measured in the lab with their transferred bytes.
    const transfer = (scale: number) => ({
      total: 1000 * scale,
      document: 400 * scale,
      script: 300 * scale,
      stylesheet: 100 * scale,
      image: 200 * scale,
      font: 0,
      media: 0,
      fetch: 0,
      other: 0,
    })
    for (const [ordinal, scale] of [
      [0, 1],
      [1, 3],
    ] as const)
      await t.admin.query(
        `UPDATE data.audit_page_performance SET lab=jsonb_build_object('state','measured','score',80,
         'lcp',2000,'cls',0,'tbt',100,'fcp',1000,'ttfb',200,'transfer',$3::jsonb)
         WHERE audit_id=$1 AND ordinal=$2`,
        [auditId, ordinal, JSON.stringify(transfer(scale))],
      )
    const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const actor = { ...owner, expectedAccess: scope.stamp }
    const perf = (query: Record<string, string>) =>
      auditPerformance.getAuditPerformance(t.app, actor, { workspaceId: a, auditId }, query)
    const summary = await perf({ part: 'summary' })
    assert.ok(summary.part === 'summary')
    assert.deepEqual(summary.summary.lab.transfer, transfer(2))
    const sampled = await perf({ part: 'pages', lab: '1' })
    assert.ok(sampled.part === 'pages')
    assert.deepEqual(sampled.rows.map((row) => row.lab?.weight).toSorted(), [1000, 3000])

    // The run lists the template link once with its state and spread.
    const stats = await getAuditStats(t.app, actor, { workspaceId: a }, { part: 'repeated', auditId })
    assert.ok(stats.part === 'repeated')
    assert.equal(stats.links.length, 1)
    const [link] = stats.links
    assert.ok(link)
    assert.equal(link.path, '/kuendigen')
    assert.deepEqual(link.states, ['noindex'])
    assert.ok(link.pages >= 99, String(link.pages))
    // The page that lists it carries the link in its page detail.
    const detail = await getAuditInsights(
      t.app,
      actor,
      { workspaceId: a, auditId },
      { part: 'page', focus: link.urlId },
    )
    assert.ok(detail.part === 'page')
    assert.deepEqual(detail.page.facts?.links?.repeated, [
      { path: '/kuendigen', pages: link.pages, states: ['noindex'] },
    ])
    // Inventory windows stay without link details.
    const window = await getAuditInsights(
      t.app,
      actor,
      { workspaceId: a, auditId },
      { part: 'inventory' },
    )
    assert.ok(window.part === 'inventory')
    assert.ok(window.rows.every((row) => row.facts?.links === undefined))

    // Another site of the organization reads nothing of this run.
    const [foreign] = await t.app.read(owner, (tx) => listScopes(tx, b))
    assert.ok(foreign)
    await assert.rejects(
      getAuditStats(
        t.app,
        { ...owner, expectedAccess: foreign.stamp },
        { workspaceId: b },
        { part: 'repeated', auditId },
      ),
      { code: 'not_found' },
    )
  } finally {
    if (previous === undefined) delete process.env.CF_LAB_BROWSER
    else process.env.CF_LAB_BROWSER = previous
    await next.close()
    await lost.close().catch(() => undefined)
  }
})
