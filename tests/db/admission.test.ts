import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { processAudit } from '@crawlfoundry/core/worker'
import { startAudit, Fault } from '@crawlfoundry/core'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { setup, standard, euro, type TestSystem } from '../setup.ts'

type Start = { id: WorkspaceId; key: string }
function bookings(t: TestSystem, local = false): Start[] {
  return Array.from({ length: 100 }, (_, i) => ({
    id: !local && i % 2 ? t.fixture.b : t.fixture.a,
    key: randomUUID(),
  }))
}
async function race(t: TestSystem, orders: Start[], now?: number) {
  const attempts = await Promise.all(
    orders.map(async ({ id, key }) => {
      try {
        const accepted = await startAudit(
          t.app,
          id === t.fixture.c ? t.fixture.other : t.fixture.owner,
          id,
          key,
          standard,
          euro,
          now ? () => now : Date.now,
        )
        return accepted.operationId
      } catch (error) {
        if (error instanceof Fault && error.code === 'limit_reached') return null
        throw error
      }
    }),
  )
  assert.equal(attempts.filter(Boolean).length, 10)
  return attempts
}
async function totals({ admin, fixture }: TestSystem) {
  const result = await admin.query<{
    reserved: number
    available: number
    jobs: number
    deliveries: number
    revision: number
    ledger: number
    holds: number
  }>(
    `SELECT reserved,balance-reserved AS available,
   (SELECT count(*)::int FROM jobs.operation) AS jobs,
   (SELECT count(*)::int FROM pgboss.job WHERE name='audit-v1') AS deliveries,
   (SELECT sum(revision)::int FROM app.workspace) AS revision,
   (SELECT coalesce(sum(amount),0)::int FROM billing.journal WHERE entry='reserve') AS ledger,
   (SELECT count(*)::int FROM billing.hold h JOIN billing.budget b ON b.id=h.budget
     WHERE b.period<>'monthly') AS holds FROM billing.wallet WHERE organization_id=$1`,
    [fixture.org],
  )
  return result.rows[0]
}
await test('100 distinct requests, one shared wallet, durable successful and denied replays', async () => {
  await using t = await setup({ price: 100 })
  const orders = bookings(t)
  const ids = await race(t, orders)
  const expected = {
    reserved: 1000,
    available: 0,
    jobs: 10,
    deliveries: 10,
    revision: 10,
    ledger: 1000,
    holds: 0,
  }
  assert.deepEqual(await totals(t), expected)
  assert.deepEqual(await race(t, orders), ids)
  assert.deepEqual(await totals(t), expected)
  const order = orders[0]
  assert.ok(order)
  const { a, b, owner } = t.fixture
  for (const [site, limit] of [
    [a, 10],
    [b, 25],
  ] as const) {
    await assert.rejects(
      startAudit(t.app, owner, site, order.key, { mode: 'sample', pageLimit: limit }, euro),
      { code: 'conflict' },
    )
  }
  await assert.rejects(
    startAudit(t.app, owner, a, order.key, standard, { maximum: 110, priceVersion: 1 }),
    { code: 'conflict' },
  )
  await t.admin.query('UPDATE app.membership SET active=false WHERE user_id=$1', [owner.subject])
  await assert.rejects(startAudit(t.app, owner, a, order.key, standard, euro), { code: 'not_found' })
  assert.deepEqual(await totals(t), expected)
})

await test('one idempotency key across connections, no new revision on replay', async () => {
  await using t = await setup()
  const { owner, a } = t.fixture
  const key = randomUUID()
  const results = await Promise.all(
    Array.from({ length: 25 }, () => startAudit(t.app, owner, a, key, standard)),
  )
  assert.equal(new Set(results.map((r) => r.operationId)).size, 1)
  assert.deepEqual(await totals(t), {
    jobs: 1,
    deliveries: 1,
    ledger: 0,
    holds: 0,
    available: 0,
    reserved: 0,
    revision: 1,
  })
})

await test('each registered scope, measure and window under independent contention', async (context) => {
  await using t = await setup({ price: 100 })
  const { org, a, customerA, owner, b } = t.fixture
  const budgets = [
    ['installation', 'local', 'jobs', 'parallel', 10, false],
    ['person', owner.subject, 'jobs', 'daily', 10, false],
    ['organization', org, 'cents', 'lifetime', 1000, false],
    ['customer', customerA, 'pages', 'daily', 250, true],
    ['workspace', a, 'jobs', 'parallel', 10, true],
    ['host', 'garten.example', 'jobs', 'lifetime', 10, true],
  ] as const
  for (const [kind, subject, unit, period, maximum, local] of budgets) {
    await context.test(kind + ' ' + unit + ' ' + period, async () => {
      // Only this disposable cluster is reset. Runtime roles cannot truncate tables.
      await t.admin
        .query(`TRUNCATE jobs.request,jobs.operation,billing.budget,billing.ledger_event,pgboss.job CASCADE;
     UPDATE billing.wallet SET reserved=0,balance=100000;
     UPDATE app.workspace SET revision=0`)
      await t.admin.query('INSERT INTO billing.budget VALUES ($1,$2,$3,$4,$5,$6)', [
        randomUUID(),
        kind,
        subject,
        unit,
        period,
        maximum,
      ])
      const orders = bookings(t, local)
      const yesterday = Date.UTC(2026, 1, 1, 23, 59)
      const ids = await race(t, orders, yesterday)
      assert.deepEqual(await race(t, orders, yesterday), ids)
      assert.deepEqual(await totals(t), {
        reserved: 1000,
        available: 99000,
        jobs: 10,
        deliveries: 10,
        revision: 10,
        ledger: 1000,
        holds: 10,
      })
      const counters = await t.admin.query('SELECT reserved,consumed FROM billing.counter')
      assert.deepEqual(counters.rows, [{ reserved: maximum, consumed: 0 }])
      if (local) await startAudit(t.app, owner, b, randomUUID(), standard, euro, () => yesterday)
      if (period === 'daily') {
        await startAudit(t.app, owner, a, randomUUID(), standard, euro, () => yesterday + 60_000)
        assert.equal((await t.admin.query('SELECT budget FROM billing.counter')).rowCount, 2)
      }
    })
  }
})

await test('shared customer across two sites and one host across payers count settled and held pages together', async (ctx) => {
  await using t = await setup({ price: 100 })
  const { a, b, c, customerA, owner } = t.fixture
  const worker = await t.worker()
  try {
    await t.admin.query('UPDATE app.workspace SET customer_id=$1 WHERE id=$2', [customerA, b])
    await t.admin.query("UPDATE app.workspace SET domain='garten.example' WHERE id=$1", [c])
    const scopes = [
      ['customer', customerA, b],
      ['host', 'garten.example', c],
    ] as const
    for (const [kind, subject, target] of scopes) {
      await ctx.test(kind, async () => {
        await t.admin
          .query(`TRUNCATE jobs.request,jobs.operation,billing.budget,billing.ledger_event,pgboss.job CASCADE;
          UPDATE billing.wallet SET reserved=0,balance=100000;
          UPDATE app.workspace SET revision=0`)
        await t.admin.query("INSERT INTO billing.budget VALUES ($1,$2,$3,'pages','lifetime',253)", [
          randomUUID(),
          kind,
          subject,
        ])
        const first = await startAudit(t.app, owner, a, randomUUID(), standard, euro)
        await processAudit(
          worker,
          {
            run: (effectId) =>
              Promise.resolve({
                id: randomUUID(),
                effectId,
                charge: 80,
                metrics: { pagesChecked: 3, warningCount: 0, findingCount: 0, coverage: 'complete' },
              }),
            lookup: () => assert.fail(),
          },
          first.operationId,
        )
        const orders = bookings(t).map((o) => ({ ...o, id: o.id === b ? target : a }))
        const ids = await race(t, orders)
        assert.deepEqual(await race(t, orders), ids)
        assert.deepEqual((await t.admin.query('SELECT reserved,consumed FROM billing.counter')).rows, [
          { reserved: 250, consumed: 3 },
        ])
        assert.equal((await t.admin.query('SELECT id FROM jobs.operation')).rowCount, 11)
      })
    }
  } finally {
    await worker.close()
  }
})

async function waitForLock(t: TestSystem) {
  for (let i = 0; i < 100; i++) {
    const { rowCount } = await t.admin.query(
      'SELECT 1 FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))',
    )
    if (rowCount) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.fail('the command must actually wait for the other connection')
}

await test('admission crossing UTC midnight honors the new day after the wallet lock', async () => {
  await using t = await setup({ price: 100 })
  const { owner, a, org } = t.fixture
  const midnight = Date.UTC(2026, 6, 5)
  let time = midnight - 1
  const budget = randomUUID()
  await t.admin.query("INSERT INTO billing.budget VALUES ($1,'person',$2,'jobs','daily',1)", [
    budget,
    owner.subject,
  ])
  const request = () => startAudit(t.app, owner, a, randomUUID(), standard, euro, () => time)
  await startAudit(t.app, owner, a, randomUUID(), standard, euro, () => midnight)
  const before = await totals(t)
  await t.admin.query('BEGIN')
  await t.admin.query('SELECT organization_id FROM billing.wallet WHERE organization_id=$1 FOR UPDATE', [
    org,
  ])
  const pending = request()
  try {
    await waitForLock(t)
    time = midnight + 100
  } finally {
    await t.admin.query('COMMIT')
  }
  await assert.rejects(pending, { code: 'limit_reached' })
  assert.deepEqual(await totals(t), before)
})

await test('replay cannot return an operation outside the current customer scope', async () => {
  await using t = await setup()
  const { a, customerB, editor } = t.fixture
  const key = randomUUID()
  await t.admin.query("UPDATE app.membership SET scope='all' WHERE user_id=$1", [editor.subject])
  await startAudit(t.app, editor, a, key, standard)
  await t.admin.query('UPDATE app.workspace SET customer_id=$1 WHERE id=$2', [customerB, a])
  const before = await totals(t)
  await assert.rejects(startAudit(t.app, editor, a, key, standard), { code: 'forbidden' })
  assert.deepEqual(await totals(t), before)
  await startAudit(t.app, editor, a, randomUUID(), standard)
  assert.equal((await totals(t))?.jobs, 2)
})

await test('denial after a lock wait does not commit consent or delivery', async () => {
  await using t = await setup({ price: 100 })
  await t.admin.query('BEGIN')
  await t.admin.query('SELECT organization_id FROM billing.wallet WHERE organization_id=$1 FOR UPDATE', [
    t.fixture.org,
  ])
  const command = startAudit(t.app, t.fixture.editor, t.fixture.a, randomUUID(), standard, euro)
  const denied = assert.rejects(command, { code: 'forbidden' })
  try {
    await waitForLock(t)
    await t.admin.query('UPDATE app.membership SET active=false WHERE user_id=$1', [
      t.fixture.editor.subject,
    ])
  } finally {
    await t.admin.query('COMMIT')
  }
  await denied
  assert.equal((await totals(t))?.jobs, 0)
})
