import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { cancelAudit, getOperation, policy, startAudit } from '@crawlfoundry/core'
import { processAudit, type AuditSource } from '@crawlfoundry/core/worker'
import type { OperationId } from '@crawlfoundry/contracts/access'
import { auditRunBudget } from '@crawlfoundry/contracts/audit'
import { hostConnections, type FetchPage } from '@crawlfoundry/contracts/fetch'
import { samples } from '@crawlfoundry/worker/sample'
import { setup, type TestSystem } from '../setup.ts'
import { publicRun } from './audit-public-run.ts'

// Synthetic pages only. The fetch adapter never opens a connection.
function site(size: number) {
  // Page requests of the crawl itself. A public crawl also fetches some pages
  // as desktop (rule set 13). Those are counted apart, since the journal and
  // the page count follow the mobile crawl.
  const requested: string[] = []
  const desktop: string[] = []
  let hook: (count: number) => void = () => {}
  const fetch: FetchPage = ({ path, device, resource }) => {
    if (device) desktop.push(path)
    else if (!resource) {
      requested.push(path)
      hook(requested.length)
    }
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
    desktop,
    on: (next: (count: number) => void) => {
      hook = next
    },
  }
}

// An ordinary free run becomes a confirmed public HTML audit with a pinned owner
// check, as jobs.pin_public_https records it after a successful proof.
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
    // Prefetch and device checks can run ahead of the persisted page count.
    // Stop only after the actual journal write has committed.
    const first: AuditSource = {
      ...source,
      run(...args) {
        const journal = args[6]?.journal
        assert.ok(journal)
        const { record } = journal
        journal.record = async (position, entry) => {
          const saved = await record(position, entry)
          if (position === 149 && saved) shutdown.abort()
          return saved
        }
        return source.run(...args)
      },
    }
    await processAudit(worker, first, id, Date.now, shutdown.signal)
    // A controlled shutdown leaves the job and its journal to the next worker.
    assert.equal((await status(t, id))?.status, 'running')
    const { rows } = await t.admin.query<{ path: string; bytes: number }>(
      "SELECT entry->>'path' AS path,pg_column_size(entry) AS bytes FROM jobs.audit_crawl WHERE operation_id=$1",
      [id],
    )
    const stored = new Set(rows.map((row) => row.path))
    assert.equal(rows.length, 150)
    assert.equal(stored.size, 150)
    assert.ok(pages.desktop.length > 0)
    const size = rows.reduce((sum, row) => sum + row.bytes, 0)
    console.log('journal bytes per page ' + Math.round(size / rows.length))
    // The progress display reads checked and planned pages for the owner only.
    const shown = await getOperation(t.app, t.fixture.owner, t.fixture.a, id)
    assert.ok(shown.progress && shown.progress.checked === rows.length, JSON.stringify(shown.progress))
    assert.ok(shown.progress.planned >= shown.progress.checked && shown.progress.planned <= 400)
    // Another organization sees neither the run nor its progress.
    await assert.rejects(getOperation(t.app, t.fixture.other, t.fixture.a, id))
    await assert.rejects(getOperation(t.app, t.fixture.other, t.fixture.c, id))
    const before = new Set(pages.requested)
    assert.equal(before.size, pages.requested.length)
    for (const path of stored) assert.ok(before.has(path))
    const pending = pages.requested.filter((path) => !stored.has(path))
    assert.ok(pending.length <= hostConnections(process.env.CF_CRAWL_CONNECTIONS))
    const controls = pages.desktop.length
    await t.admin.query('UPDATE jobs.operation SET lease_until=0 WHERE id=$1', [id])
    await processAudit(worker, source, id)
    assert.deepEqual(await status(t, id), { status: 'completed', reason: null })
    // Only the in-flight, uncommitted paths must be fetched again. Late device
    // controls of new pages are not additional primary pages.
    const resumed = pages.requested.slice(before.size)
    const primary = resumed.slice(0, 250)
    const extra = resumed.slice(250)
    const desktop = pages.desktop.slice(controls)
    assert.equal(new Set(primary).size, 250)
    assert.deepEqual(new Set(primary.filter((path) => before.has(path))), new Set(pending))
    assert.equal(new Set(extra).size, extra.length)
    for (const path of extra) assert.ok(primary.includes(path) && desktop.includes(path))
    const audit = (
      await t.admin.query<{ pages_checked: number; requests: number; interrupted: boolean }>(
        "SELECT a.pages_checked,(a.device->>'requests')::int AS requests,a.interrupted FROM data.audit a JOIN jobs.operation j ON j.result_id=a.id WHERE j.id=$1",
        [id],
      )
    ).rows[0]
    assert.equal(audit?.pages_checked, 400)
    assert.equal(audit?.requests, desktop.length + extra.length)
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
  // Retention must not inherit the link graph's restriction. Verify the
  // function-local settings without prescribing a plan or a runtime.
  const unexpected = await t.admin.query(`
    SELECT f.signature FROM (VALUES
      ('data.persist_pages(uuid,jsonb)', 'enable_nestloop=off'),
      ('data.compact(uuid)', 'enable_nestloop=on'),
      ('data.run_stats_base(uuid,uuid)', 'enable_nestloop=off')
    ) f(signature,setting)
    JOIN pg_proc p ON p.oid=f.signature::regprocedure
    WHERE (f.setting=ANY(p.proconfig)) IS NOT TRUE`)
  assert.deepEqual(unexpected.rows, [])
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
