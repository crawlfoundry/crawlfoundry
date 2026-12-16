import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { CrawlLogQuery, type AuditCrawlLog } from '@crawlfoundry/contracts/audit-crawl-log'
import type { OperationId } from '@crawlfoundry/contracts/access'
import { PublicHttpsProfile, type Fetched, type FetchPage } from '@crawlfoundry/contracts/fetch'
import { getAuditCrawlLog, getOperation, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { installation, listScopes, type Database } from '@crawlfoundry/database'
import { maintain } from '@crawlfoundry/database/operator'
import { samples } from '@crawlfoundry/worker/sample'
import { setup, type TestSystem } from '../setup.ts'

// Synthetic pages only. The fetch adapter never opens a connection.
const domain = 'garten.auditfixture'
const origin = 'https://' + domain
const size = 120
function page(path: string): Fetched {
  const n = path === '/' ? 0 : Number(path.split('/')[2])
  if (path !== '/' && !(n >= 1 && n <= size))
    return { ok: true, path, status: 404, html: '', redirects: 0 }
  const links = [1, 2, 3, 9]
    .map((step) => '<a href="/artikel/' + (n + step) + '">Artikel ' + (n + step) + ' lesen</a>')
    .join('')
  return {
    ok: true,
    path,
    status: 200,
    redirects: n % 25 === 1 ? 1 : 0,
    elapsed: 40 + (n % 7),
    html:
      '<html lang="de"><title>Gartenpflege Teil ' +
      n +
      '</title><h1>Gartenpflege ' +
      n +
      '</h1><main><p>' +
      'Rasen, Beete und Hecken brauchen im Jahr unterschiedliche Pflege. '.repeat(10) +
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

await test('members read the live state, request log, timeline and history of a crawl', async () => {
  await using t = await setup()
  const { a, b, owner, other } = t.fixture
  const worker = await t.worker()
  try {
    const id = await publicRun(t, worker, 150)
    const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const actor = { ...owner, expectedAccess: scope.stamp }
    const ask = (query: Record<string, string>) =>
      getAuditCrawlLog(t.app, actor, { workspaceId: a }, CrawlLogQuery.parse(query))

    // The crawl waits after 40 requests until the live state was read.
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    let requests = 0
    const fetch: FetchPage = async ({ path }) => {
      if (++requests > 40) await held
      return page(path)
    }
    const running = processAudit(worker, samples(undefined, fetch), id, Date.now)
    while ((await journal(t, id)) < 35) await new Promise((resolve) => setTimeout(resolve, 50))
    const live = await ask({ part: 'live', operationId: id })
    assert.ok(live.part === 'live' && live.progress)
    const progress = live.progress
    assert.equal(progress.pageLimit, 150)
    assert.ok(progress.checked >= 35 && progress.checked <= 40, String(progress.checked))
    assert.ok(progress.planned >= progress.checked)
    assert.equal(progress.queued, progress.planned - progress.checked)
    assert.equal(progress.recent.length, 20)
    assert.equal(progress.errors + progress.failed, 0)
    assert.ok(progress.perSecond > 0)
    assert.ok(progress.startedAt && progress.lastAt && progress.lastAt >= progress.startedAt)
    assert.ok(progress.recent.every((r) => r.status === 200 && r.ms !== null && r.fetchedAt !== null))
    // Newest request first.
    const times = progress.recent.map((r) => r.fetchedAt ?? 0)
    assert.deepEqual(
      times,
      [...times].sort((x, y) => y - x),
    )

    // Tenant boundaries for a running crawl: another site sees no progress,
    // another organization and a foreign access stamp are refused.
    const [foreign] = await t.app.read(owner, (tx) => listScopes(tx, b))
    assert.ok(foreign)
    const elsewhere = await getAuditCrawlLog(
      t.app,
      { ...owner, expectedAccess: foreign.stamp },
      { workspaceId: b },
      { part: 'live', operationId: id },
    )
    assert.ok(elsewhere.part === 'live' && elsewhere.progress === null)
    await assert.rejects(
      getAuditCrawlLog(t.app, other, { workspaceId: a }, { part: 'live', operationId: id }),
    )
    await assert.rejects(
      getAuditCrawlLog(
        t.app,
        { ...owner, expectedAccess: foreign.stamp },
        { workspaceId: a },
        { part: 'live', operationId: id },
      ),
      { code: 'forbidden' },
    )
    await assert.rejects(
      getAuditCrawlLog(t.app, owner, { workspaceId: a }, { part: 'live', operationId: id }),
      { code: 'forbidden' },
    )

    release()
    await running
    const { auditId, status } = await getOperation(t.app, owner, a, id)
    assert.equal(status, 'completed')
    assert.ok(auditId)
    const done = await ask({ part: 'live', operationId: id })
    assert.ok(done.part === 'live' && done.progress === null)

    // The request log in fetch order across cursor pages, both directions.
    const read = async (order: 'asc' | 'desc') => {
      const rows: Extract<AuditCrawlLog, { part: 'pages' }>['rows'] = []
      let cursor: string | null | undefined
      let total: number
      do {
        const result = await ask({ part: 'pages', auditId, order, ...(cursor ? { cursor } : {}) })
        assert.ok(result.part === 'pages')
        total = result.total
        assert.equal(result.logged, total)
        rows.push(...result.rows)
        cursor = result.next
      } while (cursor)
      return { rows, total }
    }
    const oldest = await read('asc')
    assert.ok(oldest.total > 100, String(oldest.total))
    assert.equal(oldest.rows.length, oldest.total)
    assert.equal(new Set(oldest.rows.map((r) => r.ordinal)).size, oldest.total)
    const fetched = oldest.rows.map((r) => r.fetchedAt ?? 0)
    assert.deepEqual(
      fetched,
      [...fetched].sort((x, y) => x - y),
    )
    const newest = await read('desc')
    assert.deepEqual(
      newest.rows.map((r) => r.ordinal),
      oldest.rows.map((r) => r.ordinal).reverse(),
    )
    const entry = oldest.rows.find((r) => r.ordinal === 0)
    assert.equal(entry?.depth, 0)
    assert.equal(entry?.path, '/')
    assert.ok(oldest.rows.every((r) => r.ms !== null && r.tries === 1 && r.rendered === false))
    const ok = oldest.rows.filter((r) => r.status === 200)
    assert.ok(ok.every((r) => r.bytes !== null && r.bytes > 0 && r.depth !== null && r.depth >= 0))
    assert.ok(oldest.rows.some((r) => r.hops === 1))
    await assert.rejects(ask({ part: 'pages', auditId, cursor: '999999999999999-0' }), {
      code: 'not_found',
    })

    // At most 120 contiguous slots of whole minutes covering every logged page.
    const timeline = await ask({ part: 'timeline', auditId })
    assert.ok(timeline.part === 'timeline')
    assert.equal(timeline.logged, oldest.total)
    assert.equal(timeline.bucket % 60000, 0)
    assert.ok(timeline.points.length >= 1 && timeline.points.length <= 120)
    assert.equal(
      timeline.points.reduce((sum, p) => sum + p.pages, 0),
      oldest.total,
    )
    assert.equal(
      timeline.points.reduce((sum, p) => sum + p.ok + p.redirected + p.clientError + p.serverError, 0),
      oldest.total,
    )
    assert.ok(timeline.median !== null && timeline.p90 !== null && timeline.p90 >= timeline.median)
    assert.equal(timeline.crawl?.mode, 'links')
    assert.equal(timeline.crawl?.stop, null)

    // Run history with figures, score and duration.
    const history = await ask({ part: 'history' })
    assert.ok(history.part === 'history')
    assert.equal(history.next, null)
    const run = history.runs.find((r) => r.auditId === auditId)
    assert.ok(run)
    assert.equal(run.pagesChecked, oldest.total)
    // The run time covers every request of the log.
    assert.ok(timeline.startedAt !== null && timeline.endedAt !== null)
    assert.ok(run.duration !== null && run.duration >= timeline.endedAt - timeline.startedAt)
    assert.ok(run.health !== null)
    assert.ok(run.hints !== null)

    // Published runs stay in their organization and site.
    const onB = { ...owner, expectedAccess: foreign.stamp }
    for (const query of [{ part: 'pages', auditId } as const, { part: 'timeline', auditId } as const]) {
      await assert.rejects(getAuditCrawlLog(t.app, other, { workspaceId: a }, query))
      await assert.rejects(getAuditCrawlLog(t.app, onB, { workspaceId: b }, query), {
        code: 'not_found',
      })
    }
    await assert.rejects(getAuditCrawlLog(t.app, other, { workspaceId: a }, { part: 'history' }))
    const historyB = await getAuditCrawlLog(t.app, onB, { workspaceId: b }, { part: 'history' })
    assert.ok(historyB.part === 'history' && historyB.runs.every((r) => r.auditId !== auditId))
  } finally {
    await worker.close()
  }
})
