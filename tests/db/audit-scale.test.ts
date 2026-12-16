import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { cancelAudit, getOperation, policy, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import type { OperationId } from '@crawlfoundry/contracts/access'
import { auditRunBudget } from '@crawlfoundry/contracts/audit'
import { PublicHttpsProfile, crawlConnections, type FetchPage } from '@crawlfoundry/contracts/fetch'
import { installation, type Database } from '@crawlfoundry/database'
import { maintain } from '@crawlfoundry/database/operator'
import { samples } from '@crawlfoundry/worker/sample'
import { setup, type TestSystem } from '../setup.ts'

// Synthetic pages only. The fetch adapter never opens a connection.
const domain = 'garten.auditfixture'
const origin = 'https://' + domain
function site(size: number) {
  const requested: string[] = []
  let hook: (count: number) => void = () => {}
  const fetch: FetchPage = ({ path }) => {
    requested.push(path)
    hook(requested.length)
    const n = path === '/' ? 0 : Number(path.split('/')[2])
    if (path !== '/' && !(n >= 1 && n <= size))
      return Promise.resolve({ ok: true, path, status: 404, html: '', redirects: 0 })
    const links = [1, 2, 3, 7]
      .map((step) => n + step)
      .filter((next) => next <= size)
      .map((next) => '<a href="/artikel/' + next + '">Artikel ' + next + ' lesen</a>')
      .join('')
    return Promise.resolve({
      ok: true,
      path,
      status: 200,
      redirects: 0,
      html:
        '<html lang="de"><title>Gartenpflege Teil ' +
        n +
        '</title><meta name="description" content="Tipps zur Gartenpflege, Teil ' +
        n +
        '"><h1>Gartenpflege ' +
        n +
        '</h1><nav><a href="/">Start</a><a href="/artikel/1">Erster Artikel</a></nav><main><p>' +
        'Rasen, Beete und Hecken brauchen im Jahr unterschiedliche Pflege. '.repeat(20) +
        '</p>' +
        links +
        '</main><footer><a href="/">Impressum</a></footer></html>',
    })
  }
  return {
    fetch,
    requested,
    on: (next: (count: number) => void) => {
      hook = next
    },
  }
}

// An ordinary free run becomes a confirmed public HTML audit with a pinned owner
// check, as jobs.pin_public_https records it after a successful proof.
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
const status = async (t: TestSystem, id: OperationId) =>
  (
    await t.admin.query<{ status: string; reason: string | null }>(
      'SELECT status,reason FROM jobs.operation WHERE id=$1',
      [id],
    )
  ).rows[0]
const journal = async (t: TestSystem, id: OperationId) =>
  Number(
    (
      await t.admin.query<{ n: string }>(
        'SELECT count(*) AS n FROM jobs.audit_crawl WHERE operation_id=$1',
        [id],
      )
    ).rows[0]?.n,
  )

await test('a restarted worker continues a large public audit without checking a page twice', async () => {
  await using t = await setup()
  const worker = await t.worker()
  try {
    const id = await publicRun(t, worker, 400)
    const pages = site(600)
    const source = samples(undefined, pages.fetch)
    const shutdown = new AbortController()
    pages.on((count) => {
      if (count === 150) shutdown.abort()
    })
    await processAudit(worker, source, id, Date.now, shutdown.signal)
    // A controlled shutdown leaves the job and its journal to the next worker.
    assert.equal((await status(t, id))?.status, 'running')
    const recorded = await journal(t, id)
    assert.ok(recorded >= 148 && recorded <= 150, String(recorded))
    const size = (
      await t.admin.query<{ bytes: string }>(
        'SELECT sum(pg_column_size(entry)) AS bytes FROM jobs.audit_crawl WHERE operation_id=$1',
        [id],
      )
    ).rows[0]?.bytes
    console.log('journal bytes per page ' + Math.round(Number(size) / recorded))
    // The progress display reads checked and planned pages for the owner only.
    const shown = await getOperation(t.app, t.fixture.owner, t.fixture.a, id)
    assert.ok(shown.progress && shown.progress.checked === recorded, JSON.stringify(shown.progress))
    assert.ok(shown.progress.planned >= shown.progress.checked && shown.progress.planned <= 400)
    // Another organization sees neither the run nor its progress.
    await assert.rejects(getOperation(t.app, t.fixture.other, t.fixture.a, id))
    await assert.rejects(getOperation(t.app, t.fixture.other, t.fixture.c, id))
    const before = pages.requested.length
    await t.admin.query('UPDATE jobs.operation SET lease_until=0 WHERE id=$1', [id])
    await processAudit(worker, source, id)
    assert.deepEqual(await status(t, id), { status: 'completed', reason: null })
    const again = pages.requested.slice(before)
    const repeated = again.filter((path) => pages.requested.slice(0, before).includes(path))
    // Only requests in flight at the stop repeat, at most one per host connection.
    assert.ok(repeated.length <= crawlConnections.maximum, repeated.join(','))
    const audit = (
      await t.admin.query<{ pages_checked: number; coverage: string; interrupted: boolean }>(
        'SELECT a.pages_checked,a.coverage,a.interrupted FROM data.audit a JOIN jobs.operation j ON j.result_id=a.id WHERE j.id=$1',
        [id],
      )
    ).rows[0]
    assert.equal(audit?.pages_checked, 400)
    assert.equal(audit?.interrupted, false)
    // Every final state removes the journal and the checkpoint.
    assert.equal(await journal(t, id), 0)
    assert.equal(
      (await t.admin.query('SELECT FROM jobs.audit_progress WHERE operation_id=$1', [id])).rowCount,
      0,
    )
    // Stored size per page after compaction of this single run.
    const sizes = await t.admin.query<{ name: string; bytes: string }>(
      `SELECT n.nspname||'.'||c.relname AS name,pg_total_relation_size(c.oid) AS bytes FROM pg_class c
       JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('data','jobs') AND c.relkind='r'
       AND c.relname IN ('audit','audit_page','url_ref','graph','link_block','link','audit_crawl','audit_progress')
       ORDER BY 1`,
    )
    const payload = await t.admin.query<{ facts: string; issues: string }>(
      `SELECT sum(pg_column_size(facts)) AS facts,sum(pg_column_size(issues)) AS issues
       FROM data.audit_page WHERE workspace_id=$1`,
      [t.fixture.a],
    )
    console.log(JSON.stringify({ tables: sizes.rows, payloadPer400Pages: payload.rows[0] }, null, 0))
  } finally {
    await worker.close()
  }
})

// Every page repeats a navigation of 60 and a footer of 30 links, as real sites do.
function templated(size: number): FetchPage {
  const to = (n: number) => '<a href="/artikel/' + n + '">Artikel ' + n + '</a>'
  const block = (from: number, count: number) =>
    Array.from({ length: count }, (_, i) => to(from + i)).join('')
  return ({ path }) => {
    const n = path === '/' ? 0 : Number(path.split('/')[2])
    if (path !== '/' && !(n >= 1 && n <= size))
      return Promise.resolve({ ok: true, path, status: 404, html: '', redirects: 0 })
    return Promise.resolve({
      ok: true,
      path,
      status: 200,
      redirects: 0,
      html:
        '<html lang="de"><title>Gartenpflege Teil ' +
        n +
        '</title><h1>Gartenpflege ' +
        n +
        '</h1><nav>' +
        block(1, 60) +
        '</nav><main><p>' +
        'Rasen, Beete und Hecken brauchen Pflege. '.repeat(20) +
        '</p>' +
        block(n + 1, Math.max(0, Math.min(10, size - n))) +
        '</main><footer>' +
        block(61, 30) +
        '</footer></html>',
    })
  }
}

await test('a large run publishes while the planner statistics still describe small runs', async () => {
  await using t = await setup()
  const worker = await t.worker()
  try {
    // An earlier small run leaves statistics in which a run has only a few links.
    const small = await startAudit(t.app, t.fixture.owner, t.fixture.b, randomUUID(), {
      mode: 'sample',
      pageLimit: 25,
    })
    await processAudit(worker, samples(), small.operationId)
    assert.equal((await status(t, small.operationId))?.status, 'completed')
    await t.admin.query('ANALYZE data.audit_edge,data.edge_template,data.audit_page,data.url_ref')
    const id = await publicRun(t, worker, 500)
    // Nested loops over the link templates took longer than the statement timeout.
    await processAudit(worker, samples(undefined, templated(600)), id)
    assert.deepEqual(await status(t, id), { status: 'completed', reason: null })
    const audit = (
      await t.admin.query<{ pages_checked: number; stats: { checked: number } | null }>(
        'SELECT a.pages_checked,a.stats FROM data.audit a JOIN jobs.operation j ON j.result_id=a.id WHERE j.id=$1',
        [id],
      )
    ).rows[0]
    assert.equal(audit?.pages_checked, 500)
    assert.equal(audit?.stats?.checked, 500)
  } finally {
    await worker.close()
  }
})

await test('a user cancellation stops a large public audit and publishes nothing', async () => {
  await using t = await setup()
  const worker = await t.worker()
  try {
    const id = await publicRun(t, worker, 300)
    const pages = site(600)
    let cancelling: Promise<unknown> | undefined
    pages.on((count) => {
      if (count === 40)
        cancelling = cancelAudit(t.app, t.fixture.owner, t.fixture.a, id, { confirmed: true })
    })
    await processAudit(worker, samples(undefined, pages.fetch), id)
    await cancelling
    assert.equal((await status(t, id))?.status, 'cancelled')
    assert.ok(pages.requested.length <= 45, String(pages.requested.length))
    assert.equal(await journal(t, id), 0)
  } finally {
    await worker.close()
  }
})

await test('the database admits 5,000 pages only with an owner check and scales its window', async () => {
  await using t = await setup()
  const worker = await t.worker()
  try {
    const id = await publicRun(t, worker, 5000)
    const allowed = async () =>
      (
        await t.admin.query<{ ok: boolean }>(
          `SELECT set_config('cf.epoch',$2,false),set_config('cf.policy',$3,false),jobs.target_authorized($1) AS ok`,
          [id, t.epoch, policy],
        )
      ).rows[0]?.ok
    assert.equal(await allowed(), true)
    await t.admin.query(
      `UPDATE jobs.operation SET input='{"mode":"http","pageLimit":5001}' WHERE id=$1`,
      [id],
    )
    assert.equal(await allowed(), false)
    // The owner check stays valid for three minutes plus the run budget.
    const budget = async (input: object) =>
      Number(
        (await t.admin.query<{ ms: string }>('SELECT jobs.run_budget($1) AS ms', [input])).rows[0]?.ms,
      )
    assert.equal(await budget({ mode: 'http', pageLimit: 5000 }), auditRunBudget({ pageLimit: 5000 }))
    assert.equal(await budget({ mode: 'http', pageLimit: 2 }), auditRunBudget({ pageLimit: 2 }))
    assert.equal(
      await budget({ mode: 'http', pageLimit: 10, render: true }),
      auditRunBudget({ pageLimit: 10, render: true }),
    )
    await t.admin.query(
      `UPDATE jobs.operation SET input='{"mode":"http","pageLimit":5000}',
       owner_verified_at=floor(extract(epoch FROM clock_timestamp())*1000)-180000-$2::bigint-1000 WHERE id=$1`,
      [id, auditRunBudget({ pageLimit: 5000 })],
    )
    assert.equal(await allowed(), false)
    // Starts without an owner check stay at 100 pages.
    await assert.rejects(
      startAudit(t.app, t.fixture.owner, t.fixture.b, randomUUID(), { mode: 'sample', pageLimit: 101 }),
    )
    await t.admin.query('UPDATE app.workspace SET offline=false WHERE id=$1', [t.fixture.b])
    const sample = await startAudit(t.app, t.fixture.owner, t.fixture.b, randomUUID(), {
      mode: 'sample',
      pageLimit: 100,
    })
    assert.ok(sample.operationId)
  } finally {
    await worker.close()
  }
})
