import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { PackageId } from '@crawlfoundry/contracts/access'
import { ProposalId } from '@crawlfoundry/contracts/agents'
import { digest } from '@crawlfoundry/core'
import { operatorCents, runCents } from '@crawlfoundry/core/agent-loop'
import { stopTask } from '@crawlfoundry/core/agent-starts'
import { startTask } from '@crawlfoundry/core/tasks'
import { offerProjects } from '@crawlfoundry/core/repository-change'
import { agentCatalog } from '@crawlfoundry/server/agent-catalog'
import { agents } from '@crawlfoundry/database'
import { maintain, Maintenance } from '@crawlfoundry/database/operator'
import { seed } from '@crawlfoundry/database/testing'
import { agentMeter, pricing, schedulerStore } from '../../apps/worker/src/agent/store.ts'
import { setPurchaseChannel } from '../../packages/database/src/purchase-channel.ts'
import { sharedPostgres } from '../../tools/shared-postgres.ts'
import { agreedCloud } from '../cloud-purchase.ts'
import { admission, agent, day, installAgentCatalog } from './action-agent-fixture.ts'
import { access, role } from './connect-link-fixture.ts'
import { isolatedAgent } from './sandbox-access-fixture.ts'

const model = 'anthropic/claude-sonnet-5.6'

async function shop(stack: AsyncDisposableStack, funded = true, open = true) {
  const t = await agreedCloud(stack, funded)
  const { app, cash, a, org, owner, urls, epoch } = t
  const pg = stack.use(await sharedPostgres())
  const worker = await isolatedAgent({ pg, urls, epoch }, (err) => assert.fail(err), 'cloud')
  stack.defer(() => worker.close())
  const maker = {
    ...agent('content_maker', 1000, a),
    model: { policy: 'fixed', fixedModel: { provider: 'crawlfoundry', model } } as const,
  }
  assert.equal((await app.write(owner, (tx) => agents.configureAgent(tx, org, maker))).status, 'created')
  await cash.query(
    `INSERT INTO app.provider_setting(kind,settings,sealed,version,grant_id,updated_at,tested_at,test_outcome)
     VALUES('openrouter',$1,'simulation-only',3,$2,1,2,'ok')`,
    [{ models: [model], eurPerUsd: '1', monthlyLimitCents: 10000 }, randomUUID()],
  )
  await installAgentCatalog(app)
  const channel = (enabled: boolean) =>
    setPurchaseChannel(cash, { channel: 'cloud', supplier: 'openrouter', open: enabled, by: 'operator' })
  const agree = async () => {
    const { rows } = await cash.query<{ hash: string }>('SELECT billing.model_account() AS hash')
    await t.agree({ supplier: 'openrouter', products: ['agent'], accountHash: rows[0]!.hash })
  }
  const beat = () =>
    worker.process((tx) =>
      agents.beat(tx, {
        instance: randomUUID(),
        slots: 2,
        busy: 0,
        keyReady: true,
        stopping: false,
      }),
    )
  if (open) {
    await beat()
    await agree()
    await channel(true)
  }
  const home = { a, owner, maker }
  const create = async (cap = 50, { a, owner, maker } = home) => {
    const id = PackageId.parse(randomUUID())
    await cash.query(
      'INSERT INTO data.work_package(id,workspace_id,creator,fingerprint,created_at) VALUES($1,$2,$3,$4,$5)',
      [id, a, owner.subject, randomUUID(), Date.now()],
    )
    await cash.query(
      `INSERT INTO data.work_brief(workspace_id,package_id,version,body,reason,actor,agent_id,requester,created_at)
       VALUES($1,$2,1,data.brief_default('user',$3)||$4::jsonb,'assigned','system',$5,'system',$3)`,
      [
        a,
        id,
        Date.now(),
        {
          assignee: maker.agentId,
          goal: 'Fix the title',
          acceptance: ['Short title'],
          budgetCapCents: cap,
        },
        maker.agentId,
      ],
    )
    return id
  }
  const preview = async (id: PackageId, { a, owner } = home) => {
    const offer = await startTask(app, owner, a, id, { quote: true })
    assert.ok('wallet' in offer && offer.wallet)
    const { payer, model: chosen, proof, expiresAt, markupPercent } = offer.wallet
    assert.deepEqual([payer, chosen, markupPercent], ['wallet', model, 50])
    assert.ok(expiresAt > Date.now() && expiresAt <= Date.now() + 300000)
    return { key: randomUUID(), maximumCents: offer.maximumCents, wallet: { proof, expiresAt } }
  }
  const scheduler = schedulerStore(worker, pricing(worker, () => 'cloud').price)
  const request = async (id: PackageId, buyer = home) => {
    const { a, owner, maker } = buyer
    const input = await preview(id, buyer)
    const start = () => startTask(app, owner, a, id, input)
    const result = await start()
    assert.ok('status' in result && result.status === 'requested' && result.wakeId)
    const wake = (await scheduler.openWakes(50)).find((k) => k.wakeId === result.wakeId)
    assert.ok(wake?.approved && wake.maximumCents)
    const price = await scheduler.price(a)
    assert.ok(price?.billed && price.channel === 'cloud' && !price.instruction)
    const order = admission(maker, a, wake.maximumCents, {
      packageId: id,
      wakeId: result.wakeId,
      model,
      briefVersion: wake.briefVersion ?? null,
      priceVersion: price.priceVersion,
    })
    return { order, input, start, admit: () => scheduler.admit(order, wake.approved) }
  }
  const claim = async (id?: PackageId, buyer = home) => {
    const { a, maker } = buyer
    const task = id ?? (await create(50, buyer))
    const { order, admit, start, input } = await request(task, buyer)
    assert.equal(await admit(), 'admitted')
    assert.equal(await admit(), 'same')
    assert.deepEqual(await start(), {
      status: 'same',
      workspaceId: a,
      packageId: task,
      agentId: maker.agentId,
      wakeId: order.wakeId,
    })
    const { runId } = order
    const generation = await worker.process((tx) => agents.claimRun(tx, runId, Date.now()))
    assert.ok(generation)
    const lease = { runId, generation }
    const agenda = await worker.process((tx) => agents.agenda(tx, lease))
    assert.ok(agenda.run.sale && !agenda.run.cloud && agenda.run.price?.tariff)
    const meter = agentMeter(worker)
    const call = (round: number, priorCents: number) => ({
      ref: randomUUID(),
      lease,
      round,
      model,
      channel: 'cloud' as const,
      eurPerUsd: '1',
      priorCents,
      maximumCents: 3,
      operatorMaximum: 2,
    })
    const record = async (round: number, prior: number) => {
      const next = call(round, prior)
      assert.equal(await meter.reserve(next), 'ok')
      assert.equal(await worker.process((tx) => agents.renewRun(tx, lease, Date.now())), true)
      assert.equal(
        await meter.record(lease, next.ref, {
          provider: 'openrouter',
          hash: digest(next.ref),
          usd: '0.001',
        }),
        true,
      )
      assert.ok(await meter.settle(next.ref, 1))
    }
    const save = () =>
      worker.process((tx) =>
        agents.writeStep(tx, lease, task, { kind: 'worked', summary: 'New title' }, Date.now()),
      )
    const finish = (chargedCents: number, state: 'cancelled' | 'completed' = 'cancelled') =>
      worker.process((tx) => agents.settleRun(tx, lease, { state, chargedCents }, Date.now()))
    return { runId, lease, meter, call, record, save, finish, input, task, agenda }
  }
  return {
    ...t,
    regular: t.worker,
    worker,
    maker,
    channel,
    agree,
    beat,
    create,
    preview,
    request,
    claim,
  }
}

await test('self-hosted keys and Connect never offer or accept the Cloud wallet', async () => {
  await using pg = await sharedPostgres()
  for (const mode of ['selfhost', 'connect-local'] as const) {
    await using stack = new AsyncDisposableStack()
    const { urls, epoch } = await pg.live(mode)
    const { a, owner } = await seed(urls.migrate, epoch)
    const run = await role(stack, urls.app, epoch)
    assert.equal(await run(owner, 'data.agent_sale_offer($1)', [a]), null)
    assert.deepEqual(
      await run(owner, 'data.sale_agent_start($1,$2,1,$3,$4::jsonb)', [
        a,
        randomUUID(),
        randomUUID(),
        {},
      ]),
      { status: 'conflict' },
    )
  }
})

await test('a manual sale requires the switch, matching agreement, operator limit and live agent', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack, true, false)
  const { a, app, cash, org, owner, fixture } = t
  const task = await t.create()
  const closed = async () => {
    const view = await app.read(owner, (tx) => agents.readiness(tx, org))
    assert.deepEqual(view.source.options.find((item) => item.kind === 'cloud')?.blockedBy, [
      'not_released',
    ])
    await assert.rejects(t.preview(task), { code: 'conflict' })
    assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 0 })
  }
  await closed()
  await t.beat()
  await t.channel(true)
  await closed()
  await t.channel(false)
  await t.agree()
  await closed()
  await cash.query(
    "UPDATE app.provider_setting SET settings=jsonb_set(settings,'{monthlyLimitCents}','0') WHERE kind='openrouter'",
  )
  await t.channel(true)
  await closed()
  await cash.query(
    "UPDATE app.provider_setting SET settings=jsonb_set(settings,'{monthlyLimitCents}','10000') WHERE kind='openrouter'",
  )
  await cash.query('UPDATE app.agent_service SET stopped_at=seen_at')
  await closed()
  await t.beat()
  const buy = await t.preview(task)
  await assert.rejects(
    startTask(app, owner, a, task, { ...buy, wallet: { ...buy.wallet, expiresAt: Date.now() - 1 } }),
    { code: 'conflict' },
  )
  await assert.rejects(
    startTask(app, owner, a, task, { ...buy, wallet: { ...buy.wallet, proof: '0'.repeat(64) } }),
    { code: 'conflict' },
  )
  await assert.rejects(
    startTask(
      app,
      { kind: 'api', digest: digest(randomUUID()), client: 'test', resource: a },
      a,
      task,
      buy,
    ),
    { code: 'forbidden' },
  )
  await assert.rejects(startTask(app, t.other, a, task, buy))
  await assert.rejects(startTask(app, owner, fixture.b, task, buy))
  await assert.rejects(startTask(app, t.reader, a, task, { quote: true }), { code: 'forbidden' })
  await cash.query(
    "UPDATE billing.budget SET maximum=0 WHERE kind='member' AND subject=billing.member_subject($1,$2)",
    [org, t.editor.subject],
  )
  await assert.rejects(startTask(app, t.editor, a, task, { quote: true }), { code: 'spending_limit' })
  await assert.rejects(startTask(app, owner, a, task, { ...buy, maximumCents: 49 }), {
    code: 'conflict',
  })
  assert.equal((await cash.query('SELECT FROM billing.agent_sale')).rowCount, 0)
  assert.equal(
    (
      await cash.query<{ payer: string | null }>('SELECT jobs.schedule_payer($1,$2) AS payer', [
        a,
        owner.subject,
      ])
    ).rows[0]?.payer,
    null,
  )
})

async function monthlyBudget(t: Awaited<ReturnType<typeof shop>>, runId: string) {
  const { rows } = await t.cash.query<{
    subject: string
    reserved: number
    consumed: number
    settled: boolean
  }>(
    `SELECT b.subject, c.reserved, c.consumed, h.settled
     FROM billing.agent_hold h JOIN billing.budget b ON b.id=h.budget
     JOIN billing.counter c ON c.budget=h.budget AND c."window"=h."window"
     WHERE h.run_id=$1 AND b.kind='organization' AND b.unit='cents' AND b.period='monthly'`,
    [runId],
  )
  assert.equal(rows.length, 1)
  return rows[0]
}

await test('parallel Cloud sales keep stops, budgets and a racing settlement in their own organization', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack)
  const { app, owner, other, org, foreignOrg } = t
  const { c } = t.fixture
  await t.gift(500, other.subject, foreignOrg)
  const maker = { ...agent('content_maker', 1000, c), model: t.maker.model }
  const configured = await app.write(other, (tx) => agents.configureAgent(tx, foreignOrg, maker))
  assert.equal(configured.status, 'created')
  const buyer = { a: c, owner: other, maker }
  const first = await t.create()
  const second = await t.create(80, buyer)
  const [paid, stopped] = await Promise.all([t.claim(first), t.claim(second, buyer)])
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 50 })
  assert.deepEqual(await t.wallet(foreignOrg), { balance: 500, reserved: 80 })
  await assert.rejects(stopTask(app, owner, c, second), { code: 'not_found' })
  await Promise.all([paid.record(1, 0), stopped.record(1, 0)])
  assert.equal((await stopTask(app, other, c, second)).status, 'stopping')
  assert.equal(await stopped.meter.reserve(stopped.call(2, 1)), 'stopped')
  await assert.rejects(stopped.save(), { code: 'forbidden' })
  assert.equal(await stopped.finish(1), 'waived')
  assert.deepEqual(await t.wallet(foreignOrg), { balance: 500, reserved: 0 })
  assert.deepEqual(await monthlyBudget(t, stopped.runId), {
    subject: foreignOrg,
    reserved: 0,
    consumed: 0,
    settled: true,
  })
  assert.deepEqual(await monthlyBudget(t, paid.runId), {
    subject: org,
    reserved: 50,
    consumed: 0,
    settled: false,
  })
  assert.ok(await paid.save())
  const results = await Promise.all([paid.finish(1, 'completed'), paid.finish(1, 'completed')])
  assert.deepEqual(results.sort(), ['same', 'settled'])
  assert.deepEqual(await t.spent(paid.runId), [{ kind: 'paid', cents: 1 }])
  assert.deepEqual(await t.wallet(), { balance: 999, reserved: 0 })
  assert.deepEqual(await t.wallet(foreignOrg), { balance: 500, reserved: 0 })
  assert.deepEqual(await monthlyBudget(t, paid.runId), {
    subject: org,
    reserved: 0,
    consumed: 1,
    settled: true,
  })
})

await test('a completed sale consumes the approval even with another request key', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack)
  const run = await t.claim()
  await run.record(1, 0)
  assert.ok(await run.save())
  assert.equal(await run.finish(1), 'settled')
  const start = (key: string) => startTask(t.app, t.owner, t.a, run.task, { ...run.input, key })
  const repeated = await start(run.input.key)
  assert.ok('status' in repeated && repeated.status === 'same')
  await assert.rejects(start(randomUUID()), { code: 'conflict' })
  assert.equal((await t.cash.query('SELECT FROM billing.agent_sale')).rowCount, 1)
  assert.deepEqual(await t.wallet(), { balance: 999, reserved: 0 })
})

await test('the daily gift share counts per person, including outstanding reservations', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack, false)
  await t.gift(500)
  await t.gift(500, t.editor.subject)
  const first = await t.request(await t.create(150))
  assert.equal(await first.admit(), 'admitted')
  assert.equal((await t.preview(await t.create(500))).maximumCents, 250)
  const second = await t.request(await t.create(250))
  assert.equal(await second.admit(), 'admitted')
  await assert.rejects(t.preview(await t.create()), { code: 'conflict' })
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 400 })
})

await test('a top-up lifts the daily gift share', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack)
  await t.gift(500)
  const first = await t.request(await t.create(500))
  assert.equal(await first.admit(), 'admitted')
  assert.deepEqual(await t.spent(first.order.runId), [{ kind: 'gift', cents: 500 }])
})

await test('stale prices and changes to operator rules invalidate an open wake', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack)
  const stale = await t.request(await t.create())
  await t.cash.query('UPDATE app.agent_model_catalog SET fetched_at=fetched_at-$1', [3 * day])
  assert.equal(await stale.admit(), 'disabled')
  await t.cash.query('UPDATE app.agent_model_catalog SET fetched_at=fetched_at+$1', [3 * day])
  const changed = await t.request(await t.create())
  await t.cash.query(
    `INSERT INTO app.agent_model_rules(blocked,maximum_run_cents,allow_storage,revision,changed_by,changed_at)
     VALUES('{}',1,true,1,'user:operator',$1)
     ON CONFLICT(id) DO UPDATE SET maximum_run_cents=1,revision=app.agent_model_rules.revision+1`,
    [Date.now()],
  )
  assert.equal(await changed.admit(), 'disabled')
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 0 })
})

await test('a sale cannot save work on another task or after the payer loses access', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack)
  const run = await t.claim()
  await run.record(1, 0)
  const other = await t.create()
  await assert.rejects(
    t.worker.process((tx) =>
      agents.writeStep(tx, run.lease, other, { kind: 'worked', summary: 'Wrong task' }, Date.now()),
    ),
    { code: 'forbidden' },
  )
  await t.cash.query('UPDATE app.membership SET active=false WHERE organization_id=$1 AND user_id=$2', [
    t.org,
    t.owner.subject,
  ])
  await assert.rejects(run.save(), { code: 'forbidden' })
  assert.equal(await run.meter.reserve(run.call(2, 1)), 'stopped')
  assert.equal(await run.finish(1), 'waived')
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 0 })
})

await test('a handback can save its step but never continue under the previous approval', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack)
  const run = await t.claim()
  await run.record(1, 0)
  const brief = run.agenda.tasks[0]!.brief!
  const body = { ...brief.body, assignee: null, assignment: null }
  const { task, lease } = run
  assert.equal(
    await t.worker.process((tx) =>
      agents.writeBrief(tx, lease, task, 'handed_back', body, brief.version, Date.now()),
    ),
    brief.version + 1,
  )
  assert.ok(
    await t.worker.process((tx) =>
      agents.writeStep(tx, lease, task, { kind: 'handedBack', summary: 'Needs review' }, Date.now()),
    ),
  )
  assert.equal(await run.meter.reserve(run.call(2, 1)), 'stopped')
  assert.equal(await run.finish(1), 'settled')
  assert.deepEqual(await t.wallet(), { balance: 999, reserved: 0 })
})

await test('the regular worker cannot take a sale or dispatch after the last heartbeat', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack)
  const waiting = await t.request(await t.create())
  const wakes = await t.regular.process((tx) => agents.openWakes(tx, 50))
  assert.ok(!wakes.some((wake) => wake.wakeId === waiting.order.wakeId))
  await t.regular.process((tx) =>
    agents.refuseStart(tx, waiting.order.wakeId!, 'refused', Date.now(), 'payer'),
  )
  const pending = await t.worker.process((tx) => agents.openWakes(tx, 50))
  assert.ok(pending.some((wake) => wake.wakeId === waiting.order.wakeId))
  const run = await t.claim()
  const next = run.call(1, 0)
  assert.equal(await run.meter.reserve(next), 'ok')
  await t.cash.query('UPDATE app.agent_service SET stopped_at=seen_at')
  assert.equal(await t.worker.process((tx) => agents.renewRun(tx, run.lease, Date.now())), false)
  assert.ok(await run.meter.settle(next.ref, 0))
  assert.equal(await run.meter.reserve(run.call(2, 0)), 'stopped')
  assert.equal(await run.finish(0), 'waived')
})

await test('only the app can call the two public sale functions', async () => {
  await using stack = new AsyncDisposableStack()
  const { cash } = await shop(stack)
  const result = await cash.query(`
    SELECT rolname,proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    CROSS JOIN pg_roles r WHERE n.nspname IN ('jobs','billing','data')
      AND proname IN ('sale_service','sale_ready','sale_account',
        'sale_terms','agent_sale_offer','sale_agent_start','agent_sale_allowed','live_sale',
        'sale_step_lease','lock_agent_sale','agent_sale_cost','sale_overdue','recover_sales')
      AND rolname IN ('cf_app','cf_worker','cf_agent','cf_auth')
      AND has_function_privilege(r.oid,p.oid,'EXECUTE') ORDER BY proname`)
  assert.deepEqual(result.rows, [
    { rolname: 'cf_app', proname: 'agent_sale_offer' },
    { rolname: 'cf_app', proname: 'sale_agent_start' },
  ])
})

await test('an expired sale before dispatch releases the wallet even with a pending job', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack)
  const idle = await t.request(await t.create())
  assert.equal(await idle.admit(), 'admitted')
  const { runId } = idle.order
  await t.cash.query('UPDATE app.agent_service SET stopped_at=seen_at')
  await t.cash.query('UPDATE jobs.agent_run SET created_at=created_at-601000 WHERE id=$1', [runId])
  await t.regular.process(agents.expireStarts)
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 0 })
  await t.beat()
  assert.equal(await t.worker.process((tx) => agents.claimRun(tx, runId, Date.now())), null)
  const saved = await t.claim()
  await saved.record(1, 0)
  assert.ok(await saved.save())
  await t.cash.query('UPDATE app.agent_service SET stopped_at=seen_at')
  await t.regular.process(agents.expireStarts)
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 50 })
  await t.cash.query('UPDATE jobs.agent_run SET lease_until=$2 WHERE id=$1', [
    saved.runId,
    Date.now() - 1,
  ])
  await t.regular.process(agents.expireStarts)
  await t.regular.process(agents.expireStarts)
  assert.deepEqual(await t.wallet(), { balance: 999, reserved: 0 })
})

await test('thirty calls use the rounded running total and one final wallet charge', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack)
  const run = await t.claim()
  for (let i = 0; i < 30; i++) await run.record(i + 1, Math.ceil((15 * i) / 100))
  assert.equal(await run.meter.reserve(run.call(31, 5)), 'conflict')
  assert.ok(await run.save())
  assert.equal(await run.finish(50), 'settled')
  assert.deepEqual(await t.wallet(), { balance: 995, reserved: 0 })
})

await test('one gift reservation, one rounding across calls, no charge without saved work', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack, false)
  await t.gift(500)
  assert.equal((await t.preview(await t.create(500))).maximumCents, 200)
  const first = await t.claim()
  assert.deepEqual(await t.wallet(), { balance: 500, reserved: 50 })
  await first.record(1, 0)
  assert.equal(await first.meter.reserve(first.call(2, 0)), 'conflict')
  await first.record(2, 1)
  await first.record(3, 1)
  assert.ok(await first.save())
  assert.equal(await first.finish(1), 'settled')
  assert.equal(await first.finish(1), 'same')
  assert.deepEqual(await t.spent(first.runId), [{ kind: 'gift', cents: 1 }])
  const empty = await t.claim()
  await empty.record(1, 0)
  assert.equal(await empty.finish(1), 'waived')
  assert.deepEqual(await t.wallet(), { balance: 499, reserved: 0 })
  assert.equal((await t.preview(await t.create(500))).maximumCents, 199)
})

await test('a receipt from an earlier generation cannot authorize a proposal', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack)
  const run = await t.claim()
  await run.record(1, 0)
  await t.cash.query('UPDATE jobs.agent_run SET generation=generation+1 WHERE id=$1', [run.runId])
  const lease = { runId: run.runId, generation: run.lease.generation + 1 }
  const result = await t.worker.process((tx) =>
    agents.propose(
      tx,
      lease,
      run.task,
      ProposalId.parse(randomUUID()),
      'Title',
      { steps: ['Edit title'], pages: [] },
      Date.now(),
    ),
  )
  assert.equal(result, 'conflict')
})

await test('a Cloud file proposal needs a model receipt and adds no charge', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack, false)
  await t.gift(500)
  const { app, worker, a, org, cash } = t
  await cash.query(
    'INSERT INTO app.repository_installation(installation_id,organization_id) VALUES(23,$1)',
    [org],
  )
  await cash.query(
    `INSERT INTO app.repository_connection(workspace_id,organization_id,installation_id,repository_id,
     owner,repo,base_branch,root,access,enabled,revision)
     VALUES($1,$2,23,42,'shop','site','main','','pull_request',true,1)`,
    [a, org],
  )
  const base = 'a'.repeat(40)
  const path = 'index.html'
  offerProjects(app, {
    listFiles: () => Promise.resolve({ base, paths: [path], truncated: false }),
    readFiles: () => Promise.resolve([{ path, content: 'Old', type: 'blob', mode: '100644' }] as const),
  })
  const run = await t.claim()
  const token = digest(randomUUID())
  assert.ok(await worker.process((tx) => agents.bindAgentProof(tx, run.lease, digest(token))))
  const send = agentCatalog(app, 'https://lab.example')
  const submit = () =>
    send({
      proof: { ...run.lease, token },
      project: { organizationId: org, workspaceId: a, packageId: run.task },
      callId: randomUUID(),
      capability: 'propose_change',
      input: {
        base,
        files: [{ path, content: 'New' }],
        summary: 'Title',
        steps: ['Edit title'],
        pages: [],
      },
    })
  assert.equal((await submit()).ok, false)
  await run.record(1, 0)
  assert.deepEqual(await submit(), { ok: true, data: { state: 'ready', tested: false } })
  assert.equal(await run.finish(1), 'settled')
  assert.deepEqual(await t.spent(run.runId), [{ kind: 'gift', cents: 1 }])
})

await test('closing sales, replacing the account and reversing a payment stop live work', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack)
  const { worker, cash, payment } = t
  const run = await t.claim()
  await run.record(1, 0)
  await t.channel(false)
  assert.equal(await run.meter.reserve(run.call(2, 1)), 'stopped')
  await t.channel(true)
  const next = run.call(2, 1)
  assert.equal(await run.meter.reserve(next), 'ok')
  await cash.query(
    "UPDATE app.provider_setting SET version=version+1,grant_id=$1 WHERE kind='openrouter'",
    [randomUUID()],
  )
  await t.agree()
  assert.equal(await worker.process((tx) => agents.renewRun(tx, run.lease, Date.now())), false)
  assert.ok(await run.meter.settle(next.ref, 0))
  assert.equal(await run.finish(1), 'waived')
  const reversed = await t.claim()
  await t.bank.record({
    ...payment,
    id: randomUUID(),
    reference: randomUUID(),
    bookedAtMs: Date.now(),
    feeCents: 0,
    kind: 'chargeback',
    basis: 'dispute',
    cumulativeGrossCents: 1190,
  })
  assert.equal(await reversed.meter.reserve(reversed.call(1, 0)), 'stopped')
  assert.equal(await reversed.finish(0), 'waived')
  assert.deepEqual(await t.wallet(), { balance: 0, reserved: 0 })
})

await test('a late supplier receipt completes a held sale with one rounded total', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack)
  const run = await t.claim()
  await run.record(1, 0)
  assert.ok(await run.save())
  const pending = run.call(2, 1)
  assert.equal(await run.meter.reserve(pending), 'ok')
  assert.ok(await t.worker.process((tx) => agents.holdRun(tx, run.lease)))
  const randomId = randomUUID()
  const accountId = run.agenda.run.sale!.grantId
  const reconcile = (changes: Record<string, string | undefined> = {}) =>
    maintain(
      t.urls.migrate,
      t.epoch,
      Maintenance.parse({
        action: 'reconcile-agent',
        organization: t.org,
        workspace: t.a,
        email: 'owner@demo.example',
        confirmed: true,
        receipt: {
          runId: run.runId,
          ref: pending.ref,
          accountId,
          model,
          externalId: randomId,
          outcome: 'charged',
          amountUsd: '0.001',
          evidenceSha256: '8'.repeat(64),
          ...changes,
        },
      }),
      { operatorCents, runCents },
    )
  await assert.rejects(reconcile({ accountId: undefined, model: undefined }))
  await assert.rejects(reconcile({ accountId: randomUUID() }))
  await assert.rejects(reconcile({ model: 'other/model' }))
  await assert.rejects(reconcile({ amountUsd: '0.021' }))
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 50 })
  assert.deepEqual(await reconcile(), { status: 'reconciled', chargedCents: 1, operatorCents: 1 })
  await assert.rejects(reconcile({ accountId: randomUUID() }))
  assert.deepEqual(await reconcile(), { status: 'same', chargedCents: 1, operatorCents: 1 })
  assert.deepEqual(await t.wallet(), { balance: 999, reserved: 0 })
})

await test('the last unanswered call holds the budget for a full day even after saved work', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack)
  const run = await t.claim()
  await run.record(1, 0)
  assert.ok(await run.save())
  const pending = run.call(2, 1)
  assert.equal(await run.meter.reserve(pending), 'ok')
  assert.ok(await t.worker.process((tx) => agents.holdRun(tx, run.lease)))
  const recover = () => t.worker.process((tx) => agents.recoverRuns(tx, Date.now()))
  const minute = 60_000
  await t.cash.query('UPDATE jobs.agent_run SET created_at=created_at-$2 WHERE id=$1', [
    run.runId,
    day + minute,
  ])
  await t.cash.query(
    `UPDATE app.provider_usage u SET created_at=u.created_at-
       CASE WHEN u.id=$2 THEN $3::bigint ELSE $4::bigint END
     FROM billing.agent_dispatch d WHERE d.run_id=$1 AND d.ref=u.id`,
    [run.runId, pending.ref, day - minute, day + minute],
  )
  assert.equal(await recover(), 0)
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 50 })
  assert.deepEqual(await monthlyBudget(t, run.runId), {
    subject: t.org,
    reserved: 50,
    consumed: 0,
    settled: false,
  })
  await t.cash.query('UPDATE app.provider_usage SET created_at=created_at-$2 WHERE id=$1', [
    pending.ref,
    2 * minute,
  ])
  assert.equal(await recover(), 1)
  assert.equal(await recover(), 0)
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 0 })
  assert.deepEqual(await monthlyBudget(t, run.runId), {
    subject: t.org,
    reserved: 0,
    consumed: 0,
    settled: true,
  })
  const { rows } = await t.cash.query(
    `SELECT r.state,r.failure,r.charged_cents,u.cost_cents
     FROM jobs.agent_run r JOIN billing.agent_dispatch d ON d.run_id=r.id
     JOIN app.provider_usage u ON u.id=d.ref WHERE r.id=$1 AND d.ref=$2`,
    [run.runId, pending.ref],
  )
  assert.deepEqual(rows, [
    { state: 'failed', failure: 'model_unavailable', charged_cents: 0, cost_cents: null },
  ])
})

await test('the daily cutoff also fences reconciliation and works without the agent service', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack)
  for (const held of [true, false]) {
    const run = await t.claim()
    const pending = run.call(1, 0)
    assert.equal(await run.meter.reserve(pending), 'ok')
    if (held) assert.ok(await t.worker.process((tx) => agents.holdRun(tx, run.lease)))
    await t.cash.query('UPDATE app.agent_service SET stopped_at=seen_at')
    await t.cash.query('UPDATE jobs.agent_run SET created_at=created_at-$2 WHERE id=$1', [
      run.runId,
      day + 1000,
    ])
    await t.cash.query('UPDATE app.provider_usage SET created_at=created_at-$2 WHERE id=$1', [
      pending.ref,
      day + 1000,
    ])
    if (!held) assert.equal(await run.meter.settle(pending.ref, 0), false)
    if (held)
      await assert.rejects(
        maintain(
          t.urls.migrate,
          t.epoch,
          Maintenance.parse({
            action: 'reconcile-agent',
            organization: t.org,
            workspace: t.a,
            email: 'owner@demo.example',
            confirmed: true,
            receipt: {
              runId: run.runId,
              ref: pending.ref,
              accountId: run.agenda.run.sale!.grantId,
              model,
              externalId: randomUUID(),
              outcome: 'not_charged',
              amountUsd: '0',
              evidenceSha256: '7'.repeat(64),
            },
          }),
          { operatorCents, runCents },
        ),
      )
    await t.regular.process(agents.expireStarts)
    assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 0 })
    assert.equal(
      await run.meter.record(run.lease, pending.ref, {
        provider: 'openrouter',
        hash: digest(pending.ref),
        usd: '0.001',
      }),
      false,
    )
    const { rows } = await t.cash.query<{ cost: number | null }>(
      'SELECT cost_cents AS cost FROM app.provider_usage WHERE id=$1',
      [pending.ref],
    )
    assert.deepEqual(rows, [{ cost: null }])
    await t.beat()
  }
})

await test('a crash settles stored work and an unresolved dispatch releases only the wallet after 24 hours', async () => {
  await using stack = new AsyncDisposableStack()
  const { claim, cash, worker, wallet } = await shop(stack)
  const recover = () => worker.process((tx) => agents.recoverRuns(tx, Date.now()))
  const done = await claim()
  await done.record(1, 0)
  await done.record(2, 1)
  assert.ok(await done.save())
  await cash.query("UPDATE pgboss.job SET state='completed',completed_on=now() WHERE id=$1", [
    done.runId,
  ])
  await cash.query('UPDATE jobs.agent_run SET lease_until=$2 WHERE id=$1', [done.runId, Date.now() - 1])
  assert.equal(await recover(), 1)
  assert.deepEqual(await wallet(), { balance: 999, reserved: 0 })
  const lost = await claim()
  const send = lost.call(1, 0)
  assert.equal(await lost.meter.reserve(send), 'ok')
  assert.ok(await worker.process((tx) => agents.holdRun(tx, lost.lease)))
  assert.equal(await worker.process((tx) => agents.recoverRuns(tx, Date.now() + 2 * day)), 0)
  assert.deepEqual(await wallet(), { balance: 999, reserved: 50 })
  await cash.query('UPDATE jobs.agent_run SET created_at=created_at-$2 WHERE id=$1', [
    lost.runId,
    day + 1000,
  ])
  await cash.query('UPDATE app.provider_usage SET created_at=created_at-$2 WHERE id=$1', [
    send.ref,
    day + 1000,
  ])
  assert.equal(await recover(), 1)
  assert.equal(await recover(), 0)
  assert.deepEqual(await wallet(), { balance: 999, reserved: 0 })
  assert.equal(
    (
      await cash.query<{ cost_cents: number | null }>(
        'SELECT cost_cents FROM app.provider_usage WHERE id=$1',
        [send.ref],
      )
    ).rows[0]?.cost_cents,
    null,
  )
})

async function blocked(cash: Awaited<ReturnType<typeof shop>>['cash'], count: number) {
  const end = Date.now() + 5000
  do {
    const { rows } = await cash.query<{ n: number }>(`WITH RECURSIVE waiting(pid) AS (
      SELECT pg_backend_pid() UNION SELECT l.pid FROM pg_locks l
      JOIN waiting w ON w.pid=ANY(pg_blocking_pids(l.pid)) WHERE NOT l.granted)
      SELECT count(*)::int-1 AS n FROM waiting`)
    if (rows[0]!.n >= count) return
    await delay(5)
  } while (Date.now() < end)
  assert.fail('Expected a blocked transaction')
}

await test('saving work and pausing wait for their parent before locking the run', async () => {
  await using stack = new AsyncDisposableStack()
  const { app, owner, maker, org, claim, cash, a } = await shop(stack)
  const run = await claim()
  await run.record(1, 0)
  for (const pause of [false, true]) {
    await cash.query('BEGIN')
    let attempt: Promise<unknown> | undefined
    try {
      if (pause) {
        await cash.query('SELECT FROM app.agent WHERE id=$1 FOR UPDATE', [maker.agentId])
        attempt = app.write(owner, (tx) =>
          agents.configureAgent(tx, org, { ...maker, state: 'paused', revision: 1 }, true),
        )
      } else {
        await cash.query('SELECT FROM app.workspace WHERE id=$1 FOR UPDATE', [a])
        attempt = run.save()
      }
      void attempt.catch(() => undefined)
      await blocked(cash, 1)
      await cash.query('SELECT FROM jobs.agent_run WHERE id=$1 FOR UPDATE NOWAIT', [run.runId])
    } finally {
      await cash.query('ROLLBACK')
      await attempt
    }
  }
  assert.equal(await run.finish(1), 'cancelled')
})

await test('a budget cut waiting on the wallet wins against concurrent admission', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await shop(stack)
  const { cash, owner, org } = t
  const run = await t.request(await t.create())
  const setLimit = await role(stack, t.urls.app, t.epoch)
  const me = await access(cash, org, owner.subject)
  await cash.query('BEGIN')
  const attempts: Promise<unknown>[] = []
  const track = (action: Promise<unknown>) => {
    attempts.push(action)
    void action.catch(() => undefined)
  }
  try {
    await cash.query('SELECT FROM billing.wallet WHERE organization_id=$1 FOR UPDATE', [org])
    track(setLimit(owner, 'billing.daily_limit($1,$2,$3,$4)', [...me, 1]))
    await blocked(cash, 1)
    track(run.admit())
    await blocked(cash, 2)
  } finally {
    await cash.query('ROLLBACK')
    await Promise.allSettled(attempts)
  }
  assert.deepEqual(await Promise.all(attempts), [{ organizationId: org }, 'limit'])
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 0 })
  assert.equal(
    (await cash.query('SELECT FROM billing.agent_hold WHERE run_id=$1', [run.order.runId])).rowCount,
    0,
  )
})
