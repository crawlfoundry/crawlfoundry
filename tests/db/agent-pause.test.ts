import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import { platformGateway, runAgent, schedulePass } from '@crawlfoundry/core/agent-loop'
import { startTask } from '@crawlfoundry/core/tasks'
import { agents } from '@crawlfoundry/database'
import { agentMeter, knowledgePort, runStore } from '@crawlfoundry/worker/agent'
import { pricing, schedulerStore } from '../../apps/worker/src/agent/store.ts'
import { directTaskFixture } from './agent-direct-fixture.ts'

async function admitted(stack: AsyncDisposableStack) {
  const t = await directTaskFixture(stack)
  const { db, lead, app, owner, org } = t
  await t.start(lead)
  const [run] = await schedulePass({
    store: schedulerStore(db, pricing(db, () => 'selfhost').price),
    models: platformGateway(t.hub.profile),
    knowledgeVersion: 'test',
    clock: Date.now,
  })
  assert.ok(run && run.outcome === 'admitted')
  const change = async (state: 'active' | 'paused', revision: number) => {
    const result = await app.write(owner, (tx) =>
      agents.configureAgent(tx, org, { ...lead, state, revision }),
    )
    assert.equal(result.status, 'changed')
  }
  const row = async () => {
    const view = await app.read(owner, (tx) => agents.overview(tx, org))
    return view.agents.find((a) => a.agentId === lead.agentId)!
  }
  const claim = async () => {
    const generation = await db.process((tx) => agents.claimRun(tx, run.runId, Date.now()))
    assert.ok(generation)
    return { runId: run.runId, generation }
  }
  return { ...t, runId: run.runId, change, row, claim }
}
// Runs the agent with simulated answers. Each one costs one cent.
function play(t: Awaited<ReturnType<typeof admitted>>, answer: (n: number) => Promise<unknown[]>) {
  let calls = 0
  const models = platformGateway(t.hub.profile, async () => {
    const tools = await answer(++calls)
    return JSON.stringify({
      id: randomUUID(),
      choices: [{ message: { content: 'Done', tool_calls: tools } }],
      usage: { prompt_tokens: 10, completion_tokens: 20, cost: '0.01' },
    })
  })
  return runAgent(t.runId, {
    store: runStore(t.db),
    models,
    knowledge: knowledgePort(),
    meter: agentMeter(t.db),
    channel: () => Promise.resolve('selfhost'),
    clock: Date.now,
  })
}

await test('pause during a provider purchase keeps its receipt and allows one tool-free answer', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await admitted(stack)
  const request = z.object({
    tools: z.array(z.unknown()).optional(),
    messages: z.array(z.looseObject({ role: z.string(), content: z.string() })),
  })
  const requests: z.infer<typeof request>[] = []
  const models = platformGateway(t.hub.profile, async ({ body }) => {
    requests.push(request.parse(JSON.parse(body!)))
    if (requests.length === 1) await t.change('paused', 1)
    return JSON.stringify({
      id: randomUUID(),
      choices: [{ message: { content: 'Done', tool_calls: [t.plan] } }],
      usage: { prompt_tokens: 10, completion_tokens: 20, cost: '0.01' },
    })
  })
  const result = await runAgent(t.runId, {
    store: runStore(t.db),
    models,
    knowledge: knowledgePort(),
    meter: agentMeter(t.db),
    channel: () => Promise.resolve('selfhost'),
    clock: Date.now,
  })
  assert.equal(requests.length, 2)
  assert.equal(requests[1]!.tools, undefined)
  assert.deepEqual(requests[1]!.messages.at(-1), {
    role: 'system',
    content: 'Bring your work to a clean end immediately. Start nothing new.',
  })
  assert.partialDeepStrictEqual(result, { state: 'cancelled', failure: 'stopped', chargedCents: 2 })
  const { rows } = await t.admin.query(
    `SELECT r.state,r.charged_cents,
      (SELECT count(*)::int FROM billing.agent_dispatch d JOIN app.provider_usage u ON u.id=d.ref
        WHERE d.run_id=r.id AND u.cost_cents=1) AS paid,
      (SELECT count(*)::int FROM data.task_step WHERE run_id=r.id) AS steps
     FROM jobs.agent_run r WHERE r.id=$1`,
    [t.runId],
  )
  assert.deepEqual(rows, [{ state: 'cancelled', charged_cents: 2, paid: 2, steps: 0 }])
  assert.equal((await t.row()).stopping, false)
})

await test('a dead worker and immediate resume cannot reopen the paused generation', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await admitted(stack)
  const { runId, db } = t
  const generation = await db.process((tx) => agents.claimRun(tx, runId, Date.now()))
  assert.ok(generation)
  const lease = { runId, generation }
  await t.change('paused', 1)
  assert.partialDeepStrictEqual(await t.row(), { stopping: true, state: 'paused' })
  const deadline = await db.process((tx) => agents.pauseDeadline(tx, lease))
  assert.ok(deadline)
  const { rows } = await t.admin.query(
    'SELECT (deadline-requested_at)::int AS grace FROM jobs.agent_stop WHERE run_id=$1',
    [runId],
  )
  assert.deepEqual(rows, [{ grace: 30000 }])
  await t.change('active', 2)
  assert.equal(await db.process((tx) => agents.renewRun(tx, lease, Date.now())), false)
  assert.equal(await db.process((tx) => agents.pauseDeadline(tx, lease)), deadline)
  await assert.rejects(
    db.process((tx) =>
      agents.writeStep(tx, lease, t.packageId, { kind: 'worked', summary: 'Late' }, Date.now()),
    ),
    { code: 'forbidden' },
  )
  const meter = agentMeter(db)
  const call: agents.AgentCall = {
    lease,
    ref: randomUUID(),
    round: 1,
    model: t.model,
    channel: 'selfhost',
    eurPerUsd: '1',
    priorCents: 0,
    maximumCents: 1,
    operatorMaximum: 1,
  }
  assert.equal(await meter.reserve(call), 'stopped')
  assert.equal(await meter.reserve({ ...call, closing: true }), 'stopped')
  const recover = (at: number) => db.process((tx) => agents.recoverRuns(tx, at))
  assert.equal(await recover(deadline - 1), 0)
  assert.equal(await recover(deadline), 1)
  assert.equal(await recover(deadline + 1), 0)
  assert.partialDeepStrictEqual(await t.row(), { state: 'active', stopping: false })
  const end = await t.admin.query(
    `SELECT state,failure,charged_cents,
      (SELECT count(*)::int FROM billing.agent_hold WHERE run_id=r.id AND NOT settled) AS holds
     FROM jobs.agent_run r WHERE r.id=$1`,
    [runId],
  )
  assert.deepEqual(end.rows, [{ state: 'cancelled', failure: 'stopped', charged_cents: 0, holds: 0 }])
})

await test('a model call past the deadline is charged once by the worker that sent it', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await admitted(stack)
  const recovered: number[] = []
  const recover = async () => {
    recovered.push(
      await t.db.process(agents.recoverPauses),
      await t.db.process((tx) => agents.recoverRuns(tx, Date.now())),
    )
  }
  const result = await play(t, async () => {
    await t.change('paused', 1)
    await t.admin.query(
      'UPDATE jobs.agent_stop SET requested_at=requested_at-31000,deadline=deadline-31000',
    )
    await recover()
    assert.equal((await t.row()).stopping, true)
    return [t.plan]
  })
  await recover()
  assert.deepEqual(recovered, [0, 0, 0, 0])
  assert.partialDeepStrictEqual(result, { state: 'cancelled', failure: 'stopped', chargedCents: 1 })
  const { rows } = await t.admin.query(
    `SELECT r.state,r.failure,r.charged_cents,
      (SELECT array_agg(u.cost_cents) FROM billing.agent_dispatch d JOIN app.provider_usage u ON u.id=d.ref
        WHERE d.run_id=r.id) AS paid,
      (SELECT count(*)::int FROM billing.agent_hold WHERE run_id=r.id AND NOT settled) AS holds
     FROM jobs.agent_run r WHERE r.id=$1`,
    [t.runId],
  )
  assert.deepEqual(rows, [
    { state: 'cancelled', failure: 'stopped', charged_cents: 1, paid: [1], holds: 0 },
  ])
  assert.equal((await t.row()).stopping, false)
})

await test('a pause keeps the step of saved work and its cost', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await admitted(stack)
  const question = t.command('ask_user', { packageId: t.packageId, question: 'Which title?' })
  const result = await play(t, async (n) => {
    if (n === 2) await t.change('paused', 1)
    return n === 1 ? [question] : []
  })
  assert.partialDeepStrictEqual(result, { state: 'cancelled', failure: 'stopped', chargedCents: 3 })
  const { rows } = await t.admin.query(
    'SELECT kind,summary,cost_cents FROM data.task_step WHERE run_id=$1',
    [t.runId],
  )
  assert.deepEqual(rows, [{ kind: 'waitingForUser', summary: 'Which title?', cost_cents: 3 }])
})

await test('the closing step exists once and only for a paused run', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await admitted(stack)
  const lease = await t.claim()
  const close = () =>
    t.db.process((tx) =>
      agents.writeClosingStep(tx, lease, { kind: 'planned', summary: 'Saved' }, Date.now()),
    )
  assert.equal(await close(), null)
  await t.change('paused', 1)
  assert.ok(await close())
  assert.equal(await close(), null)
  await assert.rejects(
    t.db.process((tx) =>
      agents.writeClosingStep(tx, { ...lease, generation: 9 }, { kind: 'planned', summary: 'Late' }, 1),
    ),
    { code: 'forbidden' },
  )
})

await test('a held run does not count as stopping and a new start waits for the paused one', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await admitted(stack)
  const lease = await t.claim()
  await assert.rejects(startTask(t.app, t.owner, t.a, t.packageId, { quote: true }), {
    code: 'conflict',
    details: { reason: 'busy', start: { runId: t.runId } },
  })
  await t.change('paused', 1)
  await t.change('active', 2)
  // The first run still holds its whole maximum.
  await t.admin.query('UPDATE app.agent SET budget_cents=1500 WHERE id=$1', [t.lead.agentId])
  const wake = await t.start(t.lead)
  const open = async () => (await t.db.process((tx) => agents.openWakes(tx, 50))).map((w) => w.wakeId)
  assert.deepEqual(await open(), [])
  assert.equal((await t.row()).stopping, true)
  // Without its receipt the run ends only by reconciliation, not by itself.
  await t.db.process((tx) => agents.holdRun(tx, lease))
  assert.equal((await t.row()).stopping, false)
  assert.deepEqual(await open(), [wake])
  await t.admin.query('DELETE FROM jobs.agent_stop')
  await t.change('paused', 3)
  assert.equal((await t.admin.query('SELECT FROM jobs.agent_stop')).rowCount, 0)
})

await test('the own computer takes a paused task again, a stopped one only with a new brief', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await admitted(stack)
  await t.claim()
  await t.change('paused', 1)
  await t.admin.query("UPDATE jobs.agent_run SET environment='own_computer'")
  await t.admin.query(
    "SELECT set_config('cf.epoch',epoch::text,false),set_config('cf.policy',policy,false) FROM app.installation",
  )
  const takes = async () => {
    const { rows } = await t.admin.query<{ takes: boolean }>(
      `SELECT jobs.computer_takes(jsonb_populate_record(NULL::app.agent_computer,jsonb_build_object('owner_id',$1::text,
         'program','claude','method','key','models',jsonb_build_array(jsonb_build_object('id',a.fixed_model)))),
        jsonb_populate_record(a,'{"fixed_provider":"anthropic"}'),r.workspace_id,r.package_id,$1) AS takes
       FROM jobs.agent_run r JOIN app.agent a ON a.id=r.agent_id WHERE r.id=$2`,
      [t.owner.subject, t.runId],
    )
    return rows[0]?.takes
  }
  assert.equal(await takes(), true)
  await t.admin.query("INSERT INTO jobs.agent_stop VALUES($1,'user:x',1) ON CONFLICT DO NOTHING", [
    t.runId,
  ])
  assert.equal(await takes(), false)
})

await test('a pause and a working run never wait for each other in a circle', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await admitted(stack)
  const { db, app, owner, org, lead } = t
  const lease = await t.claim()
  const tries = { worker: 0, person: 0 }
  let pause: Promise<unknown> | undefined
  await db.process(async (tx) => {
    tries.worker++
    // Every write of the worker locks its run first.
    await agents.pauseDeadline(tx, lease)
    pause ??= app.write(owner, (other) => {
      tries.person++
      return agents.configureAgent(other, org, { ...lead, state: 'paused', revision: 1 })
    })
    const waiting = async () => {
      await t.admin.query('SELECT pg_stat_clear_snapshot()')
      const { rowCount } = await t.admin.query(
        `SELECT FROM pg_stat_activity WHERE datname=current_database() AND cardinality(pg_blocking_pids(pid))>0`,
      )
      return rowCount
    }
    for (const end = Date.now() + 10_000; !(await waiting()); await sleep(10))
      assert.ok(Date.now() < end, 'the pause never arrived')
    assert.equal(await agents.renewRun(tx, lease, Date.now()), true)
  })
  await pause
  assert.deepEqual(tries, { worker: 1, person: 1 })
  assert.equal((await t.row()).stopping, true)
})
