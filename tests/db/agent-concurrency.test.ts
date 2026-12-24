import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { defaultAgentModel, platformPrice, type ModelGateway } from '@crawlfoundry/core/agent-loop'
import { agents, agentQueue } from '@crawlfoundry/database'
import { agentMeter, agentWorker, knowledgePort } from '@crawlfoundry/worker/agent'
import { setup } from '../setup.ts'
import { agent, org } from './action-agent-fixture.ts'
import { isolatedAgent, manualSandbox } from './sandbox-access-fixture.ts'

await test('offline checks require the isolated worker, manual start, wallet and current assignment', async () => {
  await using t = await setup()
  const db = await isolatedAgent(t, (error) => assert.fail(error))
  const shared = await t.worker()
  await using stack = new AsyncDisposableStack()
  stack.defer(() => db.close())
  stack.defer(() => shared.close())
  const { claim, lease, instruct } = await manualSandbox(t, db)
  await claim()
  await assert.rejects(
    shared.process((tx) => agents.authorizeSandbox(tx, lease)),
    { code: 'forbidden' },
  )
  await assert.rejects(
    db.process((tx) => agents.authorizeSandbox(tx, { ...lease, generation: 2 })),
    { code: 'forbidden' },
  )
  await instruct()
  assert.equal(await db.process((tx) => agents.authorizeSandbox(tx, lease)), false)
})

await test('two isolated worker slots run three scheduled agents and charge each delivery once', async () => {
  await using t = await setup()
  const { owner, org: team, a } = t.fixture
  const errors: Error[] = []
  const db = await isolatedAgent(t, (error) => errors.push(error))
  await using stack = new AsyncDisposableStack()
  stack.defer(() => db.close())
  await t.admin.query('UPDATE billing.wallet SET balance=2000 WHERE organization_id=$1', [team])
  await t.admin.query(`INSERT INTO app.provider_setting(kind,settings,sealed,version,updated_at)
    VALUES('openrouter','{"monthlyLimitCents":10000}','simulated',1,1)`)
  for (const kind of ['watcher', 'content_maker', 'reviewer'] as const) {
    const configured = await org(t, owner, (tx) => agents.configureAgent(tx, team, agent(kind, 500, a)))
    assert.equal(configured.status, 'created')
  }
  const release = Promise.withResolvers<void>()
  let calls = 0
  let active = 0
  let peak = 0
  const models: ModelGateway = {
    available: () => [
      { provider: 'crawlfoundry', model: defaultAgentModel, label: 'Test', available: true },
    ],
    open: () => ({
      eurPerUsd: '1',
      price: platformPrice(defaultAgentModel)!,
      client: {
        async chat(_request, authorize) {
          if (!(await authorize())) return { ok: false, confirmedUnbilled: true }
          calls++
          peak = Math.max(peak, ++active)
          await release.promise
          active--
          return {
            ok: true,
            text: 'Complete',
            toolCalls: [],
            usage: { inputTokens: 10, outputTokens: 5, costUsd: '0.01' },
          }
        },
      },
    }),
  }
  const stop = await agentWorker(
    db,
    { models, meter: agentMeter(db), knowledge: knowledgePort(), channelOf: () => 'selfhost' },
    { slots: 2, every: 60_000 },
  )
  stack.defer(stop)
  stack.defer(release.resolve)
  const until = async (ready: () => Promise<boolean>) => {
    const deadline = Date.now() + 15_000
    do {
      if (errors.length) throw new AggregateError(errors)
      if (await ready()) return
      await wait(50)
    } while (Date.now() < deadline)
    const runs = await t.admin.query('SELECT state,failure FROM jobs.agent_run')
    assert.fail(JSON.stringify({ calls, active, peak, runs: runs.rows }))
  }
  await until(
    async () => active >= 2 && (await t.admin.query('SELECT FROM jobs.agent_run')).rowCount === 3,
  )
  const started = await t.admin.query('SELECT state FROM jobs.agent_run ORDER BY state')
  assert.deepEqual(started.rows, [{ state: 'queued' }, { state: 'running' }, { state: 'running' }])
  release.resolve()
  const completed = async () =>
    (await t.admin.query("SELECT FROM pgboss.job WHERE name=$1 AND state='completed'", [agentQueue]))
      .rowCount === 3
  await until(completed)
  // Replay a delivered message after the durable run has already settled.
  const replay = await t.admin.query(
    `UPDATE pgboss.job SET state='retry',completed_on=NULL,start_after=now()
     WHERE name=$1 AND id=(SELECT id FROM jobs.agent_run ORDER BY id LIMIT 1)`,
    [agentQueue],
  )
  assert.equal(replay.rowCount, 1)
  await until(completed)
  assert.deepEqual({ calls, peak, active }, { calls: 3, peak: 2, active: 0 })
  const runs = await t.admin.query(
    `SELECT r.state,r.generation,r.charged_cents,u.cost_cents
     FROM jobs.agent_run r JOIN billing.agent_dispatch d ON d.run_id=r.id
     JOIN app.provider_usage u ON u.id=d.ref`,
  )
  assert.deepEqual(
    runs.rows,
    Array.from({ length: 3 }, () => ({
      state: 'completed',
      generation: 1,
      charged_cents: 1,
      cost_cents: 1,
    })),
  )
  const wallet = await t.admin.query(
    'SELECT balance::int,reserved::int FROM billing.wallet WHERE organization_id=$1',
    [team],
  )
  assert.deepEqual(wallet.rows, [{ balance: 1997, reserved: 0 }])
})
