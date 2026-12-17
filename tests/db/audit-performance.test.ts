import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { auditPerformance, getOperation, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { PublicHttpsProfile, type Fetched, type FetchPage } from '@crawlfoundry/contracts/fetch'
import {
  auditPerformance as labStore,
  installation,
  listScopes,
  type Database,
} from '@crawlfoundry/database'
import type { LabMeasurement } from '@crawlfoundry/contracts/audit-performance'
import type { OperationId } from '@crawlfoundry/contracts/access'
import { maintain } from '@crawlfoundry/database/operator'
import { samples } from '@crawlfoundry/worker/sample'
import { labsIdle, storePerformance } from '../../apps/worker/src/lab-metrics.ts'
import { setup, type TestSystem } from '../setup.ts'

// Synthetic pages only. The fetch adapter never opens a connection and the lab
// "browser" is this Node binary, so every lab page ends as not measured.
const domain = 'garten.auditfixture'
const origin = 'https://' + domain
function page(path: string, size: number): Fetched {
  const n = path === '/' ? 0 : Number(path.split('/')[2])
  if (path !== '/' && !(n >= 1 && n <= size))
    return { ok: true, path, status: 404, html: '', redirects: 0 }
  const links = [1, 2, 3]
    .map((step) => n + step)
    .filter((next) => next <= size)
    .map((next) => '<a href="/artikel/' + next + '">Artikel ' + next + '</a>')
    .join('')
  return {
    ok: true,
    path,
    status: 200,
    redirects: 0,
    elapsed: 40 + (n % 9) * 100,
    html:
      '<html lang="de"><head><title>Garten ' +
      n +
      '</title><script src="/app.js"></script><link rel="stylesheet" href="/s.css">' +
      (n % 2 ? '<script src="https://cdn.other.example/x.js" async></script>' : '') +
      '</head><body><h1>Garten ' +
      n +
      '</h1><img src="/bild.png"><main>' +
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

await test('a published crawl keeps compact performance counts, a lab state and scoped reads', async () => {
  await using t = await setup()
  const { a, b, owner, reader, other } = t.fixture
  const worker = await t.worker()
  const previous = process.env.CF_LAB_BROWSER
  process.env.CF_LAB_BROWSER = process.execPath
  // The lab is its own service now. An endpoint nobody listens on keeps the expected failed state.
  const lab = { urls: process.env.CF_LAB_URLS, secret: process.env.CF_LAB_SECRET }
  process.env.CF_LAB_URLS = 'http://127.0.0.1:9'
  process.env.CF_LAB_SECRET = 'test-lab-secret-test-lab-secret-0000'
  try {
    // The owner raises the lab sample before the run. Readers may not.
    const settings = await auditPerformance.setPerformanceSettings(t.app, owner, a, { labPages: 12 })
    assert.equal(settings.labPages, 12)
    await assert.rejects(auditPerformance.setPerformanceSettings(t.app, reader, a, { labPages: 50 }))
    await assert.rejects(auditPerformance.setPerformanceSettings(t.app, owner, a, { labPages: 101 }))

    const id = await publicRun(t, worker, 300)
    const fetch: FetchPage = ({ path }) => Promise.resolve(page(path, 300))
    const errors: unknown[] = []
    await processAudit(worker, samples(undefined, fetch), id, Date.now)
    await storePerformance(worker, id, AbortSignal.timeout(60_000), (e) => errors.push(e))
    await labsIdle()
    assert.equal(errors.length, 0)
    // A second call for the same operation stores nothing again.
    await storePerformance(worker, id, AbortSignal.timeout(60_000), (e) => errors.push(e))

    const { auditId } = await getOperation(t.app, owner, a, id)
    // The run setup changed the domain, so read the current access stamp.
    const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const actor = { ...owner, expectedAccess: scope.stamp }
    assert.ok(auditId)
    const stored = (
      await t.admin.query<{ rows: string; bytes: string; lab: string; state: string; pages: number }>(
        `SELECT count(*) AS rows,sum(pg_column_size(f.*)) AS bytes,count(lab) AS lab,
         max(r.lab_state) AS state,max(r.lab_pages) AS pages
         FROM data.audit_page_performance f JOIN data.audit_performance r USING (workspace_id,audit_id)
         WHERE f.audit_id=$1`,
        [auditId],
      )
    ).rows[0]
    assert.ok(stored)
    assert.equal(Number(stored.rows), 300)
    // Without a usable browser all twelve sample pages are stored as not measured.
    assert.equal(Number(stored.lab), 12)
    assert.equal(stored.state, 'failed')
    assert.equal(stored.pages, 12)
    console.log(JSON.stringify({ performanceBytesPerPage: Number(stored.bytes) / 300 }))

    const ask = (query: Record<string, string>) =>
      auditPerformance.getAuditPerformance(t.app, actor, { workspaceId: a, auditId }, query)
    const summary = await ask({ part: 'summary' })
    assert.ok(summary.part === 'summary')
    assert.equal(summary.summary.pages, 300)
    assert.equal(summary.summary.recorded, 300)
    assert.equal(summary.summary.resources.blockingScripts, 1)
    assert.equal(summary.summary.resources.blockingStyles, 1)
    assert.equal(summary.summary.resources.thirdParty, 0.5)
    assert.equal(summary.summary.elapsed.measured, 300)
    assert.equal(summary.summary.lab.state, 'failed')
    assert.equal(summary.summary.lab.failed, 12)
    assert.equal(summary.summary.lab.score, null)
    assert.deepEqual(
      summary.summary.templates.map((g) => [g.template, g.pages]),
      [
        ['/artikel/*', 299],
        ['/', 1],
      ],
    )

    const list = await ask({ part: 'pages', sort: 'elapsed', page: '2' })
    assert.ok(list.part === 'pages')
    assert.equal(list.total, 300)
    assert.equal(list.rows.length, 100)
    const first = await ask({ part: 'pages', sort: 'elapsed' })
    assert.ok(first.part === 'pages')
    assert.equal(first.rows[0]?.elapsed, 840)
    const sampled = await ask({ part: 'pages', lab: '1' })
    assert.ok(sampled.part === 'pages')
    assert.equal(sampled.total, 12)
    const home = sampled.rows.find((row) => row.path === '/')
    assert.ok(home)
    const detail = await ask({ part: 'page', urlId: home.urlId })
    assert.ok(detail.part === 'page')
    assert.equal(detail.detail?.state, 'failed')
    assert.deepEqual(detail.row.resources?.blockingScripts, 1)

    // Other workspaces, other organizations and forged worker writes are refused.
    await assert.rejects(
      auditPerformance.getAuditPerformance(
        t.app,
        actor,
        { workspaceId: b, auditId },
        { part: 'summary' },
      ),
    )
    await assert.rejects(
      auditPerformance.getAuditPerformance(
        t.app,
        { ...other, expectedAccess: scope.stamp },
        { workspaceId: a, auditId },
        { part: 'summary' },
      ),
    )
    await assert.rejects(
      t.admin.query(`SET ROLE cf_worker; SELECT data.store_audit_lab($1,$2,'{}'::jsonb)`, [
        id,
        randomUUID(),
      ]),
    )
    await t.admin.query('RESET ROLE')
  } finally {
    if (lab.urls === undefined) delete process.env.CF_LAB_URLS
    else process.env.CF_LAB_URLS = lab.urls
    if (lab.secret === undefined) delete process.env.CF_LAB_SECRET
    else process.env.CF_LAB_SECRET = lab.secret
    if (previous === undefined) delete process.env.CF_LAB_BROWSER
    else process.env.CF_LAB_BROWSER = previous
    await worker.close()
  }
})

const measured = (measuredAt: number): LabMeasurement => ({
  state: 'measured',
  measuredAt,
  score: 91,
  ttfb: 100,
  fcp: 900,
  lcp: 1500,
  cls: 0,
  tbt: 10,
  tti: 2000,
  domContentLoaded: 800,
  load: 1600,
  mainThread: { total: 300, script: 100, layout: 50, style: 20 },
  longTasks: 0,
  domElements: 120,
  requests: 4,
  blocked: 0,
  transfer: {
    total: 10,
    document: 10,
    script: 0,
    stylesheet: 0,
    image: 0,
    font: 0,
    media: 0,
    fetch: 0,
    other: 0,
  },
  document: { status: 200, transfer: 10, html: 10, encoding: null, cacheControl: null, protocol: null },
  lcpElement: null,
  lcpPhases: null,
  diagnostics: { renderBlocking: [], cache: [], images: [] },
})

await test('lab runs queue, store each page at once, reuse fresh results, supersede waiting runs and expire', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const worker = await t.worker()
  try {
    const fetch: FetchPage = ({ path }) => Promise.resolve(page(path, 4))
    const run = async () => {
      // publicRun takes the workspace offline for its approval. The next run starts online.
      await t.admin.query('UPDATE app.workspace SET offline=false WHERE id=$1', [a])
      const id = await publicRun(t, worker, 5)
      await processAudit(worker, samples(undefined, fetch), id, Date.now)
      const effect = (
        await t.admin.query<{ effect: string }>(
          'SELECT effect_id::text AS effect FROM jobs.intent WHERE operation_id=$1',
          [id],
        )
      ).rows[0]?.effect
      assert.ok(effect)
      const counts = (path: string): [string, ...number[]] => [path, ...Array<number>(11).fill(0)]
      const stored = await labStore.store(worker, id, effect, {
        lab: true,
        pages: [counts('/'), counts('/artikel/1')],
      })
      assert.equal(stored?.stored, true)
      return { id, effect }
    }
    const state = async (id: OperationId) =>
      (
        await t.admin.query<{ state: string }>(
          `SELECT r.lab_state AS state FROM data.audit_performance r
           JOIN jobs.operation j ON j.result_id=r.audit_id WHERE j.id=$1`,
          [id],
        )
      ).rows[0]?.state
    const now = Date.now()

    // Run 1 measures two pages. Each result is stored at once while running.
    const first = await run()
    assert.equal(await state(first.id), 'queued')
    assert.deepEqual(await labStore.startLab(worker, first.id, first.effect, ['/', '/artikel/1']), [])
    assert.equal(await state(first.id), 'running')
    // A second start of the same run is refused.
    assert.equal(await labStore.startLab(worker, first.id, first.effect, ['/']), null)
    assert.equal(
      await labStore.storeLabPage(worker, first.id, first.effect, '/', measured(now - 1000)),
      true,
    )
    // An older measurement than 24 hours is never reused.
    assert.equal(
      await labStore.storeLabPage(
        worker,
        first.id,
        first.effect,
        '/artikel/1',
        measured(now - 90_000_000),
      ),
      true,
    )
    // A forged effect writes nothing.
    assert.equal(await labStore.storeLabPage(worker, first.id, randomUUID(), '/', measured(now)), false)
    // Rule set 13. The desktop profile follows the mobile pages while the run lasts.
    assert.equal(
      await labStore.storeLabPage(worker, first.id, first.effect, '/', measured(now - 500), 'desktop'),
      true,
    )
    assert.equal(
      await labStore.storeLabPage(worker, first.id, randomUUID(), '/', measured(now), 'desktop'),
      false,
    )
    assert.equal(await labStore.storeDesktopLab(worker, first.id, first.effect, 'partial'), true)
    assert.equal(await labStore.storeDesktopLab(worker, first.id, randomUUID(), 'measured'), false)
    {
      const { auditId } = await getOperation(t.app, owner, a, first.id)
      assert.ok(auditId)
      const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
      assert.ok(scope)
      const actor = { ...owner, expectedAccess: scope.stamp }
      const target = { workspaceId: a, auditId }
      const desktop = await auditPerformance.getAuditPerformance(t.app, actor, target, {
        part: 'pages',
        lab: '1',
        device: 'desktop',
      })
      assert.ok(desktop.part === 'pages')
      assert.deepEqual(
        desktop.rows.map((row) => [row.path, row.lab?.measuredAt]),
        [['/', now - 500]],
      )
      const summary = await auditPerformance.getAuditPerformance(t.app, actor, target, {
        part: 'summary',
        device: 'desktop',
      })
      assert.ok(summary.part === 'summary')
      assert.equal(summary.summary.lab.profile, 'desktop-dense4g-v1')
      assert.equal(summary.summary.lab.desktop, 'partial')
      const mobile = await auditPerformance.getAuditPerformance(t.app, actor, target, {
        part: 'summary',
      })
      assert.ok(mobile.part === 'summary')
      assert.equal(mobile.summary.lab.profile, undefined)
      assert.equal(mobile.summary.lab.measured, 2)
    }
    assert.equal(
      await labStore.storeLab(worker, first.id, first.effect, {
        state: 'measured',
        browser: null,
        pages: [],
      }),
      true,
    )
    assert.equal(await state(first.id), 'measured')

    // Run 2 waits. Run 3 of the same website supersedes it before it starts.
    const second = await run()
    const third = await run()
    assert.equal(await state(second.id), 'interrupted')
    assert.equal(await labStore.startLab(worker, second.id, second.effect, ['/']), null)
    assert.equal(await state(third.id), 'queued')
    // Only the fresh result of '/' is reused, '/artikel/1' is measured again.
    assert.deepEqual(await labStore.startLab(worker, third.id, third.effect, ['/', '/artikel/1']), ['/'])
    const { auditId } = await getOperation(t.app, owner, a, third.id)
    assert.ok(auditId)
    const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const rows = await auditPerformance.getAuditPerformance(
      t.app,
      { ...owner, expectedAccess: scope.stamp },
      { workspaceId: a, auditId },
      { part: 'pages', lab: '1' },
    )
    assert.ok(rows.part === 'pages')
    const home = rows.rows.find((row) => row.path === '/')
    assert.equal(home?.lab?.measuredAt, now - 1000)

    // A running lab without a sign of its worker for ten minutes ends as interrupted.
    await t.admin.query(`UPDATE data.audit_performance SET lab_beat=lab_beat-600001 WHERE audit_id=$1`, [
      auditId,
    ])
    await labStore.expireLabs(worker)
    assert.equal(await state(third.id), 'interrupted')
    assert.equal(
      await labStore.storeLabPage(worker, third.id, third.effect, '/artikel/1', measured(now)),
      false,
    )
  } finally {
    await worker.close()
  }
})
