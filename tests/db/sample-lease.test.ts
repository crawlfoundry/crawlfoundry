import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { cancelAudit, startAudit, Fault } from '@crawlfoundry/core'
import { prepare, processAudit } from '@crawlfoundry/core/worker'
import { work } from '@crawlfoundry/database'
import { auditSlots, cleanupSteps } from '@crawlfoundry/worker/run'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { euro, setup, standard, type TestSystem } from '../setup.ts'

await test('a full outbox and a second cleanup failure leave later steps running', async () => {
  const events: unknown[] = []
  const full = new Fault('limit_reached')
  await cleanupSteps(
    [
      () => Promise.reject(full),
      () => Promise.resolve(events.push('briefs')),
      () => {
        throw full
      },
      () => Promise.resolve(events.push('reports')),
    ],
    (error) => {
      events.push(error)
    },
  )
  assert.deepEqual(events, [full, 'briefs', full, 'reports'])
})

async function operation(t: TestSystem, id: string) {
  const { rows } = await t.admin.query<{
    generation: number
    status: string
    reason: string | null
    lease_until: string | null
  }>('SELECT generation,status,reason,lease_until FROM jobs.operation WHERE id=$1', [id])
  assert.ok(rows[0])
  return rows[0]
}

await test('free samples close a lost publication before reusing the slot without dispatching twice', async () => {
  await using t = await setup()
  const { owner, a } = t.fixture
  const worker = await t.worker()
  const start = () => startAudit(t.app, owner, a, randomUUID(), standard)
  const expire = (id: string) =>
    t.admin.query('UPDATE jobs.operation SET lease_until=0 WHERE id=$1', [id])
  try {
    const slots = auditSlots(1)
    for (const cancel of [false, true]) {
      const { operationId: id } = await start()
      const { operationId: next } = await start()
      let calls = 0
      const first = slots.run(
        id,
        () =>
          processAudit(
            worker,
            {
              ...sampleSource,
              async run(...args) {
                calls++
                assert.ok(Number((await operation(t, id)).lease_until) - Date.now() > 8000)
                assert.equal(await work.claim(worker, id, Date.now()), null)
                if (cancel) await cancelAudit(t.app, owner, a, id, { confirmed: true })
                await expire(id)
                return sampleSource.run(...args)
              },
            },
            id,
          ),
        true,
      )
      const second = slots.run(
        next,
        async () => {
          assert.deepEqual(await operation(t, id), {
            generation: 2,
            status: cancel ? 'cancelled' : 'failed',
            reason: cancel ? null : 'interrupted',
            lease_until: null,
          })
          await processAudit(worker, sampleSource, next)
        },
        true,
      )
      await Promise.all([first, second])
      assert.equal(calls, 1)
      assert.equal(
        (await t.admin.query('SELECT FROM data.audit WHERE operation_id=$1', [id])).rowCount,
        0,
      )
      assert.equal((await operation(t, next)).status, 'completed')
    }

    // A replacement may already own the expired job. The original handler
    // cannot close that generation, publish its result or repeat its effect.
    const { operationId: stale } = await start()
    await assert.rejects(
      processAudit(
        worker,
        {
          ...sampleSource,
          async run(...args) {
            await expire(stale)
            assert.equal((await work.claim(worker, stale, Date.now()))?.generation, 2)
            return sampleSource.run(...args)
          },
        },
        stale,
      ),
      { code: 'forbidden' },
    )
    assert.equal((await operation(t, stale)).status, 'acceptance_unknown')
    await prepare(worker, { id: stale, generation: 2 }, Date.now())
  } finally {
    await worker.close()
  }
})

await test('metered samples keep their original lease and provider recovery schedule', async () => {
  await using t = await setup({ price: 100 })
  const { owner, a } = t.fixture
  const worker = await t.worker()
  try {
    const paid = (await startAudit(t.app, owner, a, randomUUID(), standard, euro)).operationId
    const lease = await work.claim(worker, paid, Date.now())
    assert.ok(lease)
    const before = (await operation(t, paid)).lease_until
    assert.ok(before)
    await prepare(worker, lease, Date.now())
    assert.equal((await operation(t, paid)).lease_until, before)
    await t.admin.query('UPDATE jobs.operation SET lease_until=0 WHERE id=$1', [paid])
    assert.equal(await work.claim(worker, paid, Date.now()), null)
  } finally {
    await worker.close()
  }
})

await test('a cancelled sample holds its real slot until the old source returns', async () => {
  await using t = await setup()
  const worker = await t.worker()
  const slots = auditSlots(1)
  const stop = new AbortController()
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<null>()
  try {
    const { operationId } = await startAudit(t.app, t.fixture.owner, t.fixture.a, randomUUID(), standard)
    const first = slots.run(
      operationId,
      () =>
        processAudit(
          worker,
          {
            ...sampleSource,
            run: () => {
              started.resolve()
              return release.promise
            },
          },
          operationId,
          Date.now,
          stop.signal,
        ),
      true,
    )
    await Promise.race([first, started.promise])
    stop.abort()
    const status = async () => (await operation(t, operationId)).status
    for (let i = 0; i < 200 && (await status()) === 'running'; i++) await wait(10)
    assert.equal(await status(), 'failed')
    assert.equal(slots.busy, 1)
    release.resolve(null)
    await first
    assert.equal(slots.busy, 0)
  } finally {
    release.resolve(null)
    await slots.idle()
    await worker.close()
  }
})
