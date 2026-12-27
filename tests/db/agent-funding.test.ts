import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mock, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client } from 'pg'
import { PackageId } from '@crawlfoundry/contracts/access'
import { digest, policy } from '@crawlfoundry/core'
import {
  operatorCents,
  runAgent,
  runCents,
  schedulePass,
  type ModelGateway,
} from '@crawlfoundry/core/agent-loop'
import { noticeOperator } from '@crawlfoundry/core/worker'
import { agentRuns, taskDetail, startTask } from '@crawlfoundry/core/tasks'
import { agentQueue, agents, openDatabase } from '@crawlfoundry/database'
import { maintain, Maintenance } from '@crawlfoundry/database/operator'
import { seed } from '@crawlfoundry/database/testing'
import { agentMeter, pricing, runStore, schedulerStore } from '../../apps/worker/src/agent/store.ts'
import { recoveryCheckSql } from '../../deploy/backup-readiness.ts'
import { sharedPostgres } from '../../tools/shared-postgres.ts'
import { admission, agent, installAgentCatalog } from './action-agent-fixture.ts'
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
  const model = 'anthropic/claude-sonnet-5.6'
  const lead = {
    ...agent('strategist', 500, a),
    model: {
      policy: 'fixed',
      fixedModel: { provider: 'crawlfoundry', model },
    } as const,
  }
  assert.equal((await app.write(owner, (tx) => agents.configureAgent(tx, org, lead))).status, 'created')
  await admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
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
  await assert.rejects(quote(), {
    code: 'conflict',
    details: { reason: 'key_missing', start: { agentId: lead.agentId, provider: 'openrouter' } },
  })
  const member = await app.read(editor, (tx) => agents.readiness(tx, org))
  const source = member.source.options.find((item) => item.kind === 'own_key')
  assert.equal(source?.blockedBy[0], 'payer')
  assert.equal(member.place.keyReady, null)
  assert.ok(!JSON.stringify(member).includes('key_missing'))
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
  await assert.rejects(quote(), { code: 'conflict' })
  await assert.rejects(quote(), {
    details: { reason: 'catalog_missing', start: { agentId: lead.agentId, provider: 'openrouter' } },
  })
  const catalog = await installAgentCatalog(app)
  const listed = catalog.models.find((m) => m.model === model)!
  const offered = await quote()
  assert.equal(offered.maximumCents, 500)
  const confirm = (input: Parameters<typeof startTask>[4], id = task) =>
    startTask(app, owner, a, id, input)
  await assert.rejects(confirm({ ...offered, direct: { ...offered.direct, expiresAt: 1 } }), {
    code: 'conflict',
    details: { reason: 'preview_expired', start: { at: 1 } },
  })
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
  let decline = false
  let uncertain = false
  let beforeReply = () => Promise.resolve()
  const models: ModelGateway = {
    available: () => [],
    eurPerUsd: () => '1',
    open: () => ({
      account,
      eurPerUsd: '1',
      price: listed.price,
      client: {
        async chat(_request, authorize) {
          assert.ok(await authorize())
          calls++
          if (decline) return { ok: false, confirmedUnbilled: true, reason: 'provider_balance' }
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
    assert.partialDeepStrictEqual(await confirm(input, id), {
      status: 'same',
      agentId: result.agentId,
      wakeId: result.wakeId,
    })
    assert.equal((await schedule()).filter((r) => r.outcome === 'admitted').length, 0)
    return job.runId
  }
  const funds = async (reserved: number, spent: number, recovery = 'ok') => {
    const check = await admin.query(
      `SELECT l.balance,l.reserved,(SELECT count(*)::int FROM billing.ledger_event WHERE source='agent') AS wallet,
      c.reserved AS held,c.consumed AS used FROM billing.wallet l JOIN billing.counter c ON c.budget=$2 WHERE l.organization_id=$1`,
      [org, budget],
    )
    assert.deepEqual(check.rows, [{ balance: 0, reserved: 0, wallet: 0, held: reserved, used: spent }])
    assert.deepEqual((await admin.query(recoveryCheckSql)).rows, [{ recovery }])
  }
  const first = await admitted(task, offered)
  await assert.rejects(startTask(app, editor, a, task, offered))
  await assert.rejects(confirm({ ...offered, maximumCents: 1 }), { code: 'conflict' })
  await funds(500, 0, 'agent')
  const totals = async () =>
    (await agentRuns(app, owner, a)).week.find((x) => x.agentId === lead.agentId)
  assert.partialDeepStrictEqual(await totals(), { chargedCents: 0, reservedCents: 500, cents: 500 })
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
  assert.partialDeepStrictEqual(await totals(), { chargedCents: 1, reservedCents: 0, cents: 1 })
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
  assert.equal(await noticeOperator(db, 'agents'), true)
  assert.equal(await noticeOperator(db, 'agents'), false)
  assert.deepEqual(
    (
      await admin.query(
        "SELECT target FROM app.organization_event WHERE action='operatorIssue' AND subject=$1",
        [pending],
      )
    ).rows,
    [{ target: 'acceptance_unknown' }],
  )
  await assert.rejects(quote(last), {
    details: { reason: 'acceptance_unknown', start: { runId: pending } },
  })
  assert.equal((await taskDetail(app, owner, a, last)).startReason, 'acceptance_unknown')
  // A keyword order's deadline does not settle a missing model invoice.
  await db.process((tx) => agents.recoverRuns(tx, Date.now() + 2 * 86_400_000))
  assert.equal((await taskDetail(app, owner, a, last)).startReason, 'acceptance_unknown')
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
  const fresh = await create()
  const request = await quote(fresh)
  const manual = await confirm(request, fresh)
  assert.ok('wakeId' in manual && manual.wakeId)
  assert.equal((await taskDetail(app, owner, a, fresh)).startReason, 'waiting')
  await admin.query('UPDATE billing.budget SET maximum=3 WHERE id=$1', [budget])
  assert.ok((await schedule()).some((row) => row.outcome === 'limit'))
  const closed = await taskDetail(app, owner, a, fresh)
  assert.equal(closed.wake, null)
  assert.equal(closed.startReason, 'organization_limit')
  assert.equal(closed.runs.length, 0)
  await funds(0, 3)
  await assert.rejects(confirm(request, fresh), { code: 'conflict' })
  await admin.query('UPDATE billing.budget SET maximum=500 WHERE id=$1', [budget])
  // Quote five minutes of validity with only five seconds left at confirmation.
  const now = Date.now
  const clock = mock.method(Date, 'now', () => now() - 295_000)
  const expiring = await quote(fresh).finally(() => clock.mock.restore())
  const retry = await confirm(expiring, fresh)
  assert.ok('wakeId' in retry && retry.wakeId && retry.wakeId !== manual.wakeId)
  await db.process(agents.expireStarts)
  assert.equal((await taskDetail(app, owner, a, fresh)).wake?.wakeId, retry.wakeId)
  await sleep(expiring.direct.expiresAt - Date.now() + 1)
  await db.process(agents.expireStarts)
  await db.process(agents.expireStarts)
  const expired = await taskDetail(app, owner, a, fresh)
  assert.equal(expired.wake, null)
  assert.equal(expired.startReason, 'preview_expired')
  assert.equal(expired.runs.length, 0)
  await funds(0, 3)
  await checkAgentInvoice(
    urls.migrate,
    epoch,
    org,
    a,
    ['direct-1', 'synthetic-agent-terminal', 'direct-3'],
    0,
  )
  decline = true
  const refusedId = await admitted(fresh, await quote(fresh))
  assert.partialDeepStrictEqual(await run(refusedId), {
    status: 'settled',
    state: 'failed',
    failure: 'provider_balance',
    chargedCents: 0,
  })
  assert.deepEqual(await run(refusedId), { status: 'skipped' })
  const denied = await taskDetail(app, owner, a, fresh)
  assert.equal(denied.runs[0]?.reason, 'provider_balance')
  assert.equal(denied.startReason, 'provider_balance')
  const hidden = await taskDetail(app, editor, a, fresh)
  assert.equal(hidden.startReason, 'payer')
  assert.equal(hidden.runs[0]?.reason, 'payer')
  assert.equal(hidden.runs[0]?.failure, 'payer')
  await funds(0, 3)
  assert.equal(calls, 4)

  await admin.query(
    `INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
     VALUES('smtp.test',587,'starttls','betrieb@studio.example',1,$1)`,
    [Date.now()],
  )
  const additional = async (failure: string, at = Date.now()) => {
    const id = randomUUID()
    const held = failure === 'acceptance_unknown'
    await admin.query(
      `INSERT INTO jobs.agent_run SELECT (jsonb_populate_record(r,$2::jsonb)).*
       FROM jobs.agent_run r WHERE r.id=$1`,
      [
        refusedId,
        {
          id,
          request: randomUUID(),
          wake_id: null,
          failure,
          created_at: at,
          started_at: at,
          finished_at: held ? null : at,
          settled_at: held ? null : at,
          charged_cents: held ? null : 0,
          state: held ? 'running' : 'failed',
          lease_until: held ? at : null,
        },
      ],
    )
    return id
  }
  await additional('provider_limit', 1)
  await additional('acceptance_unknown', 1)
  const held = [await additional('acceptance_unknown'), await additional('acceptance_unknown')]
  assert.equal(await noticeOperator(db, 'agents'), true)
  await additional('provider_balance')
  assert.equal(await noticeOperator(db, 'agents'), false)
  await additional('provider_access')
  assert.equal(await noticeOperator(db, 'agents'), true)
  assert.equal(await noticeOperator(db, 'agents'), false)
  const mails = await admin.query<{ idempotency: string; text_body: string }>(
    "SELECT idempotency,text_body FROM app.mail_outbox WHERE idempotency LIKE 'operator:agent:%'",
  )
  assert.equal(mails.rows.length, 4)
  const keys = mails.rows.map((row) => row.idempotency)
  for (const id of held) assert.ok(keys.includes('operator:agent:' + id))
  const balance = keys.filter((key) => /^operator:agent:provider_balance:\d{4}-\d{2}-\d{2}$/.test(key))
  assert.equal(balance.length, 1)
  const access = mails.rows.find((row) => row.idempotency.startsWith('operator:agent:provider_access:'))
  assert.match(access!.text_body, /Zugang und die Freigaben/)
  assert.match(access!.text_body, /access and permissions/)
  for (const locale of ['de', 'en']) {
    await admin.query(
      `INSERT INTO app.appearance(user_id,locale,theme) VALUES($1,$2,'light')
       ON CONFLICT (user_id) DO UPDATE SET locale=excluded.locale`,
      [owner.subject, locale],
    )
    const id = await additional('acceptance_unknown')
    assert.equal(await noticeOperator(db, 'agents'), true)
    assert.equal(await noticeOperator(db, 'agents'), false)
    const { rows } = await admin.query<{ subject: string; text_body: string }>(
      'SELECT subject,text_body FROM app.mail_outbox WHERE idempotency=$1',
      ['operator:agent:' + id],
    )
    assert.equal(rows.length, 1)
    assert.equal(rows[0]?.subject, 'Crawl Foundry · Agent · ' + id)
    assert.equal(rows[0]?.text_body.includes('Lauf ' + id), locale === 'de')
    assert.equal(rows[0]?.text_body.includes('Run ' + id), locale === 'en')
    assert.equal(rows[0]?.text_body.includes('Prüfe die Abrechnung'), locale === 'de')
    assert.equal(rows[0]?.text_body.includes('Check this run'), locale === 'en')
  }
})
