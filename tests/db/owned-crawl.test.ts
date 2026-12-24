import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { AuditJobInput, PublicAudit, SiteCrawl, auditRunBudget } from '@crawlfoundry/contracts/audit'
import { PublicHttpsProfile, verificationPath, type FetchPage } from '@crawlfoundry/contracts/fetch'
import { getAuditSummary, getOperation, websiteSources } from '@crawlfoundry/core'
import { processAudit, Receipt } from '@crawlfoundry/core/worker'
import { installation, work, type Database } from '@crawlfoundry/database'
import { maintain, Maintenance } from '@crawlfoundry/database/operator'
import { checkOwnershipFile } from '@crawlfoundry/worker/run'
import { samples } from '@crawlfoundry/worker/sample'
import { setup, type TestSystem } from '../setup.ts'
import { withAuditStartSession } from './audit-start-session.ts'

const domain = 'garten.auditfixture'
const origin = 'https://' + domain
const pages: FetchPage = ({ path }) =>
  Promise.resolve({
    ok: true,
    status: 200,
    path,
    redirects: 0,
    html: '<html lang="en"><title>Garden</title><h1>Garden</h1><a href="/two">Next</a></html>',
  })

await test('only an explicitly granted single file check accepts the extended page count', () => {
  const grant = {
    action: 'approve-public-https',
    email: 'owner@demo.example',
    organization: randomUUID(),
    workspace: randomUUID(),
    origin,
    minutes: 120,
    confirmed: true,
    maxPages: 10000,
  }
  assert.ok(!Maintenance.safeParse(grant).success)
  assert.ok(!Maintenance.safeParse({ ...grant, verification: 'file', cadence: 'hourly' }).success)
  assert.ok(Maintenance.safeParse({ ...grant, verification: 'file' }).success)
  const request = { approvalId: randomUUID(), version: 1, origin, confirmed: true, pageLimit: 10000 }
  assert.ok(!PublicAudit.safeParse(request).success)
  assert.ok(PublicAudit.safeParse({ ...request, rendering: 'off' }).success)
  assert.ok(!SiteCrawl.safeParse({ pageLimit: 5001, rendering: 'all' }).success)
  for (const delta of [
    { pageLimit: 10001 },
    { packageId: randomUUID() },
    { render: true },
    { assets: true },
    { crawl: 'list', urls: ['/'] },
  ]) {
    assert.ok(!PublicAudit.safeParse({ ...request, rendering: 'all', ...delta }).success)
    assert.ok(
      !AuditJobInput.safeParse({ mode: 'http', pageLimit: 10000, rendering: 'all', ...delta }).success,
    )
  }
})

// JSON boundary only. No requests, jobs or page processing.
await test('a worker receipt fits a complete 10,000-entry request log', () => {
  const count = 10000
  const log = Array.from({ length: count }, () => [1, 150, 0, 1])
  const pages = Array.from({ length: count }, (_, n) => ({
    path: '/' + n,
    status: 404,
    facts: null,
    outgoing: 0,
    issues: [{ rule: 'http_error', severity: 'error' }],
  }))
  const receipt = {
    id: randomUUID(),
    effectId: randomUUID(),
    charge: 0,
    metrics: { pagesChecked: count, coverage: 'complete', findingCount: count, warningCount: 0 },
    details: { ruleVersion: 1, normalization: 1, pages, links: [] },
    crawl: { mode: 'links', paused: 0, throttled: 0, log, blocked: 0, blockedPaths: [] },
  }
  assert.equal(Receipt.parse(receipt).crawl?.log.length, count)
  log.push([1, 150, 0, 1])
  assert.ok(!Receipt.safeParse(receipt).success)
})

// A regular member's site lease is not an ownership proof, even when the
// caller requests a render mode directly at the database boundary.
async function ordinaryLease(t: TestSystem, worker: Database) {
  const { a, owner } = t.fixture
  await work.markSiteCrawl(worker, true)
  await withAuditStartSession(t, async (app, stamp) => {
    const key = randomUUID()
    const { rows } = await app.query<{ lease: string }>(
      "SELECT app.claim_site_crawl($1,$2)->>'lease' AS lease",
      [a, key],
    )
    assert.ok(rows[0]?.lease)
    await app.query("SELECT set_config('cf.request',$1,true),set_config('cf.public_lease',$2,true)", [
      key,
      rows[0].lease,
    ])
    const insert = (pageLimit: number) =>
      app.query(
        `INSERT INTO jobs.operation(id,organization_id,workspace_id,customer_id,actor,input,created_at,status,
          result_id,price,price_version,access_revision)
       SELECT gen_random_uuid(),w.organization_id,w.id,w.customer_id,$2,$4::jsonb,0,'queued',
         gen_random_uuid(),0,1,$3 FROM app.workspace w WHERE w.id=$1`,
        [a, owner.subject, stamp, { mode: 'http', pageLimit, rendering: 'off' }],
      )
    await app.query('SAVEPOINT site')
    await assert.rejects(insert(5001), { code: '42501' })
    await app.query('ROLLBACK TO SAVEPOINT site')
    assert.equal((await insert(5000)).rowCount, 1)
  })
}

// Admit through the real owner session and complete a small synthetic site. The
// configured limit is not a measurement of a ten-thousand-page crawl.
await test('a free file-authorized crawl pins the render mode and its budget before enqueueing', async () => {
  await using t = await setup()
  const { a, owner, reader, org } = t.fixture
  const worker = await t.worker()
  const previous = process.env.CF_RENDER_ENABLED
  try {
    await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
    await t.admin.query('UPDATE app.workspace SET offline=true,domain=$2 WHERE id=$1', [a, domain])
    const sources = websiteSources(t.app, {
      origin: 'https://demo.example',
      providers: [],
      key: Buffer.alloc(32),
      candidates: () => assert.fail(),
      read: () => assert.fail(),
    })
    const approve = async (extended = true) => {
      const result = await maintain(t.urls.migrate, t.epoch, {
        action: 'approve-public-https',
        email: 'owner@demo.example',
        organization: org,
        workspace: a,
        origin,
        verification: 'file',
        minutes: 720,
        confirmed: true,
        ...(extended && { maxPages: 10000 as const }),
      })
      assert.ok('profile' in result && 'file' in result && result.file && 'version' in result)
      const profile = PublicHttpsProfile.parse(result.profile)
      await installation.heartbeat(worker, true, profile)
      const digest = createHash('sha256').update(result.file).digest('hex')
      const start = {
        origin,
        approvalId: profile.approvalId,
        version: result.version,
        confirmed: true,
        pageLimit: 10000,
        rendering: 'off',
      } as const
      async function submit(request: PublicAudit, status = 200, before?: () => Promise<void>) {
        const key = randomUUID()
        let ended = false
        const check = async () => {
          while (!ended) {
            await delay(50)
            await checkOwnershipFile(
              worker,
              profile,
              AbortSignal.timeout(1000),
              async (job, _, allowed) => {
                assert.equal(job.path, verificationPath)
                assert.equal(job.verification, digest)
                assert.equal(await allowed?.(), true)
                await before?.()
                return { ok: true, status, html: '', redirects: 0, path: job.path }
              },
            )
          }
        }
        const receipt = sources.publicStart(owner, a, key, request).finally(() => {
          ended = true
        })
        const [result] = await Promise.all([receipt, check()])
        assert.equal((await sources.publicStart(owner, a, key, request)).operationId, result.operationId)
        return result.operationId
      }
      return { start, submit }
    }
    const pricing = (active: boolean) =>
      t.admin.query('UPDATE billing.compute_price SET active=$1 WHERE version=1', [active])
    await ordinaryLease(t, worker)
    const ordinary = await approve(false)
    await assert.rejects(sources.publicStart(owner, a, randomUUID(), ordinary.start), /forbidden/)
    await assert.rejects(
      t.admin.query('UPDATE app.public_https_approval SET max_pages=10000 WHERE id=$1', [
        ordinary.start.approvalId,
      ]),
      /new public HTTPS approval/,
    )
    const denied = await approve()
    await assert.rejects(sources.publicStart(reader, a, randomUUID(), denied.start))
    delete process.env.CF_RENDER_ENABLED
    await assert.rejects(
      sources.publicStart(owner, a, randomUUID(), { ...denied.start, rendering: 'all' }),
      /unavailable/,
    )
    await assert.rejects(denied.submit(denied.start, 404))
    const expired = await approve()
    await assert.rejects(
      expired.submit(expired.start, 200, async () => {
        await t.admin.query('UPDATE app.public_https_approval SET lease_until=1 WHERE id=$1', [
          expired.start.approvalId,
        ])
      }),
      /forbidden/,
    )
    await pricing(true)
    await assert.rejects(approve(), /unpriced self-hosted/)
    await pricing(false)
    const changed = await approve()
    await assert.rejects(
      changed.submit(changed.start, 200, async () => {
        await pricing(true)
      }),
      /forbidden/,
    )
    await pricing(false)
    assert.equal(
      (await t.admin.query('SELECT FROM jobs.operation WHERE workspace_id=$1', [a])).rowCount,
      0,
    )
    process.env.CF_RENDER_ENABLED = '1'
    const legacy = await approve(false)
    const legacyId = await legacy.submit({ ...legacy.start, pageLimit: 5000, rendering: 'all' })
    const saved = await t.admin.query<{ input: unknown }>(
      'SELECT input FROM jobs.operation WHERE id=$1',
      [legacyId],
    )
    assert.deepEqual(saved.rows[0]?.input, { mode: 'http', pageLimit: 5000 })
    await processAudit(worker, samples(undefined, pages), legacyId)
    for (const rendering of ['off', 'all'] as const) {
      const { start, submit } = await approve()
      const id = await submit({ ...start, rendering })
      const { rows } = await t.admin.query<{
        input: unknown
        budget: string
        price: number
        compute: number | null
      }>(
        'SELECT input,jobs.run_budget(input) AS budget,price,compute_version AS compute FROM jobs.operation WHERE id=$1',
        [id],
      )
      assert.deepEqual(rows[0], {
        input: { mode: 'http', pageLimit: 10000, rendering },
        budget: String(auditRunBudget(start)),
        price: 0,
        compute: null,
      })
      const calls: string[] = []
      await processAudit(
        worker,
        samples(undefined, pages, {
          ready: () => Promise.resolve(true),
          render: ({ path, html }) => {
            calls.push(path)
            return Promise.resolve({ ok: true, html })
          },
        }),
        id,
      )
      const done = await getOperation(t.app, owner, a, id)
      assert.equal(done.status, 'completed', done.reason ?? '')
      assert.ok(done.auditId)
      const audit = await getAuditSummary(t.app, owner, { workspaceId: a, auditId: done.auditId })
      assert.equal(audit.pageLimit, 10000)
      assert.equal(audit.pagesChecked, 2)
      if (rendering === 'off') {
        assert.equal(audit.render, undefined)
        assert.equal(calls.length, 0)
      } else {
        assert.equal(audit.render?.state, 'complete')
        assert.equal(audit.render?.mode, 'all')
        assert.equal(audit.render?.rendered, 2)
        assert.equal(calls.length, 2)
      }
    }
  } finally {
    if (previous === undefined) delete process.env.CF_RENDER_ENABLED
    else process.env.CF_RENDER_ENABLED = previous
    await worker.close()
  }
})
