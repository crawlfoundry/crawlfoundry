import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { sql } from 'drizzle-orm'
import { agents } from '@crawlfoundry/database'
import { agentMeter } from '@crawlfoundry/worker/agent'
import { setup } from '../setup.ts'
import { admission, agent, org, site, task } from './action-agent-fixture.ts'

await test('switching away from the platform stops new calls and preserves pending receipts', async () => {
  await using t = await setup()
  const { owner, org: team, a, other, foreignOrg, c } = t.fixture
  const worker = await t.worker()
  await using stack = new AsyncDisposableStack()
  stack.defer(() => worker.close())
  const lead = agent('strategist', 500)
  await org(t, owner, (tx) => agents.configureAgent(tx, team, lead))
  await org(t, other, (tx) => agents.configureAgent(tx, foreignOrg, agent('strategist', 500)))
  await t.admin.query('UPDATE billing.wallet SET balance=1000 WHERE organization_id=$1', [team])
  await t.admin.query(`INSERT INTO app.provider_setting(kind,settings,sealed,version,updated_at)
    VALUES('openrouter','{"monthlyLimitCents":10000}','simulated',1,1)`)
  const first = await task(t, a)
  const second = await task(t, c)
  await site(t, owner, a, 'start', (tx, s) => agents.startTask(tx, s, first.id, 100, randomUUID()))
  await site(t, other, c, 'start', (tx, s) => agents.startTask(tx, s, second.id, 100, randomUUID()))
  const oldest = async () => (await worker.process((tx) => agents.openWakes(tx, 1)))[0]
  assert.equal((await oldest())?.packageId, first.id)

  const queued = admission(lead, a, 100)
  const active = admission(lead, a, 100)
  const lease = { runId: active.runId, generation: 1 }
  await worker.process(async (tx) => {
    assert.equal(await agents.admitRun(tx, queued), 'admitted')
    assert.equal(await agents.admitRun(tx, active), 'admitted')
    assert.equal(await agents.claimRun(tx, active.runId, active.at), 1)
  })
  const meter = agentMeter(worker)
  const call = {
    lease,
    ref: randomUUID(),
    round: 1,
    model: active.model,
    channel: 'cloud',
    eurPerUsd: '0.9',
    priorCents: 0,
    maximumCents: 30,
    operatorMaximum: 20,
  } satisfies agents.AgentCall
  assert.equal(await meter.reserve(call), 'ok')
  assert.equal(await worker.process((tx) => agents.renewRun(tx, lease, active.at)), true)

  // Hold the first environment insert open. Authorization at send time must
  // wait for its commit even though the previous setting was only a default.
  let authorization: Promise<boolean> | undefined
  await org(t, owner, async (tx) => {
    assert.equal((await agents.setEnvironment(tx, team, 'own_server', 0)).status, 'changed')
    const pid = (await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)).rows[0]!.pid
    authorization = worker.process((w) => agents.renewRun(w, lease, Date.now()))
    for (let i = 0; i < 100; i++) {
      const locks = await t.admin.query(
        'SELECT FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))',
        [pid],
      )
      if (locks.rowCount) return
      await wait(20)
    }
    assert.fail('Expected the model authorization to wait for the environment change')
  })
  assert.equal(await authorization, false)
  assert.equal((await oldest())?.packageId, second.id)
  const claim = () => worker.process((tx) => agents.claimRun(tx, queued.runId, Date.now()))
  assert.equal(await claim(), null)
  assert.equal(await claim(), null)
  assert.equal(await meter.settle(call.ref, 9), true)
  assert.equal(await meter.reserve({ ...call, ref: randomUUID(), round: 2, priorCents: 14 }), 'stopped')
  assert.equal((await t.admin.query('SELECT FROM billing.agent_dispatch')).rowCount, 1)
  await worker.process(async (tx) => {
    assert.equal(
      (await agents.wakeAgent(tx, lease, null, lead.agentId, 'agent', null, Date.now())).status,
      'invalid',
    )
    assert.equal(
      await agents.settleRun(
        tx,
        lease,
        { state: 'cancelled', chargedCents: 14, failure: 'stopped' },
        Date.now(),
      ),
      'settled',
    )
  })
  const result = await t.admin.query(
    `SELECT r.state,r.failure,r.charged_cents,w.reserved::int,w.balance::int
     FROM jobs.agent_run r JOIN billing.wallet w USING(organization_id) WHERE r.id=$1`,
    [queued.runId],
  )
  assert.deepEqual(result.rows, [
    { state: 'cancelled', failure: 'stopped', charged_cents: 0, reserved: 0, balance: 986 },
  ])
})
