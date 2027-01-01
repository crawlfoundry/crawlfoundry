import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { WakeId } from '@crawlfoundry/contracts/agents'
import { planTick, type ModelGateway } from '@crawlfoundry/core/agent-loop'
import { agents, agentQueue, enqueueAgentRun, fetchAgentRun } from '@crawlfoundry/database'
import { agentMeter, agentWorker, knowledgePort } from '@crawlfoundry/worker/agent'
import { workJobs } from '../../apps/worker/src/job.ts'
import { setup } from '../setup.ts'
import { admission, agent, installAgentCatalog, org, task } from './action-agent-fixture.ts'
import { isolatedAgent, manualSandbox } from './sandbox-access-fixture.ts'

await test('one late request gets the next turn after a backlog of twenty, even after a crash', async () => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const db = await isolatedAgent(t, (error) => assert.fail(error))
  stack.defer(() => db.close())
  const { owner, other, org: team, foreignOrg, a, c } = t.fixture
  const first = agent('content_maker', 500, a)
  const second = agent('content_maker', 500, c)
  for (const [who, id, maker] of [
    [owner, team, first],
    [other, foreignOrg, second],
  ] as const) {
    const result = await org(t, who, (tx) => agents.configureAgent(tx, id, maker))
    assert.equal(result.status, 'created')
  }
  const now = Date.now()
  const wake = async (position: number, foreign = false) => {
    const site = foreign ? c : a
    const maker = foreign ? second : first
    const packageId = foreign || !position ? null : (await task(t, site)).id
    const wakeId = WakeId.parse(randomUUID())
    await t.admin.query(
      `INSERT INTO jobs.task_wake(id,organization_id,workspace_id,package_id,target_agent,
         by_actor,reason,requested_at,maximum_cents) VALUES($1,$2,$3,$4,$5,$6,$7,$8,0)`,
      [
        wakeId,
        foreign ? foreignOrg : team,
        site,
        packageId,
        maker.agentId,
        'user:' + (foreign ? other : owner).subject,
        position ? 'user_start_now' : 'schedule',
        now - 1000 + position,
      ],
    )
    return admission(maker, site, 0, { wakeId, packageId, priceVersion: null, at: now })
  }
  const schedule = await wake(0)
  const backlog: agents.Admission[] = []
  for (let n = 1; n <= 20; n++) backlog.push(await wake(n))
  const late = await wake(21, true)
  const wakes = await db.process((tx) => agents.openWakes(tx, 3))
  const expected = [backlog[0]!.wakeId, late.wakeId, backlog[1]!.wakeId]
  assert.deepEqual(
    wakes.map((w) => w.wakeId),
    expected,
  )
  assert.deepEqual(
    planTick({ wakes, schedule: [], now }).map((r) => r.wake?.wakeId),
    expected,
  )
  const ageSchedule = (age: number) =>
    t.admin.query('UPDATE jobs.task_wake SET requested_at=$1 WHERE id=$2', [
      now - 1000 - age,
      schedule.wakeId,
    ])
  await ageSchedule(300_000)
  assert.equal((await db.process((tx) => agents.openWakes(tx, 1)))[0]?.wakeId, schedule.wakeId)
  await ageSchedule(0)
  const hint = await wake(22)
  await t.admin.query(
    "UPDATE jobs.task_wake SET reason='agent',by_actor=$2,requested_at=$3 WHERE id=$1",
    [hint.wakeId, 'agent:' + first.agentId, now - 60_000],
  )
  assert.equal((await db.process((tx) => agents.openWakes(tx, 1)))[0]?.wakeId, backlog[0]!.wakeId)
  const enqueue = (run: agents.Admission) =>
    db.process(async (tx) => {
      assert.equal(await agents.admitRun(tx, run), 'admitted')
      await enqueueAgentRun(tx, db.queue, run.runId)
    })
  // Deliberately enqueue the schedule first and the other organization last.
  for (const run of [schedule, ...backlog, late]) await enqueue(run)
  const next = (slots: number) => db.process((tx) => fetchAgentRun(tx, db.queue, slots))
  await assert.rejects(
    t.app.write(owner, (tx, queue) => fetchAgentRun(tx, queue, 2)),
    {
      code: 'forbidden',
    },
  )
  const crash = new Error('Lost worker before commit')
  await assert.rejects(
    db.process(async (tx) => {
      assert.equal((await fetchAgentRun(tx, db.queue, 1))?.id, backlog[0]!.runId)
      assert.equal(await next(1), undefined)
      throw crash
    }),
    (error) => error === crash,
  )
  const head = await next(1)
  assert.ok(head && head.id === backlog[0]!.runId)
  assert.equal(await next(1), undefined)
  const claim = () => db.process((tx) => agents.claimRun(tx, backlog[0]!.runId, Date.now()))
  assert.equal(await claim(), 1)
  // Simulate a lost worker after claim and delivery expiry. The retry cannot start a second call.
  await db.queue.fail(agentQueue, head)
  await t.admin.query('UPDATE pgboss.job SET start_after=now() WHERE name=$1 AND id=$2', [
    agentQueue,
    head.id,
  ])
  const turn = await next(1)
  assert.ok(turn && turn.id === late.runId)
  await db.queue.complete(agentQueue, turn)
  const retry = await next(1)
  assert.ok(retry && retry.id === head.id && retry.retryCount === 1)
  assert.equal(await claim(), null)
  await db.queue.complete(agentQueue, retry)
  // A second manual start cannot take the other organization's slot.
  const due = admission(second, c, 0, { priceVersion: null })
  await enqueue(due)
  const manual = await next(2)
  assert.ok(manual && manual.id === backlog[1]!.runId)
  const reserved = await next(2)
  assert.ok(reserved && reserved.id === due.runId)
  assert.equal(await next(2), undefined)
  await db.queue.complete(agentQueue, reserved)
  // A single waiting organization may use both slots.
  assert.equal((await next(2))?.id, backlog[2]!.runId)
  assert.equal(await next(2), undefined)
  await ageSchedule(300_000)
  await db.queue.complete(agentQueue, manual)
  const aged = await next(2)
  assert.ok(aged && aged.id === schedule.runId)
  // Loss after fetch, before claim. Only the new attempt may complete it.
  await db.queue.fail(agentQueue, aged)
  await t.admin.query('UPDATE pgboss.job SET start_after=now() WHERE name=$1 AND id=$2', [
    agentQueue,
    aged.id,
  ])
  const resumed = await next(2)
  assert.ok(resumed && resumed.id === aged.id && resumed.retryCount === 1)
  assert.equal((await db.queue.complete(agentQueue, aged)).affected, 0)
  assert.equal(await db.process((tx) => agents.claimRun(tx, schedule.runId, Date.now())), 1)
  assert.equal((await db.queue.complete(agentQueue, resumed)).affected, 1)
})

await test('selected jobs refresh the fetched attempt and abort after losing it', async (context) => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const db = await isolatedAgent(t, (error) => assert.fail(error))
  stack.defer(() => db.close())
  const id = randomUUID()
  await db.queue.send(agentQueue, { v: 1, runId: id }, { id, heartbeatSeconds: 10 })
  const [delivery] = await db.queue.fetch(agentQueue)
  assert.ok(delivery && delivery.id === id)
  context.mock.timers.enable({ apis: ['setInterval'] })
  try {
    const touch = context.mock.method(db.queue, 'touch')
    const aborted: boolean[] = []
    await workJobs(db, agentQueue, { delivery }, async (job) => {
      aborted.push(job.signal.aborted)
      context.mock.timers.tick(5000)
      await touch.mock.calls[0]!.result
      aborted.push(job.signal.aborted)
      await db.queue.fail(agentQueue, delivery)
      context.mock.timers.tick(5000)
      await touch.mock.calls[1]!.result
      aborted.push(job.signal.aborted)
    })
    assert.deepEqual(aborted, [false, false, true])
    assert.equal(touch.mock.callCount(), 2)
    for (const call of touch.mock.calls) assert.deepEqual(call.arguments, [agentQueue, delivery])
    context.mock.timers.tick(5000)
    assert.equal(touch.mock.callCount(), 2)
  } finally {
    context.mock.timers.reset()
  }
  const { rows } = await t.admin.query('SELECT state FROM pgboss.job WHERE name=$1 AND id=$2', [
    agentQueue,
    id,
  ])
  assert.deepEqual(rows, [{ state: 'retry' }])
})

await test('shutdown during selection returns the delivery without claiming the run', async () => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const db = await isolatedAgent(t, (error) => assert.fail(error))
  stack.defer(() => db.close())
  const { owner, org: team, a } = t.fixture
  const maker = agent('content_maker', 500, a)
  await org(t, owner, (tx) => agents.configureAgent(tx, team, maker))
  const run = admission(maker, a, 0, { priceVersion: null })
  await db.process(async (tx) => {
    assert.equal(await agents.admitRun(tx, run), 'admitted')
    await enqueueAgentRun(tx, db.queue, run.runId)
  })
  await t.admin.query('BEGIN')
  let stop: Awaited<ReturnType<typeof agentWorker>> | undefined
  try {
    await t.admin.query('SELECT FROM pgboss.job WHERE name=$1 AND id=$2 FOR UPDATE', [
      agentQueue,
      run.runId,
    ])
    stop = await agentWorker(
      db,
      {
        models: { available: () => [], open: () => null },
        meter: agentMeter(db),
        knowledge: knowledgePort(),
        channelOf: () => 'selfhost',
      },
      { slots: 1, every: 60_000 },
    )
    const end = Date.now() + 10_000
    while (
      !(
        await t.admin.query(
          'SELECT FROM pg_locks WHERE NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))',
        )
      ).rowCount
    ) {
      assert.ok(Date.now() < end, 'Expected a pending fetch')
      await wait(10)
    }
  } finally {
    const stopped = stop?.()
    await t.admin.query('ROLLBACK')
    await stopped
  }
  const { rows } = await t.admin.query(
    `SELECT r.state,q.state AS delivery FROM jobs.agent_run r JOIN pgboss.job q ON q.id=r.id
     WHERE q.name=$1 AND r.id=$2`,
    [agentQueue, run.runId],
  )
  assert.deepEqual(rows, [{ state: 'queued', delivery: 'created' }])
  const next = await db.process((tx) => fetchAgentRun(tx, db.queue, 1))
  assert.ok(next && next.id === run.runId && next.retryCount === 0)
})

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
  await installAgentCatalog(t.app)
  const models: ModelGateway = {
    available: () => [],
    eurPerUsd: () => '1',
    open: ({ price }) => ({
      eurPerUsd: '1',
      price: price!,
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
    { slots: 2, every: 1000 },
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
  // Even with both slots busy, a new start must be evaluated before its preview expires.
  const wake = randomUUID()
  await t.admin.query(
    `INSERT INTO jobs.task_wake(id,organization_id,workspace_id,package_id,target_agent,
       by_actor,reason,requested_at,maximum_cents)
     SELECT $1,organization_id,workspace_id,$2,agent_id,$3,'user_start_now',$4,501
     FROM jobs.agent_run WHERE state='running' LIMIT 1`,
    [wake, (await task(t, a)).id, 'user:' + owner.subject, Date.now()],
  )
  await until(async () => {
    const { rowCount } = await t.admin.query(
      "SELECT FROM jobs.task_wake WHERE id=$1 AND state='cancelled'",
      [wake],
    )
    return rowCount === 1
  })
  assert.equal(active, 2)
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
