import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { PackageId } from '@crawlfoundry/contracts/access'
import { digest, policy } from '@crawlfoundry/core'
import {
  defaultAgentModel,
  platformPrice,
  operatorCents,
  runAgent,
  runCents,
  schedulePass,
  type ModelGateway,
} from '@crawlfoundry/core/agent-loop'
import { startTask } from '@crawlfoundry/core/tasks'
import { agentQueue, agents, openDatabase } from '@crawlfoundry/database'
import { maintain, Maintenance } from '@crawlfoundry/database/operator'
import { seed } from '@crawlfoundry/database/testing'
import { agentMeter, pricing, runStore, schedulerStore } from '../../apps/worker/src/agent/store.ts'
import { recoveryCheckSql } from '../../deploy/backup-readiness.ts'
import { sharedPostgres } from '../../tools/shared-postgres.ts'
import { admission, agent } from './action-agent-fixture.ts'
import { checkAgentInvoice } from './agent-invoice-fixture.ts'

await test('self-host operator approves one exact model and cap, survives restart, and never opens a wallet', async () => {
  await using pg = await sharedPostgres()
  const { urls, epoch } = await pg.live()
  const { a, b, org, owner, editor } = await seed(urls.migrate, epoch)
  await using stack = new AsyncDisposableStack()
  const admin = new Client({ connectionString: urls.migrate })
  await admin.connect()
  stack.defer(() => admin.end())
  assert.deepEqual((await admin.query('SELECT billing.test_profile() AS simulation')).rows, [
    { simulation: false },
  ])
  const open = (role: 'app' | 'worker') =>
    openDatabase({
      url: urls[role],
      epoch,
      policy,
      role,
      onError(err) {
        throw err
      },
    })
  const app = await open('app')
  const db = await open('worker')
  stack.defer(() => app.close())
  stack.defer(() => db.close())
  const lead = {
    ...agent('strategist', 500, a),
    model: {
      policy: 'fixed',
      fixedModel: { provider: 'crawlfoundry', model: defaultAgentModel },
    } as const,
  }
  assert.equal((await app.write(owner, (tx) => agents.configureAgent(tx, org, lead))).status, 'created')
  await admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const model = defaultAgentModel
  const account = { grantId: randomUUID(), version: 2 }
  const create = async () => {
    const id = PackageId.parse(randomUUID())
    await admin.query(
      'INSERT INTO data.work_package(id,workspace_id,creator,fingerprint,created_at) VALUES($1,$2,$3,$4,$5)',
      [id, a, owner.subject, randomUUID(), Date.now()],
    )
    return id
  }
  const task = await create()
  const prices = pricing(db, () => 'selfhost')
  const quote = async (id = task) => {
    const value = await startTask(app, owner, a, id, { quote: true })
    if (!('direct' in value) || !value.direct) assert.fail('Missing direct terms')
    assert.equal(value.plannedAt, null)
    const { proof, expiresAt } = value.direct
    assert.equal(value.direct.model, model)
    assert.equal(value.direct.eurPerUsd, '1')
    assert.doesNotMatch(JSON.stringify(value), new RegExp(account.grantId))
    return { maximumCents: value.maximumCents, key: randomUUID(), direct: { proof, expiresAt } }
  }
  assert.equal(await prices.price(a), null)
  await assert.rejects(quote(), { code: 'conflict' })
  await admin.query(
    `INSERT INTO app.provider_setting(kind,settings,sealed,version,grant_id,updated_at)
    VALUES('openrouter',$1,'simulation-only',$2,$3,1)`,
    [
      JSON.stringify({ models: [model], eurPerUsd: '1', monthlyLimitCents: 10000 }),
      account.version,
      account.grantId,
    ],
  )
  assert.equal(await prices.price(a), null)
  await admin.query(
    "UPDATE app.provider_setting SET tested_at=2,test_outcome='ok' WHERE kind='openrouter'",
  )
  assert.deepEqual(await prices.price(a), {
    billed: true,
    direct: true,
    channel: 'selfhost',
    priceVersion: 2,
  })
  assert.equal(await pricing(db, () => undefined).price(a), null)
  assert.equal((await app.read(owner, (tx) => agents.overview(tx, org))).automaticStarts, false)
  assert.equal(await pricing(db, () => 'cloud').price(a), null)
  assert.equal(await pricing({ ...db, serviceMode: 'connect-local' }, () => 'selfhost').price(a), null)
  assert.equal(await pricing({ ...db, serviceMode: 'cloud' }, () => 'selfhost').price(a), null)
  for (const name of ['cf_app', 'cf_worker']) {
    const rights = await admin.query(
      `SELECT has_table_privilege($1,'billing.agent_direct','SELECT,INSERT,UPDATE,DELETE') AS grants,
      has_function_privilege($1,'jobs.agent_profile(uuid)','execute') AS private,
      has_function_privilege($1,'data.task_start(uuid,uuid,integer,uuid)','execute') AS unbound`,
      [name],
    )
    assert.deepEqual(rights.rows, [{ grants: false, private: false, unbound: false }])
  }
  const offered = await quote()
  assert.equal(offered.maximumCents, 500)
  const confirm = (input: Parameters<typeof startTask>[4], id = task) =>
    startTask(app, owner, a, id, input)
  for (const changes of [
    { direct: undefined },
    { maximumCents: 1 },
    { maximumCents: 0 },
    { direct: { ...offered.direct, expiresAt: 1 } },
    { direct: { ...offered.direct, proof: 'a'.repeat(64) } },
  ])
    await assert.rejects(confirm({ ...offered, ...changes }), { code: 'conflict' })
  await assert.rejects(startTask(app, editor, a, task, offered))
  await assert.rejects(startTask(app, owner, b, task, offered))
  const other = await create()
  await assert.rejects(confirm(offered, other), { code: 'conflict' })
  await admin.query(
    "UPDATE app.provider_setting SET settings=jsonb_set(settings,'{eurPerUsd}','\"0.8\"') WHERE kind='openrouter'",
  )
  await assert.rejects(confirm(offered), { code: 'conflict' })
  await admin.query(
    "UPDATE app.provider_setting SET settings=jsonb_set(settings,'{eurPerUsd}','\"1\"') WHERE kind='openrouter'",
  )
  assert.equal(
    await db.process((tx) => agents.admitRun(tx, admission(lead, a, 0, { priceVersion: null }))),
    'disabled',
  )
  assert.equal(
    await db.process((tx) => agents.admitRun(tx, admission(lead, a, 500, { priceVersion: 2 }))),
    'disabled',
  )
  const budget = randomUUID()
  await admin.query("INSERT INTO billing.budget VALUES ($1,'organization',$2,'cents','lifetime',500)", [
    budget,
    org,
  ])
  let calls = 0
  let uncertain = false
  let beforeReply = () => Promise.resolve()
  const models: ModelGateway = {
    available: () => [{ provider: 'crawlfoundry', model, label: 'Synthetic', available: true }],
    open: () => ({
      account,
      eurPerUsd: '1',
      price: platformPrice(model)!,
      client: {
        async chat(_request, authorize) {
          assert.ok(await authorize())
          calls++
          if (uncertain) return { ok: false, confirmedUnbilled: false }
          await beforeReply()
          return {
            ok: true,
            text: 'Done',
            toolCalls: [],
            usage: { inputTokens: 10, outputTokens: 20, costUsd: '0.01' },
            receipt: { provider: 'openrouter', hash: digest('direct-' + calls), usd: '0.01' },
          }
        },
      },
    }),
  }
  const schedule = () =>
    schedulePass({
      store: schedulerStore(db, prices.price),
      models,
      knowledgeVersion: '1',
      clock: Date.now,
    })
  assert.ok((await schedule()).every((x) => x.outcome === 'disabled'))
  const admitted = async (id: PackageId, input: Awaited<ReturnType<typeof quote>>) => {
    const result = await confirm(input, id)
    assert.ok('status' in result && result.status === 'requested')
    assert.deepEqual(await confirm(input, id), { ...result, status: 'same' })
    const job = (await schedule()).find((r) => r.outcome === 'admitted')
    assert.ok(job)
    return job.runId
  }
  const funds = async (reserved: number, spent: number) => {
    const check = await admin.query(
      `SELECT l.balance,l.reserved,(SELECT count(*)::int FROM billing.ledger_event WHERE source='agent') AS wallet,
      c.reserved AS held,c.consumed AS used FROM billing.wallet l JOIN billing.counter c ON c.budget=$2 WHERE l.organization_id=$1`,
      [org, budget],
    )
    assert.deepEqual(check.rows, [{ balance: 0, reserved: 0, wallet: 0, held: reserved, used: spent }])
    assert.deepEqual((await admin.query(recoveryCheckSql)).rows, [
      { recovery: reserved ? 'agent' : 'ok' },
    ])
  }
  const first = await admitted(task, offered)
  await funds(500, 0)
  const reopened = await open('worker')
  stack.defer(() => reopened.close())
  const run = (runId: typeof first) =>
    runAgent(runId, {
      store: runStore(reopened),
      models,
      channel: pricing(reopened, () => 'selfhost').channel,
      meter: agentMeter(reopened),
      clock: Date.now,
    })
  const done = await run(first)
  assert.ok(done.status === 'settled' && done.state === 'completed', JSON.stringify(done))
  assert.equal(done.chargedCents, 1)
  assert.deepEqual(await run(first), { status: 'skipped' })
  assert.equal(calls, 1)
  await funds(0, 1)
  const changed = await admitted(other, await quote(other))
  await admin.query("UPDATE app.provider_setting SET grant_id=$1 WHERE kind='openrouter'", [
    randomUUID(),
  ])
  assert.deepEqual(await run(changed), { status: 'skipped' })
  assert.equal(calls, 1)
  await funds(0, 1)
  await admin.query("UPDATE app.provider_setting SET grant_id=$1 WHERE kind='openrouter'", [
    account.grantId,
  ])
  // An old worker may still have the previous key in memory after a rotation.
  const staleTask = await create()
  const stale = await admitted(staleTask, await quote(staleTask))
  account.version++
  const refused = await run(stale)
  assert.ok(refused.status === 'settled' && refused.state === 'failed' && refused.chargedCents === 0)
  account.version--
  assert.equal(calls, 1)
  await funds(0, 1)
  const last = await create()
  const remaining = await quote(last)
  assert.equal(remaining.maximumCents, 499)
  const pending = await admitted(last, remaining)
  uncertain = true
  assert.deepEqual(await run(pending), { status: 'acceptance_unknown' })
  assert.deepEqual(await run(pending), { status: 'skipped' })
  assert.equal(await db.process((tx) => agents.recoverRuns(tx, Date.now() + 1000000)), 0)
  await funds(499, 1)
  assert.equal(calls, 2)
  const dispatch =
    await admin.query(`SELECT d.model,d.channel,d.account_id,u.cost_cents FROM billing.agent_dispatch d
    JOIN app.provider_usage u ON u.id=d.ref ORDER BY u.created_at`)
  assert.deepEqual(
    dispatch.rows,
    [1, null].map((cost_cents) => ({
      model,
      channel: 'selfhost',
      account_id: account.grantId,
      cost_cents,
    })),
  )
  const invoice = async (runId: typeof pending, externalId: string) => {
    const held = await admin.query<{ ref: string }>(
      'SELECT ref FROM billing.agent_dispatch WHERE run_id=$1',
      [runId],
    )
    const command = Maintenance.parse({
      action: 'reconcile-agent',
      organization: org,
      workspace: a,
      email: 'owner@demo.example',
      confirmed: true,
      receipt: {
        runId,
        ref: held.rows[0]?.ref,
        externalId,
        outcome: 'charged',
        amountUsd: '0.01',
        evidenceSha256: digest('statement-' + externalId),
      },
    })
    return maintain(urls.migrate, epoch, command, { operatorCents, runCents })
  }
  const reconcile = () => invoice(pending, 'synthetic-agent-terminal')
  // Even after the model is disabled, use the original dispatch for settlement.
  await admin.query(
    "UPDATE app.provider_setting SET tested_at=NULL,test_outcome=NULL WHERE kind='openrouter'",
  )
  assert.equal(await prices.price(a), null)
  assert.deepEqual(await reconcile(), { status: 'reconciled', chargedCents: 1, operatorCents: 1 })
  assert.deepEqual(await reconcile(), { status: 'same', chargedCents: 1, operatorCents: 1 })
  await funds(0, 2)
  assert.equal(calls, 2)

  // The replacement worker recovers a lost job while the first worker still awaits the model.
  await admin.query(
    "UPDATE app.provider_setting SET tested_at=3,test_outcome='ok' WHERE kind='openrouter'",
  )
  const next = await create()
  const late = await admitted(next, await quote(next))
  uncertain = false
  beforeReply = async () => {
    await db.queue.cancel(agentQueue, late)
    await db.process((tx) => agents.recoverRuns(tx, Date.now() + 1_000_000))
  }
  assert.deepEqual(await run(late), { status: 'stale' })
  assert.deepEqual(await run(late), { status: 'skipped' })
  await funds(498, 2)
  await assert.rejects(invoice(late, 'direct-wrong'))
  assert.deepEqual(await invoice(late, 'direct-3'), {
    status: 'reconciled',
    chargedCents: 1,
    operatorCents: 1,
  })
  await funds(0, 3)
  assert.equal(calls, 3)
  await checkAgentInvoice(
    urls.migrate,
    epoch,
    org,
    a,
    ['direct-1', 'synthetic-agent-terminal', 'direct-3'],
    0,
  )
})
