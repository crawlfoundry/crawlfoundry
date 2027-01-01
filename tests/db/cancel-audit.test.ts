import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { sql } from 'drizzle-orm'
import {
  cancelAudit,
  dashboard,
  getOperation,
  importSite,
  registerSite,
  startAudit,
} from '@crawlfoundry/core'
import { complete, prepare, processAudit, reconcile, summarize } from '@crawlfoundry/core/worker'
import { bind, listScopes, work } from '@crawlfoundry/database'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { samples } from '@crawlfoundry/worker/sample'
import { euro, setup, standard } from '../setup.ts'

const confirmed = { confirmed: true } as const
const never = {
  run: () => assert.fail('Unexpected dispatch'),
  lookup: () => assert.fail('Unexpected lookup'),
}

await test('concurrent cancellation of one queued job releases every hold once and permits a fresh start', async () => {
  await using t = await setup({ price: 100 })
  const { a, org, editor, owner, reader, apiKey, grant, other, b, c } = t.fixture
  await t.admin.query(
    `INSERT INTO billing.budget VALUES
    (gen_random_uuid(),'workspace',$1,'jobs','parallel',1),
    (gen_random_uuid(),'workspace',$1,'cents','daily',100),
    (gen_random_uuid(),'workspace',$1,'pages','daily',25)`,
    [a],
  )
  const key = randomUUID()
  const start = (key: string) => startAudit(t.app, editor, a, key, standard, euro)
  const { operationId } = await start(key)
  await assert.rejects(start(randomUUID()), { code: 'limit_reached' })
  assert.equal((await getOperation(t.app, editor, a, operationId)).canCancel, true)
  // A manager of the organization may stop it too (paid_cancel.sql).
  assert.equal((await getOperation(t.app, owner, a, operationId)).canCancel, true)
  for (const actor of [reader, apiKey.identity, grant.identity]) {
    assert.equal((await getOperation(t.app, actor, a, operationId)).canCancel, false)
    await assert.rejects(async () => cancelAudit(t.app, actor, a, operationId, confirmed), {
      code: 'forbidden',
    })
  }
  // A run of another website answers like one that does not exist.
  await assert.rejects(cancelAudit(t.app, other, c, operationId, confirmed), { code: 'not_found' })
  await assert.rejects(cancelAudit(t.app, owner, b, operationId, confirmed), { code: 'not_found' })
  await assert.rejects(
    cancelAudit(t.app, { ...editor, expectedAccess: 'stale' }, a, operationId, confirmed),
    { code: 'forbidden' },
  )
  // The function itself refuses a connection: only a session of the initiator or a manager.
  await assert.rejects(
    t.app.write(apiKey.identity, async (tx) => {
      const [scope] = await listScopes(tx, a)
      assert.ok(scope)
      await bind(tx, scope, 'start')
      await tx.execute(sql`SELECT jobs.cancel_audit(${a},${operationId})`)
    }),
    { code: 'forbidden' },
  )
  const cancel = () => cancelAudit(t.app, editor, a, operationId, confirmed)
  const jobs = await Promise.all(Array.from({ length: 10 }, cancel))
  assert.ok(jobs.every((job) => job.status === 'cancelled' && job.cancelRequested && !job.canCancel))
  assert.equal((await start(key)).operationId, operationId)
  assert.equal((await dashboard(t.app, editor)).sites[0]?.revision, 2)
  assert.deepEqual(
    (await t.admin.query('SELECT reserved,balance FROM billing.wallet WHERE organization_id=$1', [org]))
      .rows,
    [{ reserved: 0, balance: 1000 }],
  )
  assert.deepEqual(
    (await t.admin.query('SELECT entry,amount FROM billing.journal ORDER BY entry')).rows,
    [
      { entry: 'release', amount: 100 },
      { entry: 'reserve', amount: 100 },
    ],
  )
  assert.equal(
    (await t.admin.query('SELECT FROM billing.counter WHERE reserved<>0 OR consumed<>0')).rowCount,
    0,
  )
  // Holds of the registered limits. The default monthly limit holds as well.
  assert.equal(
    (
      await t.admin.query(
        "SELECT FROM billing.hold h JOIN billing.budget b ON b.id=h.budget WHERE settled AND b.period<>'monthly'",
      )
    ).rowCount,
    3,
  )
  const worker = await t.worker()
  try {
    await processAudit(worker, never, operationId)
    const next = await start(randomUUID())
    assert.notEqual(next.operationId, operationId)
    await processAudit(worker, samples(), next.operationId)
    await assert.rejects(cancelAudit(t.app, editor, a, next.operationId, confirmed), {
      code: 'conflict',
    })
    const result = await getOperation(t.app, editor, a, next.operationId)
    assert.equal(result.status, 'completed')
    assert.ok(result.auditId)
    assert.equal((await cancel()).status, 'cancelled')
    assert.equal((await dashboard(t.app, editor)).sites[0]?.latest?.auditId, result.auditId)
  } finally {
    await worker.close()
  }
})

await test('a membership change while cancellation waits on the operation blocks the write', async () => {
  await using t = await setup()
  const { a, editor, owner } = t.fixture
  const { operationId } = await startAudit(t.app, editor, a, randomUUID(), standard)
  await t.admin.query('BEGIN')
  await t.admin.query('SELECT FROM jobs.operation WHERE id=$1 FOR UPDATE', [operationId])
  const pending = assert.rejects(cancelAudit(t.app, editor, a, operationId, confirmed), {
    code: 'forbidden',
  })
  try {
    const deadline = Date.now() + 10000
    while (
      !(
        await t.admin.query(
          'SELECT FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))',
        )
      ).rowCount
    ) {
      assert.ok(Date.now() < deadline, 'cancellation did not wait for the lock')
      await delay(10)
    }
    await t.admin.query('UPDATE app.membership SET active=false WHERE user_id=$1', [editor.subject])
    await t.admin.query('COMMIT')
    await pending
    assert.equal((await getOperation(t.app, owner, a, operationId)).cancelRequested, false)
  } finally {
    await t.admin.query('ROLLBACK')
  }
})

await test('a claimed attempt stops before dispatch and local recovery never starts it again', async () => {
  await using t = await setup()
  const { a, editor } = t.fixture
  const worker = await t.worker()
  try {
    for (const dispatched of [false, true]) {
      const { operationId } = await startAudit(t.app, editor, a, randomUUID(), standard)
      const lease = await work.claim(worker, operationId, Date.now())
      assert.ok(lease)
      if (dispatched) assert.equal((await prepare(worker, lease, Date.now()))?.action, 'run')
      const pending = await cancelAudit(t.app, editor, a, operationId, confirmed)
      assert.equal(pending.status, 'running')
      assert.equal(pending.cancelRequested, true)
      await work.locked(worker, lease, async (tx, job) => {
        assert.equal(job.allowed, false)
        const check = await tx.execute(sql`SELECT jobs.publishable(${operationId}) AS allowed`)
        assert.equal(check.rows[0]?.allowed, false)
      })
      if (dispatched) {
        await t.admin.query('UPDATE jobs.operation SET lease_until=0 WHERE id=$1', [operationId])
        await reconcile(worker, never)
        await assert.rejects(complete(worker, lease, Date.now(), null), { code: 'forbidden' })
      } else {
        await assert.rejects(
          work.locked(worker, lease, (tx) => work.dispatch(tx, lease, Date.now(), randomUUID())),
          { code: 'forbidden' },
        )
        assert.equal(await prepare(worker, lease, Date.now()), null)
      }
      const job = await getOperation(t.app, editor, a, operationId)
      assert.equal(job.status, 'cancelled')
      assert.equal(job.reason, null)
      assert.equal(job.auditId, null)
    }
    assert.equal(
      (await t.admin.query('SELECT FROM jobs.intent WHERE resolved_at IS NOT NULL')).rowCount,
      1,
    )
  } finally {
    await worker.close()
  }
})

await test('cancelled imports discard staged data and a finished analysis cannot win after cancellation', async () => {
  await using t = await setup()
  const { owner, org, a } = t.fixture
  const { workspaceId } = await registerSite(t.app, owner, a, {
    domain: 'static.test',
    organizationId: org,
    confirmed: true,
  })
  const worker = await t.worker()
  try {
    for (const dispatched of [false, true]) {
      const { operationId } = await importSite(t.app, owner, workspaceId, randomUUID(), {
        mode: 'export',
        pageLimit: 1,
        files: [{ path: '/', html: '<title>Books</title>' }],
      })
      assert.equal((await t.admin.query('SELECT FROM data.local_import')).rowCount, 1)
      const cancel = () => cancelAudit(t.app, owner, workspaceId, operationId, confirmed)
      if (dispatched) {
        const lease = await work.claim(worker, operationId, Date.now())
        assert.ok(lease)
        const step = await prepare(worker, lease, Date.now())
        assert.ok(step?.action === 'export')
        await cancel()
        await complete(worker, lease, Date.now(), {
          id: randomUUID(),
          effectId: step.effectId,
          charge: 0,
          details: step.data.details,
          metrics: summarize(step.data.details, step.data.coverage),
        })
      } else {
        await cancel()
      }
      assert.equal((await getOperation(t.app, owner, workspaceId, operationId)).status, 'cancelled')
      assert.equal((await t.admin.query('SELECT FROM data.local_import')).rowCount, 0)
      assert.equal((await t.admin.query('SELECT FROM data.audit')).rowCount, 0)
    }
  } finally {
    await worker.close()
  }
})

await test('HTTP cancellation aborts the active request, releases its slot and counts the dispatched daily attempt', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const worker = await t.worker()
  try {
    await authorizedHttps(t, t.admin, worker)
    await t.admin.query(
      `INSERT INTO billing.budget VALUES
      (gen_random_uuid(),'workspace',$1,'jobs','parallel',1),
      (gen_random_uuid(),'workspace',$1,'jobs','daily',1)`,
      [a],
    )
    const { operationId } = await startAudit(t.app, owner, a, randomUUID(), {
      mode: 'http',
      pageLimit: 1,
    })
    const started = Promise.withResolvers<AbortSignal>()
    const running = processAudit(
      worker,
      {
        ...never,
        run: (_id, _input, signal) => {
          started.resolve(signal)
          return new Promise<never>(() => {})
        },
      },
      operationId,
    )
    const signal = await Promise.race([started.promise, running])
    assert.ok(signal && !signal.aborted)
    await cancelAudit(t.app, owner, a, operationId, confirmed)
    await running
    assert.ok(signal.aborted)
    const job = await getOperation(t.app, owner, a, operationId)
    assert.equal(job.status, 'cancelled')
    assert.equal(job.reason, null)
    assert.deepEqual(
      (
        await t.admin.query(`SELECT period,consumed,reserved FROM billing.counter
      JOIN billing.budget ON id=budget WHERE maximum=1 AND kind='workspace' ORDER BY period`)
      ).rows,
      [
        { period: 'daily', consumed: 1, reserved: 0 },
        { period: 'parallel', consumed: 0, reserved: 0 },
      ],
    )
  } finally {
    await worker.close()
  }
})

await test('metered cancellation keeps the hold until receipt or expiry, never publishes or resends', async () => {
  await using t = await setup({ price: 100 })
  const { a, editor, org } = t.fixture
  const worker = await t.worker()
  const wallet = async () =>
    (
      await t.admin.query<{ reserved: number; balance: number }>(
        'SELECT reserved,balance FROM billing.wallet WHERE organization_id=$1',
        [org],
      )
    ).rows
  try {
    for (const expires of [false, true]) {
      const { operationId } = await startAudit(t.app, editor, a, randomUUID(), standard, euro)
      const now = Date.now()
      const lease = await work.claim(worker, operationId, now)
      assert.ok(lease)
      const step = await prepare(worker, lease, now)
      assert.ok(step)
      if (!expires) await cancelAudit(t.app, editor, a, operationId, confirmed)
      await assert.rejects(
        work.locked(worker, lease, (tx) => work.stop(tx, lease, now, 'cancelled', null)),
        (error: unknown) =>
          error instanceof Error &&
          (expires
            ? error.message === 'forbidden'
            : error.cause instanceof Error &&
              error.cause.message === 'Cannot release a pending dispatch'),
      )
      await complete(worker, lease, now, null)
      const job = await cancelAudit(t.app, editor, a, operationId, confirmed)
      assert.equal(job.status, 'acceptance_unknown')
      assert.equal(job.cancelRequested, true)
      assert.deepEqual(await wallet(), [{ reserved: 100, balance: 1000 }])
      const receipt = randomUUID()
      if (expires) {
        await reconcile(worker, never, () => now + 86400000)
        assert.equal(await work.lateReceipt(worker, step.effectId, receipt, 80), true)
      } else {
        await reconcile(
          worker,
          {
            ...never,
            lookup: (effectId) => {
              assert.equal(effectId, step.effectId)
              return Promise.resolve({
                id: receipt,
                effectId,
                charge: 80,
                metrics: { pagesChecked: 1, warningCount: 0, findingCount: 0, coverage: 'complete' },
              })
            },
          },
          () => now + 60000,
        )
      }
      const ended = await cancelAudit(t.app, editor, a, operationId, confirmed)
      assert.equal(ended.status, expires ? 'unresolved' : 'cancelled')
      assert.equal(ended.auditId, null)
      assert.deepEqual(await wallet(), [{ reserved: 0, balance: 1000 }])
      assert.deepEqual(
        (
          await t.admin.query('SELECT cost,receipt,alerted FROM jobs.intent WHERE operation_id=$1', [
            operationId,
          ])
        ).rows,
        [{ cost: 80, receipt, alerted: true }],
      )
      await processAudit(worker, never, operationId)
    }
    assert.equal((await t.admin.query('SELECT FROM data.audit')).rowCount, 0)
  } finally {
    await worker.close()
  }
})
