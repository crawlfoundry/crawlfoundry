import assert from 'node:assert/strict'
import { test } from 'node:test'
import { agentQueue, agents, enqueueAgentRun, type Tx } from '@crawlfoundry/database'
import { policy } from '@crawlfoundry/core'
import { restore } from '@crawlfoundry/database/migrate'
import { maintain } from '@crawlfoundry/database/operator'
import { requireRecoveryReady } from '../../deploy/backup-readiness.ts'
import { secret } from '../../tools/postgres.ts'
import { setup } from '../setup.ts'
import { admission, agent, org, task } from './action-agent-fixture.ts'

await test('an uncertain model call fences the current lease and keeps the full hold', async () => {
  await using t = await setup({ passwordHash: secret() })
  const { owner, org: team, a } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const worker = await t.worker()
  await using stack = new AsyncDisposableStack()
  stack.defer(() => worker.close())
  const lead = agent('strategist', 500)
  await org(t, owner, (tx) => agents.configureAgent(tx, team, lead))
  await t.admin.query('UPDATE billing.wallet SET balance=1000 WHERE organization_id=$1', [team])
  const run = admission(lead, a, 100)
  const { runId, at } = run
  const lease = { runId, generation: 1 }
  await worker.process(async (tx) => {
    assert.equal(await agents.admitRun(tx, run), 'admitted')
    assert.equal(await agents.claimRun(tx, runId, at), 1)
    assert.equal(await agents.holdRun(tx, lease), true)
    assert.equal(await agents.claimRun(tx, runId, at + 700_000), null)
    assert.equal(await agents.recoverRuns(tx, at + 700_000), 0)
    assert.equal(await agents.settleRun(tx, lease, { state: 'failed', chargedCents: 0 }, at), 'conflict')
  })
  await assert.rejects(
    worker.process((tx) => agents.renewRun(tx, lease, at)),
    { code: 'forbidden' },
  )
  const result = await t.admin.query(
    `SELECT r.failure,r.charged_cents,w.reserved::int,w.balance::int
     FROM jobs.agent_run r JOIN billing.wallet w USING(organization_id) WHERE r.id=$1`,
    [runId],
  )
  assert.deepEqual(result.rows, [
    { failure: 'acceptance_unknown', charged_cents: null, reserved: 100, balance: 1000 },
  ])
  const check = async (epoch: string, paused: boolean) => {
    const state = await maintain(t.urls.migrate, epoch, { action: 'status', recovery: true })
    assert.partialDeepStrictEqual(state, {
      installed: !paused,
      paused,
      pending: 0,
      reserved: '100',
      recovery: 'wallet',
    })
    assert.ok('recovery' in state && state.recovery === 'wallet')
    const { recovery } = state
    assert.throws(() => requireRecoveryReady(recovery), /wallet/)
  }
  await check(t.epoch, false)
  const epoch = await restore(t.urls.migrate, policy)
  await check(epoch, true)
  await assert.rejects(
    maintain(t.urls.migrate, epoch, {
      action: 'preflight',
      email: 'owner@demo.example',
      operatorProof: { userId: owner.subject, organization: null },
    }),
    /Reconciliation required/,
  )
})

await test('an abandoned agent run closes once without replaying an uncertain model call', async () => {
  await using t = await setup()
  const { owner, org: team, a } = t.fixture
  const worker = await t.worker()
  await using stack = new AsyncDisposableStack()
  stack.defer(() => worker.close())
  const work = <T>(run: (tx: Tx) => Promise<T>) => worker.process(run)
  const lead = agent('strategist', 500)
  assert.equal((await org(t, owner, (tx) => agents.configureAgent(tx, team, lead))).status, 'created')
  await t.admin.query('UPDATE billing.wallet SET balance=1000 WHERE organization_id=$1', [team])
  const { id } = await task(t, a)
  const run = admission(lead, a, 100, { packageId: id })
  const { runId, at } = run
  const claim = (now: number) => work((tx) => agents.claimRun(tx, runId, now))
  const recover = (now: number) => work((tx) => agents.recoverRuns(tx, now))
  await work(async (tx) => {
    assert.equal(await agents.admitRun(tx, run), 'admitted')
    await enqueueAgentRun(tx, worker.queue, runId)
  })
  assert.equal((await worker.queue.fetch(agentQueue))[0]?.id, runId)
  assert.equal(await claim(at), 1)
  const lease = { runId, generation: 1 }
  await work((tx) =>
    agents.writeStep(tx, lease, id, { kind: 'worked', summary: 'Done', costCents: 21 }, at),
  )
  assert.equal(await recover(at + 600_000), 0)
  // An early redelivery acknowledges the job before the lease expires.
  assert.equal(await claim(at + 30_000), null)
  await worker.queue.complete(agentQueue, runId)
  assert.equal(await recover(at + 30_000), 0)
  assert.equal(await claim(at + 600_000), null)
  assert.deepEqual((await Promise.all([recover(at + 600_000), recover(at + 600_000)])).sort(), [0, 1])
  assert.equal(
    await work((tx) => agents.settleRun(tx, lease, { state: 'completed', chargedCents: 99 }, at)),
    'conflict',
  )
  const result = await t.admin.query(
    `SELECT r.state,r.charged_cents,w.reserved::int,w.balance::int
     FROM jobs.agent_run r JOIN billing.wallet w USING(organization_id) WHERE r.id=$1`,
    [runId],
  )
  assert.deepEqual(result.rows, [{ state: 'timed_out', charged_cents: 21, reserved: 0, balance: 979 }])

  const pending = admission(lead, a, 100)
  assert.equal(await work((tx) => agents.admitRun(tx, pending)), 'admitted')
  assert.equal(await work((tx) => agents.claimRun(tx, pending.runId, pending.at)), 1)
  assert.equal(await recover(pending.at + 600_000), 0)
  assert.equal(await recover(pending.at + 700_000), 0)
  const unresolved = await t.admin.query(
    `SELECT r.generation,r.failure,r.charged_cents,w.reserved::int,w.balance::int
     FROM jobs.agent_run r JOIN billing.wallet w USING(organization_id) WHERE r.id=$1`,
    [pending.runId],
  )
  assert.deepEqual(unresolved.rows, [
    { generation: 2, failure: 'acceptance_unknown', charged_cents: null, reserved: 100, balance: 979 },
  ])
})
