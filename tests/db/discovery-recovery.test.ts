import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Client } from 'pg'
import { keywordDiscovery as store } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { fanout, world } from './keyword-discovery-fixture.ts'
import { policy } from '@crawlfoundry/core'
import { migrate, restore, validateHistory } from '@crawlfoundry/database/migrate'
import { maintain } from '@crawlfoundry/database/operator'
import { seed } from '@crawlfoundry/database/testing'
import { recoveryCheckSql } from '../../deploy/backup-readiness.ts'
import { RoleEvidence, recoveryProofs } from '../../deploy/recovery-roles.ts'
import { secret } from '../../tools/postgres.ts'
import { sharedPostgres } from '../../tools/shared-postgres.ts'
import { testDatabase } from '../../tools/test-database.ts'
import { assertJournalMismatch, connect, email, type Command } from './order-recovery.ts'
type Postgres = Awaited<ReturnType<typeof sharedPostgres>>

async function fixture(pg: Postgres, predecessor = false) {
  const source = predecessor ? await pg.create() : await testDatabase(pg)
  const url = source.urls.migrate
  if (predecessor) await migrate(url, source.epoch, policy, { baseline: true })
  const f = await seed(url, source.epoch, { passwordHash: secret() })
  const run = randomUUID()
  const id = randomUUID()
  const original = (cmd: Command) => maintain(url, source.epoch, cmd)
  const edit = (run: (db: Client) => Promise<void>) => connect(url, run)
  await edit(async (db) => {
    if (predecessor) {
      // The retiring source has no invoice archive. The restored copy is upgraded.
      const { pending } = await validateHistory(db)
      await db.query('BEGIN')
      for (const row of pending.filter((row) => row.id <= 385)) {
        await db.query(row.source)
        await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [row.id, row.digest])
        if (row.id === 327 || row.id === 385)
          assert.deepEqual((await db.query(recoveryCheckSql)).rows, [{ recovery: 'ok' }])
      }
      await db.query('COMMIT')
    }
    await db.query('UPDATE app.installation SET operator_id=$1', [f.owner.subject])
    await db.query(
      `INSERT INTO data.discovery_run(id,workspace_id,organization_id,number,seeds,market,language,groups,
       created_by,created_at,updated_at) VALUES ($1,$2,$3,1,'["private-seed"]','DE','de','{base}',$4,10,10)`,
      [run, f.a, f.org, f.owner.subject],
    )
    await db.query(
      `INSERT INTO data.discovery_task(id,workspace_id,organization_id,customer_id,run_id,kind,state,plan,
       maximum_cents,actor,idempotency,created_at,expires_at,accepted_at,attempts)
       VALUES ($1,$2,$3,$4,$5,'metrics','queued','{"meter":"dataforseo","eurPerUsd":"1","maximumUsd":["0.01","0.01","0.01"]}',3,$6,gen_random_uuid(),110,300,120,1)`,
      [id, f.a, f.org, f.customerA, run, f.owner.subject],
    )
  })
  const snapshot = async (targetEpoch: string) =>
    RoleEvidence.parse({
      mode: 'source',
      sourceEpoch: source.epoch,
      roles: await original({ action: 'recovery-roles', targetEpoch }),
    })
  async function copy() {
    const replica = await pg.create(source.name)
    const epoch = await restore(replica.urls.migrate, policy)
    const target = (cmd: Command) => maintain(replica.urls.migrate, epoch, cmd)
    return { epoch, target }
  }
  return { f, original, edit, snapshot, copy, run, id, source }
}

await test('unsettled Discovery blocks backup handoff, retirement and release even with an empty wallet', async () => {
  await using pg = await sharedPostgres()
  const { f, original, edit, copy, id, snapshot } = await fixture(pg)
  const { epoch, target } = await copy()
  const status = async () =>
    assert.partialDeepStrictEqual(await original({ action: 'status', recovery: true }), {
      recovery: 'discovery',
      pending: 1,
      discoveryPending: 1,
      reserved: '0',
    })
  await status()
  await assert.rejects(original({ action: 'drain' }), /pending operations/)
  await assert.rejects(original({ action: 'recovery-roles', targetEpoch: epoch }), /Discovery/)
  const manual = { email, operatorProof: { userId: f.owner.subject, organization: null } }
  await assert.rejects(target({ action: 'preflight', ...manual }), /Discovery/)
  await assert.rejects(
    target({ action: 'resume', ...manual, hash: secret(), reconciled: true, backupAt: 1 }),
    /Discovery/,
  )
  await edit(async (db) => {
    await db.query("UPDATE data.discovery_task SET state='running',started_at=123 WHERE id=$1", [id])
  })
  await status()
  await edit(async (db) => {
    await db.query(
      "UPDATE data.discovery_task SET state='unresolved',charged_cents=0,finished_at=130,held_cents=2,held_until=1 WHERE id=$1",
      [id],
    )
  })
  await status()
  await assert.rejects(original({ action: 'recovery-roles', targetEpoch: epoch }), /Discovery/)
  await edit(async (db) => {
    await db.query('UPDATE data.discovery_task SET held_cents=0 WHERE id=$1', [id])
  })
  const cleared = await snapshot(epoch)
  assert.ok(cleared.mode === 'source')
  assert.equal(cleared.roles.keywordJournal, undefined)
  const budget = randomUUID()
  await edit(async (db) => {
    await db.query("INSERT INTO billing.budget VALUES ($1,'organization',$2,'cents','daily',10)", [
      budget,
      f.org,
    ])
    await db.query(`INSERT INTO billing.counter(budget,"window",reserved) VALUES ($1,'all',1)`, [budget])
    await db.query(
      `INSERT INTO billing.discovery_hold(task_id,budget,"window",amount) VALUES ($1,$2,'all',1)`,
      [id, budget],
    )
  })
  await status()
  assert.partialDeepStrictEqual(
    await original({ action: 'retire', targetEpoch: epoch, fingerprint: cleared.roles.fingerprint }),
    { retired: false },
  )
  await edit(async (db) => {
    await db.query('UPDATE billing.discovery_hold SET settled=true WHERE task_id=$1', [id])
    await db.query('UPDATE billing.counter SET reserved=0 WHERE budget=$1', [budget])
  })
  assert.deepEqual(await snapshot(epoch), cleared)
})

await test('unverified Discovery expenses remain visible across a predecessor restore without blocking it indefinitely', async () => {
  await using pg = await sharedPostgres()
  const { f, original, edit, snapshot, copy, id } = await fixture(pg, true)
  // The fanout worker reserves a separate operator meter at requestId(task,step).
  const key = createHash('sha256')
    .update(id + ':2')
    .digest('hex')
  const meter = key.slice(0, 12) + '4' + key.slice(13, 16) + '8' + key.slice(17, 32)
  await edit(async (db) => {
    await db.query(
      `UPDATE data.discovery_task SET state='unresolved',charged_cents=1,finished_at=160,
      kind='fanout',plan='{"meter":"ai","models":[{"provider":"openrouter"}]}',
      progress='{"confirmedEur":"0.01","openSends":1}' WHERE id=$1`,
      [id],
    )
    await db.query(
      `INSERT INTO data.discovery_send(task_id,step,part,sender,state,maximum_eur,cost_eur,sent_at,answered_at)
      VALUES ($1,0,0,gen_random_uuid(),'answered',0.01,0.01,130,140),
      ($1,1,0,gen_random_uuid(),'answered',0.01,0,131,141),
      ($1,2,0,gen_random_uuid(),'sent',0.01,NULL,132,NULL)`,
      [id],
    )
    await db.query(
      `INSERT INTO app.provider_usage(id,kind,maximum_cents,created_at)
      VALUES ($1,'openrouter',1,132)`,
      [meter],
    )
  })
  const { epoch, target } = await copy()
  const first = await snapshot(epoch)
  assert.ok(first.mode === 'source' && first.roles.keywordJournal)
  const expected = {
    pending: 0,
    recovery: 'ok',
    discoveryUnverified: { withCost: 1, zeroCost: 1, unknownCost: 1 },
  }
  assert.partialDeepStrictEqual(await original({ action: 'status', recovery: true }), expected)
  const restored = await target({ action: 'status', recovery: true })
  assert.partialDeepStrictEqual(restored, expected)
  assert.ok(!JSON.stringify([first, restored]).includes('private-seed'))
  await target({ action: 'preflight', email, ...recoveryProofs(first, f.org) })
  // Settlement can precede recording the answer on the task.
  await edit(async (db) => {
    await db.query('UPDATE app.provider_usage SET cost_cents=1,settled_at=180 WHERE id=$1', [meter])
  })
  const settled = await snapshot(epoch)
  assert.ok(settled.mode === 'source')
  assert.notEqual(settled.roles.keywordJournal, first.roles.keywordJournal)
  await assert.rejects(
    target({ action: 'preflight', email, ...recoveryProofs(settled, f.org) }),
    /journal mismatch/,
  )
  // A new zero receipt changes the old source even when no amount changed.
  await edit(async (db) => {
    await db.query(
      `UPDATE data.discovery_send SET receipt=jsonb_build_object(
      'provider','openrouter','hash',repeat('a',64),'usd','0') WHERE task_id=$1 AND step=1`,
      [id],
    )
  })
  const current = await snapshot(epoch)
  const changed = { email, ...recoveryProofs(current, f.org) }
  assert.notEqual(changed.keywordJournal, settled.roles.keywordJournal)
  await assertJournalMismatch(target, changed)
  assert.partialDeepStrictEqual(
    await original({ action: 'retire', targetEpoch: epoch, fingerprint: first.roles.fingerprint }),
    { retired: false },
  )
})

await test('archiving a Discovery run preserves the handoff but a late operator invoice invalidates it', async () => {
  await using pg = await sharedPostgres()
  const { f, original, edit, snapshot, copy, run, id, source } = await fixture(pg)
  const sender = randomUUID()
  await edit(async (db) => {
    await db.query(
      `UPDATE data.discovery_task SET state='unresolved',charged_cents=0,finished_at=160,
      progress='{"confirmedEur":"0","openSends":1}' WHERE id=$1`,
      [id],
    )
    await db.query(
      `INSERT INTO data.discovery_send(task_id,step,part,sender,state,maximum_eur,sent_at)
       VALUES ($1,0,0,$2,'sent',0.01,130)`,
      [id, sender],
    )
    await db.query(
      `INSERT INTO app.provider_usage(id,kind,maximum_cents,cost_cents,created_at,settled_at)
       VALUES ($1,'dataforseo',3,1,100,160)`,
      [id],
    )
  })
  const { epoch, target } = await copy()
  const live = await snapshot(epoch)
  assert.ok(live.mode === 'source' && live.roles.keywordJournal)
  await edit(async (db) => {
    await db.query('DELETE FROM data.discovery_run WHERE id=$1', [run])
    assert.equal((await db.query('SELECT FROM billing.discovery_archive WHERE id=$1', [id])).rowCount, 1)
  })
  assert.deepEqual(await snapshot(epoch), live)
  await target({ action: 'preflight', email, ...recoveryProofs(live, f.org) })
  assert.partialDeepStrictEqual(await original({ action: 'status' }), {
    discoveryUnverified: { unknownCost: 1 },
  })
  await connect(source.urls.worker, async (db) => {
    await db.query("SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',$2,false)", [
      source.epoch,
      policy,
    ])
    const record = () =>
      db.query(
        `SELECT data.discovery_receipt($1,$2,0,0,0.01,
      jsonb_build_object('provider','dataforseo','hash',repeat('c',64),'usd','0.01')) AS accepted`,
        [id, sender],
      )
    assert.deepEqual((await record()).rows, [{ accepted: true }])
    assert.deepEqual((await record()).rows, [{ accepted: false }])
  })
  const current = await snapshot(epoch)
  const proof = recoveryProofs(current, f.org)
  assert.notEqual(proof.keywordJournal, live.roles.keywordJournal)
  assert.ok(!('discoveryUnverified' in (await original({ action: 'status' }))))
  await assert.rejects(target({ action: 'preflight', email, ...proof }), /journal mismatch/)
  assert.partialDeepStrictEqual(
    await original({ action: 'retire', targetEpoch: epoch, fingerprint: live.roles.fingerprint }),
    { retired: false },
  )
})

await test('a crash after the AI intent leaves one pending charge and never sends again', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a } = t.fixture
  await w.start()
  const quote = await w.discovery.quote(owner, a, 1, fanout)
  const { id } = await w.confirm(owner, a, 1, quote)
  const lease = randomUUID()
  const first = await t.app.entry((tx) => store.claim(tx, lease, id, false, true))
  assert.ok(first && first !== 'skipped' && first.kind === 'fanout')
  assert.equal(
    await t.app.entry((tx) => store.intent(tx, id, lease, 0, 0, quote.lines[0]!.unitPrice)),
    'ok',
  )
  await w.expire(id)
  assert.equal(await w.runner.step(id), true)
  assert.equal(await w.runner.step(id), false)
  assert.equal(await t.app.entry((tx) => store.bindLease(tx, id, lease)), false)
  assert.equal(w.ai.length, 0)
  const [order] = (await w.discovery.orders(owner, a, 1)).orders
  assert.equal(order?.state, 'unresolved')
  assert.equal(order.heldCents, quote.maximumCents)
  assert.equal(order.chargedCents, 0)
})
