import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { startAudit } from '@crawlfoundry/core'
import type { OperationId } from '@crawlfoundry/contracts/access'
import { auditRunBudget } from '@crawlfoundry/contracts/audit'
import type { CrawlData } from '@crawlfoundry/contracts/evidence'
import { PublicHttpsProfile } from '@crawlfoundry/contracts/fetch'
import { installation, work, type Database } from '@crawlfoundry/database'
import { maintain } from '@crawlfoundry/database/operator'
import { setup, type TestSystem } from '../setup.ts'

const domain = 'garten.auditfixture'
const origin = 'https://' + domain
const missing = (path: string): CrawlData['pages'][number] => ({
  path,
  status: 404,
  facts: null,
  outgoing: 0,
  issues: [{ rule: 'http_error', severity: 'error' }],
})
const report = (...paths: string[]): CrawlData => ({
  ruleVersion: 1,
  normalization: 1,
  pages: paths.map(missing),
  links: [],
})
const partial = (details: CrawlData) =>
  ({
    coverage: 'partial',
    pagesChecked: details.pages.length,
    findingCount: details.pages.length,
    warningCount: 0,
  }) as const

// The operations start as ordinary free runs. The operator then approves the
// exact origin by file, and each run receives the pinned owner check of a
// confirmed public start, as jobs.pin_public_https would record it.
async function publicRuns(t: TestSystem, worker: Database, count: number) {
  const { a, org, owner } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  await t.admin.query('UPDATE app.workspace SET domain=$2 WHERE id=$1', [a, domain])
  const runs: OperationId[] = []
  for (let i = 0; i < count; i++)
    runs.push(
      (await startAudit(t.app, owner, a, randomUUID(), { mode: 'sample', pageLimit: 2 })).operationId,
    )
  await t.admin.query('UPDATE app.workspace SET offline=true WHERE id=$1', [a])
  const approve = async () => {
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
    return profile
  }
  const confirm = async (id: string, approvalId: string) => {
    await t.admin.query(
      `UPDATE jobs.operation SET input='{"mode":"http","pageLimit":2}'::jsonb,public_https_approval_id=$2,
       owner_verified_at=floor(extract(epoch FROM clock_timestamp())*1000) WHERE id=$1`,
      [id, approvalId],
    )
  }
  const begin = async (id: OperationId) => {
    const lease = await work.claim(worker, id, Date.now())
    assert.ok(lease)
    assert.equal(lease.generation, 1)
    const effectId = randomUUID()
    await work.locked(worker, lease, (tx) => work.dispatch(tx, lease, Date.now(), effectId))
    return { lease, effectId }
  }
  // A lost process leaves its lease to expire. The next claim is fenced.
  const reclaim = async (id: OperationId) => {
    await t.admin.query('UPDATE jobs.operation SET lease_until=0 WHERE id=$1', [id])
    const lease = await work.claim(worker, id, Date.now())
    assert.ok(lease)
    assert.equal(lease.generation, 2)
    return lease
  }
  return { runs, approve, confirm, begin, reclaim }
}
const stored = async (t: TestSystem) =>
  (
    await t.admin.query<{ operation_id: string }>(
      'SELECT operation_id FROM jobs.audit_progress ORDER BY operation_id',
    )
  ).rows.map((row) => row.operation_id)

await test('a reclaimed generation publishes only the stored checkpoint as an interrupted partial report', async () => {
  await using t = await setup()
  const worker = await t.worker()
  try {
    const { runs, approve, confirm, begin, reclaim } = await publicRuns(t, worker, 1)
    const [id] = runs
    assert.ok(id)
    await confirm(id, (await approve()).approvalId)
    const { lease, effectId } = await begin(id)
    const first = report('/'),
      second = report('/', '/kontakt')
    assert.equal(await work.saveProgress(worker, lease, randomUUID(), first), false)
    assert.equal(await work.saveProgress(worker, lease, effectId, report('/', '/a', '/b')), false)
    assert.equal(await work.saveProgress(worker, lease, effectId, first), true)
    assert.equal(await work.saveProgress(worker, lease, effectId, second), true)
    assert.deepEqual(await stored(t), [id])
    // The running generation never reads its own checkpoint.
    assert.equal(await work.locked(worker, lease, (tx) => work.readProgress(tx, lease, effectId)), null)
    for (const url of [t.urls.app, t.urls.worker]) {
      const client = new Client({ connectionString: url })
      await client.connect()
      try {
        await assert.rejects(client.query('SELECT FROM jobs.audit_progress'), { code: '42501' })
        await assert.rejects(client.query('UPDATE jobs.audit_progress SET generation=9'), {
          code: '42501',
        })
      } finally {
        await client.end()
      }
    }
    const app = new Client({ connectionString: t.urls.app })
    await app.connect()
    try {
      await assert.rejects(app.query('SELECT jobs.read_progress($1,2,$2)', [id, effectId]), {
        code: '42501',
      })
      await assert.rejects(
        app.query('SELECT jobs.save_progress($1,1,$2,$3::jsonb)', [id, effectId, JSON.stringify(first)]),
        { code: '42501' },
      )
    } finally {
      await app.end()
    }

    const next = await reclaim(id)
    assert.ok(next)
    // The superseded generation can neither write nor read any more.
    assert.equal(await work.saveProgress(worker, lease, effectId, first), false)
    await assert.rejects(
      worker.process((tx) => work.readProgress(tx, lease, effectId)),
      { code: 'forbidden' },
    )
    // The successor publishes. It never captures again.
    assert.equal(await work.saveProgress(worker, next, effectId, first), false)
    const receipt = randomUUID()
    await work.locked(worker, next, async (tx, job) => {
      assert.equal(job.allowed, true)
      assert.equal(await work.readProgress(tx, next, randomUUID()), null)
      const details = await work.readProgress(tx, next, effectId)
      assert.deepEqual(details, second)
      assert.ok(details)
      const now = Date.now()
      await assert.rejects(
        tx.transaction((inner) =>
          work.publish(
            inner,
            next,
            job,
            now,
            { ...partial(details), coverage: 'complete' },
            receipt,
            0,
            details,
            true,
          ),
        ),
      )
      await assert.rejects(
        tx.transaction((inner) =>
          work.publish(inner, next, job, now, partial(first), receipt, 0, first, true),
        ),
      )
      await work.publish(tx, next, job, now, partial(details), receipt, 0, details, true)
    })
    assert.deepEqual(
      (
        await t.admin.query(
          `SELECT a.interrupted,a.coverage,a.pages_checked,j.status FROM data.audit a
           JOIN jobs.operation j ON j.id=a.operation_id WHERE a.operation_id=$1`,
          [id],
        )
      ).rows,
      [{ interrupted: true, coverage: 'partial', pages_checked: 2, status: 'completed' }],
    )
    assert.equal(
      (
        await t.admin.query(
          'SELECT FROM data.audit_page WHERE audit_id=(SELECT result_id FROM jobs.operation WHERE id=$1)',
          [id],
        )
      ).rowCount,
      2,
    )
    assert.deepEqual(await stored(t), [])
    // Existing and ordinary reports read as not interrupted.
    assert.deepEqual(
      (
        await t.admin.query(
          `SELECT column_default,is_nullable FROM information_schema.columns
           WHERE table_schema='data' AND table_name='audit' AND column_name='interrupted'`,
        )
      ).rows,
      [{ column_default: 'false', is_nullable: 'NO' }],
    )
  } finally {
    await worker.close()
  }
})

await test('the writing generation publishes only its exact checkpoint and never after a reclaim', async () => {
  await using t = await setup()
  const worker = await t.worker()
  try {
    const { runs, approve, confirm, begin, reclaim } = await publicRuns(t, worker, 2)
    const [own, superseded] = runs
    assert.ok(own && superseded)
    const approval = await approve()
    await confirm(own, approval.approvalId)
    await confirm(superseded, approval.approvalId)
    const first = report('/'),
      second = report('/', '/kontakt')

    // A superseded generation keeps no way to publish its own copy.
    const old = await begin(superseded)
    assert.equal(await work.saveProgress(worker, old.lease, old.effectId, first), true)
    await reclaim(superseded)
    await assert.rejects(
      work.locked(worker, old.lease, (tx, job) =>
        work.publish(tx, old.lease, job, Date.now(), partial(first), randomUUID(), 0, first, true),
      ),
    )

    const { lease, effectId } = await begin(own)
    assert.equal(await work.saveProgress(worker, lease, effectId, first), true)
    assert.equal(await work.saveProgress(worker, lease, effectId, second), true)
    const receipt = randomUUID()
    await work.locked(worker, lease, async (tx, job) => {
      assert.equal(job.allowed, true)
      // It still never reads its own checkpoint.
      assert.equal(await work.readProgress(tx, lease, effectId), null)
      const now = Date.now()
      // An older copy, a changed copy or a complete report do not match the checkpoint.
      for (const [metrics, details] of [
        [partial(first), first],
        [partial(report('/', '/andere')), report('/', '/andere')],
        [{ ...partial(second), coverage: 'complete' }, second],
      ] as const)
        await assert.rejects(
          tx.transaction((inner) =>
            work.publish(inner, lease, job, now, metrics, receipt, 0, details, true),
          ),
        )
      await work.publish(tx, lease, job, now, partial(second), receipt, 0, second, true)
    })
    assert.deepEqual(
      (
        await t.admin.query(
          `SELECT a.interrupted,a.coverage,a.pages_checked,j.status FROM data.audit a
           JOIN jobs.operation j ON j.id=a.operation_id WHERE a.operation_id=$1`,
          [own],
        )
      ).rows,
      [{ interrupted: true, coverage: 'partial', pages_checked: 2, status: 'completed' }],
    )
    assert.deepEqual(await stored(t), [superseded])
    assert.equal(await work.saveProgress(worker, lease, effectId, second).catch(() => false), false)
  } finally {
    await worker.close()
  }
})

await test('other jobs, cancellation, an expired owner check and revocation never publish a checkpoint', async () => {
  await using t = await setup()
  const worker = await t.worker()
  try {
    const { runs, approve, confirm, begin, reclaim } = await publicRuns(t, worker, 4)
    const [sample, cancelled, expired, revoked] = runs
    assert.ok(sample && cancelled && expired && revoked)
    const approval = await approve()
    await confirm(cancelled, approval.approvalId)
    await confirm(expired, approval.approvalId)
    const details = report('/')
    // A run without a confirmed public owner check keeps nothing.
    const plain = await begin(sample)
    assert.equal(await work.saveProgress(worker, plain.lease, plain.effectId, details), false)
    const one = await begin(cancelled)
    const two = await begin(expired)
    assert.equal(await work.saveProgress(worker, one.lease, one.effectId, details), true)
    assert.equal(await work.saveProgress(worker, two.lease, two.effectId, details), true)
    assert.deepEqual(await stored(t), [cancelled, expired].sort())
    const oneNext = await reclaim(cancelled)
    const twoNext = await reclaim(expired)
    assert.ok(oneNext && twoNext)
    // A checkpoint belongs to exactly one operation and effect.
    await work.locked(worker, oneNext, async (tx) => {
      assert.equal(await work.readProgress(tx, oneNext, two.effectId), null)
      assert.deepEqual(await work.readProgress(tx, oneNext, one.effectId), details)
    })

    await t.admin.query(
      'UPDATE jobs.operation SET cancel_requested_at=floor(extract(epoch FROM clock_timestamp())*1000) WHERE id=$1',
      [cancelled],
    )
    await work.locked(worker, oneNext, async (tx, job) => {
      assert.equal(job.allowed, false)
      assert.equal(await work.readProgress(tx, oneNext, one.effectId), null)
      await assert.rejects(
        tx.transaction((inner) =>
          work.publish(
            inner,
            oneNext,
            job,
            Date.now(),
            partial(details),
            randomUUID(),
            0,
            details,
            true,
          ),
        ),
      )
      await work.stop(tx, oneNext, Date.now(), 'cancelled', null)
    })
    assert.deepEqual(await stored(t), [expired])

    // The owner check is valid for 180 seconds plus the run budget. The sweep drops what can no longer be published.
    await t.admin.query(
      'UPDATE jobs.operation SET owner_verified_at=owner_verified_at-$2::bigint WHERE id=$1',
      [expired, 180_000 + auditRunBudget({ pageLimit: 2 }) + 1000],
    )
    await work.cleanup(worker)
    assert.deepEqual(await stored(t), [])
    await work.locked(worker, twoNext, async (tx) => {
      assert.equal(await work.readProgress(tx, twoNext, two.effectId), null)
      await work.interruptLocal(tx, twoNext, Date.now())
    })

    const renewed = await approve()
    await confirm(revoked, renewed.approvalId)
    const three = await begin(revoked)
    assert.equal(await work.saveProgress(worker, three.lease, three.effectId, details), true)
    await maintain(t.urls.migrate, t.epoch, {
      action: 'revoke-public-https',
      email: 'owner@demo.example',
      workspace: t.fixture.a,
      organization: t.fixture.org,
      approvalId: renewed.approvalId,
    })
    assert.equal(await work.saveProgress(worker, three.lease, three.effectId, details), false)
    const threeNext = await reclaim(revoked)
    assert.ok(threeNext)
    await work.locked(worker, threeNext, async (tx) =>
      assert.equal(await work.readProgress(tx, threeNext, three.effectId), null),
    )
    // Recovery ends open runs directly. The checkpoint goes with them.
    await t.admin.query(
      `UPDATE jobs.operation SET status='blocked',reason='access_changed',lease_until=NULL WHERE id=$1`,
      [revoked],
    )
    assert.deepEqual(await stored(t), [])
    assert.equal((await t.admin.query('SELECT FROM data.audit')).rowCount, 0)
  } finally {
    await worker.close()
  }
})
