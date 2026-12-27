import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { policy } from '@crawlfoundry/core'
import { operatorCents, runAgent, runCents } from '@crawlfoundry/core/agent-loop'
import { agents, openDatabase } from '@crawlfoundry/database'
import { restore } from '@crawlfoundry/database/migrate'
import { maintain } from '@crawlfoundry/database/operator'
import { seed } from '@crawlfoundry/database/testing'
import { agentMeter, runStore } from '@crawlfoundry/worker/agent'
import { RoleEvidence, recoveryProofs } from '../../deploy/recovery-roles.ts'
import { previewRecovery } from '../../deploy/backup-readiness.ts'
import { schemaLevel } from '../../packages/database/src/history.ts'
import { secret } from '../../tools/postgres.ts'
import { sharedPostgres } from '../../tools/shared-postgres.ts'
import { testDatabase } from '../../tools/test-database.ts'
import { cloudBank } from '../cloud-funding.ts'
import { installation } from '../connect-installation.ts'
import { admission, agent } from './action-agent-fixture.ts'

const email = 'owner@demo.example'
type Command = Parameters<typeof maintain>[2]

async function fixture(pg: Awaited<ReturnType<typeof sharedPostgres>>) {
  const { urls, epoch, name } = await testDatabase(pg)
  const f = await seed(urls.migrate, epoch, { passwordHash: secret() })
  const url = urls.migrate
  const source = (cmd: Command) => maintain(url, epoch, cmd, { operatorCents, runCents })
  const edit = async (run: (db: Client) => Promise<void>) => {
    const db = new Client({ connectionString: url })
    await db.connect()
    try {
      await run(db)
    } finally {
      await db.end()
    }
  }
  await edit(async (db) => {
    await db.query('UPDATE app.installation SET operator_id=$1', [f.owner.subject])
  })
  async function backup() {
    const replica = await pg.create(name)
    const targetEpoch = await restore(replica.urls.migrate, policy)
    const target = (cmd: Command) =>
      maintain(replica.urls.migrate, targetEpoch, cmd, { operatorCents, runCents })
    const read = async () => {
      const snapshot = RoleEvidence.parse({
        mode: 'source',
        sourceEpoch: epoch,
        roles: await source({ action: 'recovery-roles', targetEpoch }),
      })
      assert.equal(snapshot.mode, 'source')
      return {
        proof: { email, ...recoveryProofs(snapshot, f.org) },
        fingerprint: snapshot.roles.fingerprint,
      }
    }
    const before = await read()
    await target({ action: 'preflight', ...before.proof })
    async function stale() {
      const current = await read()
      assert.notEqual(current.proof.keywordJournal, before.proof.keywordJournal)
      await assert.rejects(target({ action: 'preflight', ...current.proof }), /journal mismatch/)
      assert.partialDeepStrictEqual(
        await source({ action: 'retire', targetEpoch, fingerprint: before.fingerprint }),
        { retired: false },
      )
      return current
    }
    return { read, before, stale, target, targetEpoch, replica }
  }
  return { urls, epoch, f, source, backup, edit }
}

await test('a paid area dispatch and its later price correction invalidate stale recovery proofs', async () => {
  await using pg = await sharedPostgres()
  const { f, epoch, backup, edit } = await fixture(pg)
  const first = await backup()
  assert.equal(first.before.proof.keywordJournal, undefined)
  const schedule = randomUUID()
  const run = randomUUID()
  const task = randomUUID()
  await edit(async (db) => {
    await db.query(
      `INSERT INTO jobs.area_schedule(id,workspace_id,organization_id,customer_id,epoch,actor,
      access_stamp,modules_stamp,config,points_count,units_per_run,cadence,maximum_runs,admitted,
      created_at,updated_at,state,channel,simulated,cap_per_run_cents,cap_total_cents,
      quoted_per_run_cents,quoted_external_usd,approval_hash,approved_rates)
      VALUES ($1,$2,$3,$4,$5,$6,'access','modules',
       '{"location":"Berlin","engine":"google","market":"DE","language":"de","center":{"lat":52,"lon":13},
        "radiusM":1000,"grid":"3x3","keywords":["synthetic-area"],"devices":["desktop"],"depth":10}',
       9,9,'daily',10,1,1,1,'paused','selfhost',false,10,100,0,'0.09',repeat('a',64),
       '{"channel":"selfhost","eurPerUsd":"0.9"}')`,
      [schedule, f.a, f.org, f.customerA, epoch, f.owner.subject],
    )
  })
  assert.deepEqual(await first.read(), first.before)
  await edit(async (db) => {
    await db.query(
      `INSERT INTO jobs.area_run(id,schedule_id,workspace_id,organization_id,customer_id,epoch,
       approval_hash,slot_at,accepted_at,maximum_cents,cost_cents,usd,state,next_check)
       SELECT $1,id,workspace_id,organization_id,customer_id,epoch,approval_hash,100,101,9,5,0.05,'partial',110
       FROM jobs.area_schedule WHERE id=$2`,
      [run, schedule],
    )
    await db.query(
      `INSERT INTO jobs.area_batch(run_id,first_unit,sent_at,tags,cost_usd,tickets,confirmed_usd)
       VALUES($1,0,105,'["one"]',0.05,jsonb_build_array(jsonb_build_object(
         'taskId',$2::uuid,'tag','one','costUsd','0.05')), '[null]')`,
      [run, task],
    )
  })
  await first.stale()
  const sent = await backup()
  await edit(async (db) => {
    await db.query("UPDATE jobs.area_run SET state='ready',lease_until=1 WHERE id=$1", [run])
  })
  assert.deepEqual(await sent.read(), sent.before)
  await edit(async (db) => {
    await db.query(
      'INSERT INTO jobs.area_adjustment(run_id,first_unit,task_id,cost_usd,checked_at) VALUES($1,0,$2,0.01,150)',
      [run, task],
    )
  })
  const changed = await sent.stale()
  assert.ok(!JSON.stringify(changed).includes('synthetic-area'))
})

await test('only external, non-simulated visibility and Explorer dispatches bind the backup', async () => {
  await using pg = await sharedPostgres()
  const { f, backup, edit } = await fixture(pg)
  const first = await backup()
  const prompt = randomUUID()
  const id = randomUUID()
  const exploration = randomUUID()
  const visible = (provider: string, simulated: boolean, ref: string) =>
    edit(async (db) => {
      await db.query(
        `INSERT INTO data.visibility_run(id,workspace_id,prompt,request,actor,authority,provider,profile,model,
       maximum_cents,started_at,sent_at,finished_at,receipt)
       VALUES ($1,$2,$3,gen_random_uuid(),$4,repeat('a',64),$5,repeat('b',64),$5,0,200,201,202,$6)`,
        [ref, f.a, prompt, f.owner.subject, provider, { provider, simulated }],
      )
    })
  await visible('local', false, randomUUID())
  await visible('openrouter', true, randomUUID())
  assert.deepEqual(await first.read(), first.before)
  await visible('openrouter', false, id)
  const dispatched = await first.stale()
  await edit(async (db) => {
    await db.query(
      `INSERT INTO app.provider_usage(id,kind,maximum_cents,cost_cents,created_at,settled_at)
      VALUES($1,'openrouter',3,2,201,203)`,
      [id],
    )
  })
  const metered = await first.read()
  assert.notDeepEqual(metered, dispatched)
  const before = await backup()
  await edit(async (db) => {
    await db.query(
      `INSERT INTO data.visibility_exploration
       (id,workspace_id,organization_id,customer_id,actor,request,prompt_text,brand,market,language,providers,
        maximum_cents,state,results,created_at,sent_at)
       VALUES($1,$2,$3,$4,$5,gen_random_uuid(),'synthetic-prompt','brand','DE','de',
        '[{"provider":"openrouter","maximumCents":0}]',0,'running','[]',300,301)`,
      [exploration, f.a, f.org, f.customerA, f.owner.subject],
    )
  })
  const open = await before.stale()
  await edit(async (db) => {
    await db.query(
      `INSERT INTO app.provider_usage(id,kind,maximum_cents,cost_cents,created_at,settled_at)
      VALUES(data.exploration_reference($1,'openrouter'),'openrouter',3,1,301,302)`,
      [exploration],
    )
  })
  const settled = await before.read()
  assert.notDeepEqual(settled, open)
  assert.ok(!JSON.stringify(settled).includes('synthetic-prompt'))
})

await test('an agent dispatch survives quarantine fencing but a verified operator settlement changes the journal', async () => {
  await using pg = await sharedPostgres()
  const { urls, epoch, f, source, backup, edit } = await fixture(pg)
  const empty = await backup()
  const lead = agent('strategist', 500)
  const run = admission(lead, f.a, 0)
  const ref = randomUUID()
  const lease = { runId: run.runId, generation: 1 }
  await edit(async (db) => {
    await db.query(`INSERT INTO app.provider_setting(kind,settings,sealed,version,updated_at)
      VALUES('openrouter','{"monthlyLimitCents":10000}','simulated',1,1)`)
  })
  const app = await openDatabase({ url: urls.app, role: 'app', policy, epoch })
  const worker = await openDatabase({ url: urls.worker, role: 'worker', policy, epoch })
  try {
    await app.write(f.owner, (tx) => agents.configureAgent(tx, f.org, lead))
    await worker.process(async (tx) => {
      assert.equal(await agents.admitRun(tx, run), 'admitted')
      assert.equal(await agents.claimRun(tx, run.runId, run.at), 1)
    })
    assert.deepEqual(await empty.read(), empty.before)
    assert.equal(
      await agentMeter(worker).reserve({
        lease,
        ref,
        round: 1,
        model: run.model,
        priorCents: 0,
        channel: 'selfhost',
        eurPerUsd: '0.9',
        operatorMaximum: 20,
        maximumCents: 30,
      }),
      'ok',
    )
  } finally {
    await Promise.all([app.close(), worker.close()])
  }
  await empty.stale()
  // Neither the wallet nor a positive run cap identifies this open supplier meter.
  const readiness = () => source({ action: 'status', recovery: true })
  const blocked = async () => {
    const state = await readiness()
    assert.partialDeepStrictEqual(state, { reserved: '0', recovery: 'agent' })
    assert.partialDeepStrictEqual(
      previewRecovery(schemaLevel, () => state),
      {
        status: 'blocked',
        reason: 'agent',
      },
    )
  }
  await blocked()
  const sent = await backup()
  const later = await openDatabase({ url: urls.worker, role: 'worker', policy, epoch })
  try {
    await later.process((tx) => agents.holdRun(tx, lease))
  } finally {
    await later.close()
  }
  assert.deepEqual(await sent.read(), sent.before)
  const cmd = {
    action: 'reconcile-agent',
    organization: f.org,
    workspace: f.a,
    email,
    confirmed: true,
    receipt: {
      ref,
      runId: run.runId,
      externalId: 'synthetic-agent-receipt',
      evidenceSha256: secret(),
      outcome: 'charged',
      amountUsd: '0.1',
    },
  } as const
  await assert.rejects(
    source({ ...cmd, receipt: { ...cmd.receipt, amountUsd: '2' } }),
    /Agent receipt outside reservation/,
  )
  const fenced = await readiness()
  assert.partialDeepStrictEqual(fenced, { reserved: '0', recovery: 'ok' })
  assert.equal(previewRecovery(schemaLevel, () => fenced).status, 'clear')
  const { replica, targetEpoch, target, before } = await backup()
  await target({ action: 'resume', ...before.proof, reconciled: true, hash: secret(), backupAt: 1 })
  const restored = await openDatabase({
    url: replica.urls.worker,
    role: 'worker',
    policy,
    epoch: targetEpoch,
  })
  try {
    assert.equal(await restored.process((tx) => agents.recoverRuns(tx, run.at + 1000000)), 0)
    const result = await runAgent(run.runId, {
      store: runStore(restored),
      meter: agentMeter(restored),
      clock: Date.now,
      models: { available: () => [], open: () => assert.fail('Unexpected model call') },
    })
    assert.deepEqual(result, { status: 'skipped' })
  } finally {
    await restored.close()
  }
  const receipts = () => target({ action: 'agent-receipts', organization: f.org, workspace: f.a, email })
  assert.partialDeepStrictEqual(await receipts(), {
    pending: [{ runId: run.runId, ref, operatorMaximumCents: 20, operatorCents: null }],
  })
  assert.deepEqual(await target(cmd), { status: 'reconciled', chargedCents: 0, operatorCents: 9 })
  assert.deepEqual(await target(cmd), { status: 'same', chargedCents: 0, operatorCents: 9 })
  assert.deepEqual(await receipts(), { pending: [] })
  assert.partialDeepStrictEqual(await source(cmd), {
    status: 'reconciled',
    chargedCents: 0,
    operatorCents: 9,
  })
  const settled = await readiness()
  assert.partialDeepStrictEqual(settled, { reserved: '0', recovery: 'ok' })
  assert.equal(previewRecovery(schemaLevel, () => settled).status, 'clear')
  const recorded = await sent.stale()
  assert.partialDeepStrictEqual(await source(cmd), { status: 'same' })
  assert.deepEqual(await sent.read(), recorded)
  assert.ok(!JSON.stringify(recorded).includes(cmd.receipt.externalId))
})

await test('standalone Cloud bank records, paid credits and refunds each invalidate the preceding backup', async () => {
  await using resources = new AsyncDisposableStack()
  const { urls, epoch, fixture: f, sql, copy, call } = await installation(resources, 'cloud', secret())
  await sql.query('UPDATE app.installation SET operator_id=$1', [f.owner.subject])
  const bank = cloudBank(urls.migrate, {
    organization: f.org,
    workspace: f.a,
    epoch,
    accountId: randomUUID(),
    priceVersion: 2,
  })
  const empty = await copy()
  const before = await empty.roles()
  const proof = async (replica: typeof empty) => ({
    email,
    ...recoveryProofs(await replica.roles(), f.org),
  })
  await empty.call({ action: 'preflight', ...(await proof(empty)) })
  await bank.approve()
  assert.deepEqual(await empty.roles(), before)
  await bank.record(bank.payment())
  await assert.rejects(empty.call({ action: 'preflight', ...(await proof(empty)) }), /journal mismatch/)
  const statement = await copy()
  await statement.call({ action: 'preflight', ...(await proof(statement)) })
  const payment = bank.payment()
  await bank.credit(payment)
  await assert.rejects(
    statement.call({ action: 'preflight', ...(await proof(statement)) }),
    /journal mismatch/,
  )
  const paid = await copy()
  const charged = await paid.roles()
  await paid.call({ action: 'preflight', ...(await proof(paid)) })
  const change = () => ({
    ...payment,
    id: randomUUID(),
    reference: randomUUID(),
    bookedAtMs: Date.now(),
    netCents: 500,
    grossCents: 595,
    taxCents: 95,
    feeCents: 0,
    basis: 'voluntary',
  })
  const hold = { ...change(), kind: 'hold' }
  await bank.record(hold)
  const held = await paid.roles()
  assert.notEqual(held.roles.keywordJournal, charged.roles.keywordJournal)
  const refund = { ...change(), kind: 'refund', cumulativeGrossCents: 595, linked: hold.id }
  await bank.record(refund)
  const returned = await paid.roles()
  assert.notEqual(returned.roles.keywordJournal, held.roles.keywordJournal)
  await bank.record(refund)
  assert.deepEqual(await paid.roles(), returned)
  await assert.rejects(
    paid.call({
      action: 'resume',
      ...(await proof(paid)),
      reconciled: true,
      hash: secret(),
      backupAt: 1,
    }),
    /journal mismatch/,
  )
  assert.partialDeepStrictEqual(
    await call({ action: 'retire', targetEpoch: paid.epoch, fingerprint: charged.roles.fingerprint }),
    { retired: false },
  )
  assert.ok(!JSON.stringify(returned).includes(payment.reference))
})
