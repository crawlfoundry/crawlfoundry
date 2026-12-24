import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { z } from 'zod'
import { queueName, work } from '@crawlfoundry/database'
import { dashboard, getOperation, startAudit } from '@crawlfoundry/core'
import { complete, processAudit, reconcile, type AuditSource } from '@crawlfoundry/core/worker'
import { OperationId } from '@crawlfoundry/contracts/access'
import { setup, standard, euro, type TestSystem } from '../setup.ts'
const Checkpoint = z.strictObject({
  stage: z.string(),
  delivery: z.uuid().optional(),
  lease: z.strictObject({ id: OperationId, generation: z.int() }).optional(),
  receipt: z
    .strictObject({
      effectId: z.uuid(),
      id: z.uuid(),
      charge: z.int(),
      metrics: z.strictObject({
        pagesChecked: z.int(),
        warningCount: z.int(),
        findingCount: z.int(),
        coverage: z.literal('complete'),
      }),
    })
    .optional(),
})
async function crash(t: TestSystem, stage: 'enqueued' | 'dispatched' | 'accepted' | 'committed') {
  const child = fork(new URL('./interrupt.ts', import.meta.url), [], {
    execArgv: [],
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  })
  const exited = once(child, 'exit')
  try {
    const answer = once(child, 'message', { signal: AbortSignal.timeout(20000) })
    child.send({
      stage,
      actor: t.fixture.editor,
      site: t.fixture.a,
      url: stage === 'enqueued' ? t.urls.app : t.urls.worker,
      epoch: t.epoch,
    })
    const msg: unknown = (await Promise.race([answer, exited]))[0]
    const result = Checkpoint.parse(msg)
    assert.equal(result.stage, stage)
    return result
  } finally {
    child.kill('SIGKILL')
    await exited
  }
}
await test('hard stop inside the open transaction rolls back every table and pg-boss', async () => {
  await using t = await setup({ price: 100 })
  const worker = await t.worker()
  try {
    await t.admin.query(
      "INSERT INTO billing.budget VALUES(gen_random_uuid(),'installation','local','jobs','parallel',10)",
    )
    await crash(t, 'enqueued')
    for (const name of [
      'jobs.request',
      'jobs.operation',
      'billing.hold',
      'billing.counter',
      'billing.journal',
      'pgboss.job',
      'data.audit',
    ]) {
      assert.equal((await t.admin.query('SELECT 1 FROM ' + name)).rowCount, 0, name)
    }
    assert.deepEqual(
      (
        await t.admin.query('SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1', [
          t.fixture.org,
        ])
      ).rows,
      [{ balance: 1000, reserved: 0 }],
    )
    assert.equal((await dashboard(t.app, t.fixture.editor)).sites[0]?.revision, 0)
    assert.deepEqual(await worker.queue.fetch(queueName), [])
  } finally {
    await worker.close()
  }
})

await test('death with an accepted effect, takeover, old worker return and exactly one capture', async () => {
  await using t = await setup({ price: 100 })
  const { editor, a } = t.fixture
  await t.admin.query(
    `INSERT INTO billing.budget VALUES
  (gen_random_uuid(),'installation','local','jobs','parallel',1),
  (gen_random_uuid(),'organization',$1,'cents','daily',1000),
  (gen_random_uuid(),'workspace',$2,'pages','lifetime',50)`,
    [t.fixture.org, a],
  )
  const { operationId } = await startAudit(t.app, editor, a, randomUUID(), standard, euro)
  const { receipt, lease } = await crash(t, 'accepted')
  assert.ok(receipt && lease)
  const worker = await t.worker()
  try {
    const now = Date.now() + 61_000
    assert.equal(await work.claim(worker, operationId, now), null)
    await t.admin.query('UPDATE jobs.operation SET lease_until=0')
    const second = await work.claim(worker, operationId, now)
    assert.ok(second && second.generation > lease.generation)
    await assert.rejects(complete(worker, lease, now, receipt), { code: 'forbidden' })
    await complete(worker, second, now, receipt)
    await assert.rejects(complete(worker, lease, now, receipt), { code: 'forbidden' })
    await processAudit(worker, { run: () => assert.fail(), lookup: () => assert.fail() }, operationId)
    assert.equal((await getOperation(t.app, editor, a, operationId)).status, 'completed')
    assert.deepEqual(
      (await t.admin.query('SELECT entry,amount FROM billing.journal ORDER BY entry')).rows,
      [
        { entry: 'capture', amount: 80 },
        { entry: 'release', amount: 20 },
        { entry: 'reserve', amount: 100 },
      ],
    )
    assert.deepEqual(
      (
        await t.admin.query(`SELECT b.kind,b.unit,b.period,c.reserved,c.consumed
          FROM billing.counter c JOIN billing.budget b ON b.id=c.budget ORDER BY b.kind,b.unit,b.period`)
      ).rows,
      [
        { kind: 'installation', unit: 'jobs', period: 'parallel', reserved: 0, consumed: 0 },
        // The allowance of the person and the default monthly limit count the same charge.
        { kind: 'member', unit: 'cents', period: 'monthly', reserved: 0, consumed: 80 },
        { kind: 'organization', unit: 'cents', period: 'daily', reserved: 0, consumed: 80 },
        { kind: 'organization', unit: 'cents', period: 'monthly', reserved: 0, consumed: 80 },
        { kind: 'workspace', unit: 'pages', period: 'lifetime', reserved: 0, consumed: 3 },
      ],
    )
    assert.equal((await t.admin.query('SELECT id FROM data.audit')).rowCount, 1)
    assert.deepEqual((await t.admin.query('SELECT receipt,attempts FROM jobs.intent')).rows, [
      { receipt: receipt.id, attempts: 1 },
    ])
  } finally {
    await worker.close()
  }
})

await test('a durable dispatch with no response is checked only, escalated, then released and never retried', async () => {
  await using t = await setup({ price: 100 })
  const { a, editor } = t.fixture
  const { operationId } = await startAudit(t.app, editor, a, randomUUID(), standard, euro)
  await crash(t, 'dispatched')
  await t.admin.query('UPDATE jobs.operation SET lease_until=0')
  const instant = (
    await t.admin.query<{ at: string; effect: string }>(
      'SELECT created_at AS at,effect_id AS effect FROM jobs.intent',
    )
  ).rows[0]
  assert.ok(instant)
  const since = Number(instant.at)
  let calls = 0
  const source: AuditSource = {
    run: () => assert.fail('never resend'),
    lookup: () => {
      calls++
      return Promise.resolve(null)
    },
  }
  const worker = await t.worker()
  try {
    for (const minute of [0, 1, 2, 5, 30, 60, 61, 120]) {
      await reconcile(worker, source, () => since + minute * 60000)
    }
    assert.equal(calls, 5)
    assert.equal((await getOperation(t.app, editor, a, operationId)).status, 'acceptance_unknown')
    assert.deepEqual((await t.admin.query('SELECT attempts,alerted FROM jobs.intent')).rows, [
      { attempts: 1, alerted: true },
    ])
    const late = since + 86400000
    await reconcile(worker, source, () => late)
    await reconcile(worker, source, () => late + 86400000)
    assert.equal(calls, 5)
    assert.equal((await getOperation(t.app, editor, a, operationId)).status, 'unresolved')
    assert.equal(await work.lateReceipt(worker, instant.effect, randomUUID(), 100), true)
    assert.equal(await work.lateReceipt(worker, instant.effect, randomUUID(), 100), false)
    assert.deepEqual(
      (
        await t.admin.query('SELECT reserved,balance FROM billing.wallet WHERE organization_id=$1', [
          t.fixture.org,
        ])
      ).rows,
      [{ reserved: 0, balance: 1000 }],
    )
    assert.equal(
      (await t.admin.query("SELECT 1 FROM billing.journal WHERE entry='capture'")).rowCount,
      0,
    )
  } finally {
    await worker.close()
  }
})

await test('hard stop after business commit before queue acknowledgement, actual pg-boss timeout and redelivery', async () => {
  await using t = await setup({ price: 100 })
  const { operationId } = await startAudit(
    t.app,
    t.fixture.editor,
    t.fixture.a,
    randomUUID(),
    standard,
    euro,
  )
  const { delivery } = await crash(t, 'committed')
  assert.ok(delivery)
  const worker = await t.worker()
  try {
    let [job] = await worker.queue.fetch(queueName, { includeMetadata: true })
    assert.equal(job, undefined)
    // Only the start moves back. pg-boss itself finds the overdue delivery and offers it again.
    const overdue = await t.admin.query(
      "UPDATE pgboss.job SET started_on=started_on-interval '10 seconds' WHERE id=$1 AND state='active' RETURNING expire_seconds",
      [delivery],
    )
    assert.deepEqual(overdue.rows, [{ expire_seconds: 10 }])
    const timeout = Date.now() + 30000
    while (!job && Date.now() < timeout) {
      await delay(100)
      ;[job] = await worker.queue.fetch(queueName, { includeMetadata: true })
    }
    assert.ok(job)
    assert.equal(job.id, delivery)
    assert.ok(job.retryCount >= 1)
    await processAudit(worker, { run: () => assert.fail(), lookup: () => assert.fail() }, operationId)
    await worker.queue.complete(queueName, job)
    assert.equal((await worker.queue.getJobById(queueName, job.id))?.state, 'completed')
    assert.equal(
      (await t.admin.query("SELECT 1 FROM billing.journal WHERE entry='capture'")).rowCount,
      1,
    )
  } finally {
    await worker.close()
  }
})
