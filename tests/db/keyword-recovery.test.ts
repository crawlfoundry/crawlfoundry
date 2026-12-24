import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Client } from 'pg'
import { KeywordId } from '@crawlfoundry/contracts/keywords'
import { keyword, keywordOrderService, policy } from '@crawlfoundry/core'
import { openDatabase } from '@crawlfoundry/database'
import { migrate, restore, validateHistory } from '@crawlfoundry/database/migrate'
import { maintain, requireKeywordIdle } from '@crawlfoundry/database/operator'
import { seed } from '@crawlfoundry/database/testing'
import { RoleEvidence, preflightRoles, recoveryProofs } from '../../deploy/recovery-roles.ts'
import { secret } from '../../tools/postgres.ts'
import { sharedPostgres } from '../../tools/shared-postgres.ts'
import { testDatabase } from '../../tools/test-database.ts'
import { exampleRates } from '../keyword-orders.ts'
import { assertJournalMismatch, connect, email, type Command } from './order-recovery.ts'

await test('upgrade and restore preserve purchased observations, imports and their original owner', async () => {
  await using pg = await sharedPostgres()
  const previous = await pg.create()
  const { epoch, urls } = previous
  await migrate(urls.migrate, epoch, policy, { baseline: true })
  const f = await seed(urls.migrate, epoch)
  const id = KeywordId.parse(randomUUID())
  const order = randomUUID()
  const rates = exampleRates()
  const scope = createHash('sha256')
    .update(JSON.stringify(['keyword-data/v1', rates.accountId, true]))
    .digest('hex')
  const at = Date.now() - 60000
  const value = {
    volume: 40,
    difficulty: 22,
    competition: 73,
    cpc: { currency: 'USD', minor: 175 },
    intent: 'informational',
    trend: [{ month: '2025-01-01', volume: 45 }],
  }
  await connect(urls.migrate, async (db) => {
    const { pending } = await validateHistory(db)
    const cut = pending.findIndex(({ source }) => source.includes('keyword_reading_profile_pk'))
    assert.ok(cut > 0)
    await db.query('BEGIN')
    for (const { id, source, digest } of pending.slice(0, cut)) {
      await db.query(source)
      await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [id, digest])
    }
    await db.query(
      `INSERT INTO data.keyword(workspace_id,id,phrase,normalized,market,language,device,engine,location,source,tracked,lists,created_at,updated_at)
       VALUES ($1,$2,'Rosen','rosen','DE','de','mobile','google','','manual',true,'{}',$3,$3)`,
      [f.a, id, at],
    )
    await db.query(
      `INSERT INTO jobs.keyword_order(id,workspace_id,organization_id,customer_id,epoch,actor,
        session_hash,access_stamp,modules_stamp,scope_key,plan,state,price,price_version,exposure,
        created_at,expires_at,accepted_at,settled_at,charged,delivered)
       VALUES ($1,$2,$3,$4,$5,$6,'session','access','modules',$7,$8,'completed',3,1,2,100,200,110,120,3,1)`,
      [
        order,
        f.a,
        f.org,
        f.customerA,
        epoch,
        f.owner.subject,
        scope,
        {
          quote: {
            kind: 'metrics',
            depth: null,
            channel: rates.channel,
            simulated: true,
            items: [{ id, unit: id }],
          },
        },
      ],
    )
    await db.query(
      `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,order_id,value)
       VALUES ($1,$2,'metrics',$3,'provider',$4,$5), ($1,$2,'metrics',$3::bigint-1,'file',NULL,$6)`,
      [f.a, id, at, order, value, { ...value, volume: 12 }],
    )
    await db.query('UPDATE app.installation SET paused=true')
    await db.query('COMMIT')
  })
  const copy = await pg.create(previous.name)
  const restored = await restore(copy.urls.migrate, policy)
  assert.notEqual(restored, epoch)
  for (const db of [previous, copy]) {
    const target = db === previous ? epoch : restored
    await migrate(db.urls.migrate, target, policy)
    await migrate(db.urls.migrate, target, policy)
    await connect(db.urls.migrate, async (conn) => {
      const { rows } = await conn.query(
        `SELECT source,order_id,profile=CASE WHEN j.id IS NULL THEN '' ELSE jobs.keyword_profile(j) END AS intact
         FROM data.keyword_reading r LEFT JOIN jobs.keyword_order j ON r.order_id=j.id ORDER BY observed_at`,
      )
      assert.deepEqual(rows, [
        { source: 'file', order_id: null, intact: true },
        { source: 'provider', order_id: order, intact: true },
      ])
    })
  }
  await connect(urls.migrate, async (db) => {
    await db.query('UPDATE app.installation SET paused=false')
  })
  const app = await openDatabase({ url: urls.app, role: 'app', epoch, policy })
  try {
    const service = keywordOrderService(app, rates)
    const offer = await service.quote(f.owner, f.a, {
      kind: 'metrics',
      targets: [{ id, version: 0 }],
      depth: null,
      fresh: false,
    })
    assert.equal(offer.maximumCents, 0)
    assert.equal(offer.items[0]?.measuredAt, at)
    assert.equal((await keyword(service.db, f.owner, f.a, id)).entry.metrics?.value.volume, 40)
    assert.equal((await keyword(app, f.owner, f.a, id)).entry.metrics?.value.volume, 12)
    assert.equal((await service.list(f.owner, f.a)).orders[0]?.chargedCents, 3)
    // Reaching the manual history limit must not evict paid observations.
    await connect(urls.migrate, async (db) => {
      await db.query(
        `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,value)
         SELECT $1,$2,'metrics',$3::bigint+n,'manual',$4 FROM generate_series(1,25) n`,
        [f.a, id, at, value],
      )
      const { rows } = await db.query(
        'SELECT source,count(*)::int AS n FROM data.keyword_reading GROUP BY source ORDER BY source',
      )
      assert.deepEqual(rows, [
        { source: 'manual', n: 24 },
        { source: 'provider', n: 1 },
      ])
    })
  } finally {
    await app.close()
  }
})

async function scenario(
  pg: Awaited<ReturnType<typeof sharedPostgres>>,
  active: string[],
  beforeBackup?: (db: Client) => Promise<void>,
) {
  const source = await testDatabase(pg)
  const url = source.urls.migrate
  const f = await seed(url, source.epoch, { passwordHash: secret() })
  await connect(url, async (db) => {
    await db.query('UPDATE app.installation SET operator_id=$1', [f.owner.subject])
    await db.query(
      `INSERT INTO jobs.keyword_order(id,workspace_id,organization_id,customer_id,epoch,actor,
        session_hash,access_stamp,modules_stamp,scope_key,plan,state,price,price_version,exposure,
        created_at,expires_at,accepted_at,generation,lease_until,settled_at,charged)
       SELECT gen_random_uuid(),$1,$2,$3,$4,$5,repeat('a',64),repeat('b',64),repeat('c',64),
        repeat('d',64),'{}',s,CASE WHEN s='partial' THEN 5 ELSE 0 END,1,1,100,200,
        CASE WHEN s<>'quoted' THEN 110 END,3,CASE WHEN s='running' THEN 200 END,
        CASE WHEN s IN ('partial','unresolved') THEN 140 END,
        CASE WHEN s='partial' THEN 3 WHEN s='unresolved' THEN 0 END
       FROM unnest($6::text[]) x(s)`,
      [
        f.a,
        f.org,
        f.customerA,
        source.epoch,
        f.owner.subject,
        ['quoted', 'partial', 'unresolved', ...active],
      ],
    )
    await db.query(`INSERT INTO billing.keyword_journal(order_id,entry,amount,created_at)
      SELECT id,entry,amount,at_ms FROM jobs.keyword_order
      CROSS JOIN (VALUES('reserve',5,110),('capture',3,140),('release',2,140)) booking(entry,amount,at_ms)
      WHERE state='partial'`)
    await beforeBackup?.(db)
  })
  const copy = await pg.create(source.name)
  const epoch = await restore(copy.urls.migrate, policy)
  const original = (cmd: Command) => maintain(url, source.epoch, cmd)
  const target = (cmd: Command) => maintain(copy.urls.migrate, epoch, cmd)
  const snapshot = async () =>
    RoleEvidence.parse({
      mode: 'source',
      sourceEpoch: source.epoch,
      roles: await original({ action: 'recovery-roles', targetEpoch: epoch }),
    })
  return { f, source, copy, epoch, original, target, snapshot }
}

await test('unsettled orders fence update, retirement and recovery even with zero wallet reservations', async () => {
  await using pg = await sharedPostgres()
  const active = ['queued', 'running', 'waiting', 'acceptance_unknown']
  const { f, source, copy, epoch, original, target, snapshot } = await scenario(pg, active)
  const expected = { pending: 4, keywordPending: 4, reserved: '0' }
  assert.partialDeepStrictEqual(await original({ action: 'status' }), expected)
  await assert.rejects(original({ action: 'drain' }), /pending/)
  await assert.rejects(snapshot(), /keyword orders/)
  assert.partialDeepStrictEqual(
    await original({ action: 'retire', targetEpoch: epoch, fingerprint: secret() }),
    { retired: false },
  )
  assert.partialDeepStrictEqual(await target({ action: 'status' }), {
    ...expected,
    paused: true,
    installed: false,
  })
  await connect(copy.urls.migrate, async (db) => {
    const orders = await db.query(
      `SELECT state,generation,lease_until,epoch FROM jobs.keyword_order WHERE settled_at IS NULL ORDER BY state`,
    )
    assert.deepEqual(
      orders.rows,
      active.sort().map((state) => ({ state, generation: 4, lease_until: null, epoch: source.epoch })),
    )
  })
  const manual = { email, operatorProof: { userId: f.owner.subject, organization: null } }
  await assert.rejects(target({ action: 'preflight', ...manual }), /keyword orders/)
  await assert.rejects(target({ action: 'replay', ...manual, receipts: [secret()] }), /keyword orders/)
  await assert.rejects(
    target({ action: 'resume', ...manual, hash: secret(), reconciled: true, backupAt: 1 }),
    /keyword orders/,
  )

  await connect(source.urls.migrate, async (db) => {
    const budget = randomUUID()
    await db.query("INSERT INTO billing.budget VALUES ($1,'person',$2,'jobs','parallel',5)", [
      budget,
      f.owner.subject,
    ])
    await db.query('INSERT INTO billing.counter(budget,"window",reserved) VALUES ($1,\'all\',1)', [
      budget,
    ])
    await db.query(
      `INSERT INTO billing.keyword_hold(order_id,budget,"window",amount) SELECT id,$1,'all',1 FROM jobs.keyword_order WHERE state='running'`,
      [budget],
    )
  })
  assert.partialDeepStrictEqual(await original({ action: 'status' }), expected)
  await connect(source.urls.migrate, async (db) => {
    await db.query(`UPDATE jobs.keyword_order SET state='blocked',settled_at=140,charged=0 WHERE accepted_at IS NOT NULL AND settled_at IS NULL;
       UPDATE app.installation SET paused=true`)
  })
  assert.partialDeepStrictEqual(await original({ action: 'status' }), { pending: 1, keywordPending: 1 })
  await assert.rejects(original({ action: 'drain' }), /keyword orders/)
  await assert.rejects(original({ action: 'restart', policy }), /keyword orders/)
})

await test('recovery checks the same journal before and after the role handoff and ignores expired quotes', async () => {
  await using pg = await sharedPostgres()
  const { f, source, copy, epoch, original, target, snapshot } = await scenario(pg, [])
  const state = await snapshot()
  assert.ok(state.mode === 'source')
  assert.match(state.roles.keywordJournal ?? '', /^[0-9a-f]{64}$/)
  assert.ok(!JSON.stringify(state).includes(f.a))
  assert.throws(() =>
    RoleEvidence.parse({ ...state, roles: { ...state.roles, keywordJournal: secret() } }),
  )
  const request = { email, organization: f.org }
  const proof = { email, ...recoveryProofs(state, f.org) }
  const ready = await target({ action: 'preflight', ...proof })
  assert.deepEqual(
    preflightRoles(state, request, () => ready),
    proof,
  )
  await connect(copy.urls.migrate, async (db) => {
    const rows = await db.query('SELECT state FROM jobs.keyword_order ORDER BY state')
    assert.deepEqual(rows.rows, [{ state: 'partial' }, { state: 'unresolved' }])
    assert.equal((await db.query('SELECT FROM billing.keyword_journal')).rowCount, 3)
  })
  await connect(source.urls.migrate, async (db) => {
    await db.query(`INSERT INTO billing.keyword_journal(order_id,entry,amount,created_at)
      SELECT id,'reserve',0,110 FROM jobs.keyword_order WHERE state='unresolved'`)
  })
  const latest = await snapshot()
  const changed = { email, ...recoveryProofs(latest, f.org) }
  assert.notEqual(changed.keywordJournal, proof.keywordJournal)
  const retire = { action: 'retire', targetEpoch: epoch, fingerprint: state.roles.fingerprint } as const
  assert.partialDeepStrictEqual(await original(retire), { retired: false, reason: 'roles_changed' })
  await assertJournalMismatch(target, changed)
  assert.partialDeepStrictEqual(await target({ action: 'status' }), { paused: true, installed: false })
  assert.partialDeepStrictEqual(await original({ action: 'status' }), { paused: false, installed: true })
})

await test('a late direct invoice invalidates a backup even when the wallet journal is unchanged', async () => {
  await using pg = await sharedPostgres()
  const { f, source, target, snapshot } = await scenario(pg, [], async (db) => {
    await db.query(`
      UPDATE jobs.keyword_order SET sent_at=120,tags='[]',exposure=5,
        plan='{"quote":{"channel":"selfhost"},"rates":{"direct":{}}}'
      WHERE state='unresolved';
      INSERT INTO billing.keyword_journal(order_id,entry,amount,created_at)
      SELECT id,'reserve',0,110 FROM jobs.keyword_order WHERE state='unresolved'`)
  })
  const original = recoveryProofs(await snapshot(), f.org)
  await target({ action: 'preflight', email, ...original })
  await connect(source.urls.migrate, async (db) => {
    await db.query(`UPDATE jobs.keyword_order SET state='failed',receipt='{"costCents":2,"costUsd":"0.02"}'
      WHERE state='unresolved'`)
  })
  const current = recoveryProofs(await snapshot(), f.org)
  assert.notEqual(current.keywordJournal, original.keywordJournal)
  await assert.rejects(target({ action: 'preflight', email, ...current }), /journal mismatch/)
})

await test('a Cloud invoice after a full return invalidates an older backup', async () => {
  await using pg = await sharedPostgres()
  const { f, source, target, snapshot } = await scenario(pg, [], async (db) => {
    await db.query(`UPDATE jobs.keyword_order SET price_version=2,price=2,sent_at=120,tags='[]',exposure=2,
      plan='{"quote":{"channel":"cloud","kind":"metrics"},"rates":{"channel":"cloud","simulated":false}}'
      WHERE state='unresolved';
      INSERT INTO billing.keyword_journal(order_id,entry,amount,created_at)
      SELECT id, entry, 2, stamp FROM jobs.keyword_order
      CROSS JOIN (VALUES('reserve',110),('release',140)) booking(entry,stamp)
      WHERE state='unresolved'`)
  })
  const before = recoveryProofs(await snapshot(), f.org)
  await target({ action: 'preflight', email, ...before })
  await connect(source.urls.migrate, async (db) => {
    await db.query(`UPDATE jobs.keyword_order SET state='failed',receipt='{"costCents":2,"costUsd":"0.01224"}'
      WHERE state='unresolved'`)
  })
  const after = { email, ...recoveryProofs(await snapshot(), f.org) }
  assert.notEqual(after.keywordJournal, before.keywordJournal)
  await assert.rejects(target({ action: 'preflight', ...after }), /journal mismatch/)
  await assert.rejects(
    target({ action: 'resume', ...after, hash: secret(), reconciled: true, backupAt: 1 }),
    /journal mismatch/,
  )
})

await test('matching settlements permit receipt replay and a single explicit release', async () => {
  await using pg = await sharedPostgres()
  const { f, source, epoch, original, target, snapshot } = await scenario(pg, [])
  const receipt = secret()
  await connect(source.urls.migrate, async (db) => {
    await db.query('INSERT INTO app.erasure(digest,erased_at) VALUES($1,200)', [receipt])
  })
  const state = await snapshot()
  assert.ok(state.mode === 'source')
  const proof = { email, ...recoveryProofs(state, f.org) }
  await target({ action: 'preflight', ...proof })
  assert.deepEqual(
    await original({ action: 'retire', targetEpoch: epoch, fingerprint: state.roles.fingerprint }),
    { retired: true, receipts: [receipt] },
  )
  await target({ action: 'replay', ...proof, receipts: [receipt] })
  const approval = { action: 'resume', ...proof, hash: secret(), reconciled: true, backupAt: 1 } as const
  assert.deepEqual(await target(approval), { ok: true })
  assert.deepEqual(await target(approval), { ok: true, alreadyApproved: true })
  await assert.rejects(target({ ...approval, hash: secret() }), /Invalid recovery state/)
  assert.partialDeepStrictEqual(await target({ action: 'status' }), {
    pending: 0,
    paused: false,
    installed: true,
  })
})

await test('developer inspection can run on a predecessor without keyword tables', async () => {
  await using pg = await sharedPostgres()
  const old = await pg.create()
  await migrate(old.urls.migrate, old.epoch, policy, { baseline: true })
  await connect(old.urls.migrate, requireKeywordIdle)
})
