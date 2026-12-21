import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { agentQueue, agents } from '@crawlfoundry/database'
import { pricing, runStore, schedulerStore } from '../../apps/worker/src/agent/store.ts'
import { setup } from '../setup.ts'
import { admission, agent, org } from './action-agent-fixture.ts'
import { isolatedAgent } from './sandbox-access-fixture.ts'

await test('100 distinct agent requests across two workspaces share one EUR 10 wallet and commit with their deliveries', async () => {
  await using t = await setup({ price: 100 })
  const { a, b, org: team, owner } = t.fixture
  const db = await isolatedAgent(t, (error) => assert.fail(error))
  await using stack = new AsyncDisposableStack()
  stack.defer(() => db.close())
  // Separate agents ensure their individual row locks cannot serialize the shared wallet test.
  const first = agent('content_maker', 10_000, a)
  const second = agent('reviewer', 10_000, b)
  for (const candidate of [first, second]) {
    const result = await org(t, owner, (tx) => agents.configureAgent(tx, team, candidate))
    assert.equal(result.status, 'created')
  }
  // Observe the parent counter without imposing a tighter limit than the wallet.
  const budget = randomUUID()
  await t.admin.query(
    "INSERT INTO billing.budget VALUES ($1,'organization',$2,'cents','lifetime',10000)",
    [budget, team],
  )
  const { price } = pricing(db, () => 'selfhost')
  const scheduler = schedulerStore(db, price)
  const worker = runStore(db)
  for (const site of [a, b])
    assert.deepEqual(await scheduler.price(site), { billed: true, channel: 'selfhost', priceVersion: 1 })

  async function revisions() {
    const result = await t.admin.query<{ id: string; revision: number; agent_revision: number }>(
      `SELECT w.id, w.revision, a.revision AS agent_revision FROM app.workspace w
       JOIN app.agent a ON a.workspace_id=w.id WHERE w.organization_id=$1 ORDER BY w.id`,
      [team],
    )
    assert.equal(result.rowCount, 2)
    return result.rows
  }

  async function check(reserved: number, total: number) {
    const result = await t.admin.query(
      `SELECT balance,reserved,(book.snapshot->>'matched')::boolean AS matched,
        (book.snapshot->>'availableCents')::int AS available,
        (SELECT coalesce(sum(reserved),0)::int FROM billing.counter WHERE budget=$3) AS counter,
        (SELECT coalesce(sum(amount),0)::int FROM billing.agent_hold WHERE budget=$3 AND NOT settled) AS held,
        (SELECT count(*)::int FROM jobs.agent_run) AS runs,
        (SELECT count(*)::int FROM pgboss.job WHERE name=$4) AS deliveries,
        (SELECT count(*)::int FROM billing.ledger_event WHERE source='agent' AND kind='reserve') AS bookings,
        (SELECT count(*)::int FROM billing.agent_dispatch) AS calls
       FROM billing.wallet CROSS JOIN billing.reconciliation($1,$2) AS book(snapshot)
       WHERE organization_id=$1`,
      [team, Date.now(), budget, agentQueue],
    )
    assert.deepEqual(result.rows, [
      {
        balance: 1000,
        reserved,
        available: 1000 - reserved,
        matched: true,
        counter: reserved,
        held: reserved,
        runs: total,
        deliveries: total,
        bookings: total,
        calls: 0,
      },
    ])
  }

  // Fail after the worker completed both writes, before PostgreSQL can commit either of them.
  const stop = new Error('Abort agent admission before commit')
  const interrupted = schedulerStore(
    {
      ...db,
      process: (callback) =>
        db.process(async (tx) => {
          assert.equal(await callback(tx), 'admitted')
          throw stop
        }),
    },
    price,
  )
  const retry = admission(first, a, 100)
  const initial = await revisions()
  await assert.rejects(interrupted.admit(retry), (error) => error === stop)
  assert.equal(await worker.claim(retry.runId, Date.now()), null)
  assert.deepEqual(await revisions(), initial)
  await check(0, 0)

  const orders = Array.from({ length: 100 }, (_, i) =>
    i % 2 ? admission(first, a, 100) : admission(second, b, 100),
  )
  assert.equal(new Set(orders.map((order) => order.request)).size, 100)
  const race = () => Promise.all(orders.map((order) => scheduler.admit(order)))
  const results = await race()
  const accepted = orders.filter((_, i) => results[i] === 'admitted')
  assert.equal(accepted.length, 10)
  assert.equal(results.filter((outcome) => outcome === 'balance').length, 90)
  await check(1000, 10)
  const receipts = await t.admin.query(
    `SELECT r.id AS "runId", r.request, r.workspace_id AS "workspaceId" FROM jobs.agent_run r
     JOIN pgboss.job j ON j.id=r.id AND j.name=$1 AND j.data->>'runId'=r.id::text
     JOIN billing.ledger_event e ON e.source_id=r.id AND e.source='agent' AND e.kind='reserve'
     JOIN billing.agent_hold h ON h.run_id=r.id AND h.budget=$2 AND h.amount=100 AND NOT h.settled
     WHERE r.state='queued' AND r.maximum_cents=100 AND r.charged_cents IS NULL
       AND e.organization_id=$3 AND e.beneficiary=$4 AND e.cents=100 AND e.price_version=1`,
    [agentQueue, budget, team, owner.subject],
  )
  assert.deepEqual(
    new Set(receipts.rows),
    new Set(accepted.map(({ runId, request, workspaceId }) => ({ runId, request, workspaceId }))),
  )

  // A replay cannot reserve or enqueue again. Changing the run behind an existing key is refused.
  const admitted = await revisions()
  assert.deepEqual(
    await race(),
    results.map((result) => (result === 'admitted' ? 'same' : 'balance')),
  )
  const [booked] = accepted
  assert.ok(booked)
  assert.equal(await scheduler.admit({ ...booked, runId: retry.runId }), 'conflict')
  assert.equal(await scheduler.admit(retry), 'balance')
  assert.deepEqual(await revisions(), admitted)
  await check(1000, 10)

  // Only after a cancellation releases its full euro can the rolled-back key be admitted.
  const { runId } = booked
  assert.equal(await worker.claim(runId, Date.now()), 1)
  assert.equal(
    await worker.settle({ runId, generation: 1 }, { state: 'cancelled', chargedCents: 0 }, Date.now()),
    'settled',
  )
  await check(900, 10)
  assert.equal(await scheduler.admit(retry), 'admitted')
  assert.equal(await scheduler.admit(retry), 'same')
  await check(1000, 11)
})
