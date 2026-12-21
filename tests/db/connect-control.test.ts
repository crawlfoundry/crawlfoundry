import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { ConnectReply } from '@crawlfoundry/contracts/connect'
import { policy } from '@crawlfoundry/core'
import { fund, installation } from '../connect-installation.ts'
import { setup } from '../setup.ts'

const controls = [
  'connect_control',
  'connect_control_checked',
  'connect_control_once',
  'connect_control_test',
  'connect_delivery_control',
  'connect_grant_control',
]

for (const simulated of [true, false]) {
  const service = simulated ? 'keyword-metrics-test' : 'keyword-metrics'
  await test(`Connect ${service} keeps one privileged entry and preserves receipts after revocation`, async () => {
    await using resources = new AsyncDisposableStack()
    const target = simulated
      ? resources.use(await setup())
      : await installation(resources, 'connect-cloud')
    const { epoch, urls, fixture } = target
    const db = 'sql' in target ? target.sql : target.admin
    const app = new Client({ connectionString: urls.app })
    await app.connect()
    resources.defer(() => app.end())
    for (const client of [db, app]) {
      await client.query("SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',$2,false)", [
        epoch,
        policy,
      ])
    }
    const roles = await db.query(
      `
      SELECT proname,prosecdef,has_function_privilege('cf_app',oid,'EXECUTE') AS app,
        has_function_privilege('cf_worker',oid,'EXECUTE') AS worker,
        has_function_privilege('cf_auth',oid,'EXECUTE') AS auth
      FROM pg_proc WHERE pronamespace='billing'::regnamespace AND proname=ANY($1) ORDER BY proname
    `,
      [controls],
    )
    assert.deepEqual(
      roles.rows,
      controls.map((proname) => ({
        proname,
        prosecdef: proname === 'connect_control',
        app: proname === 'connect_control',
        worker: false,
        auth: false,
      })),
    )

    const now = Date.now()
    const agreement = randomUUID()
    const terms = {
      id: randomUUID(),
      installation: randomUUID(),
      keyHash: 'e'.repeat(64),
      issuedAt: now,
      expiresAt: now + 3600000,
      service,
      priceVersion: simulated ? 1 : 2,
      dailyLimit: 500,
    }
    await db.query(
      `
      INSERT INTO billing.connect_grant(id,side,organization_id,approver,incarnation,epoch,
        installation,key_hash,price_version,daily_limit,issued_at,expires_at,agreement_id,account_hash,agreement_until)
      SELECT $1,'cloud',organization_id,user_id,incarnation,$2,$3,$4,$5,500,$6,$7,$8,$9,$10
      FROM app.membership WHERE organization_id=$11 AND user_id=$12
    `,
      [
        terms.id,
        epoch,
        terms.installation,
        terms.keyHash,
        terms.priceVersion,
        now,
        terms.expiresAt,
        simulated ? null : agreement,
        simulated ? null : 'd'.repeat(64),
        simulated ? null : terms.expiresAt,
        fixture.org,
        fixture.owner.subject,
      ],
    )
    const call = async (command: unknown, key = terms.keyHash) => {
      const result = await app.query<{ reply: unknown }>(
        'SELECT billing.connect_control($1,$2,$3,$4) AS reply',
        [terms.id, terms.installation, key, JSON.stringify(command)],
      )
      return ConnectReply.parse(result.rows[0]?.reply)
    }

    const denied = { code: '42501' }
    const redeem = { action: 'redeem', terms }
    const approved = { kind: 'approved', terms }
    await assert.rejects(call({}), denied)
    await assert.rejects(call(redeem, '0'.repeat(64)), denied)
    await assert.rejects(call({ action: 'redeem', terms: { ...terms, dailyLimit: 501 } }), denied)
    await assert.rejects(call({ action: 'balance' }), denied)
    assert.deepEqual(await call(redeem), approved)
    const stamp = () => db.query('SELECT redeemed_at FROM billing.connect_grant WHERE id=$1', [terms.id])
    const original = await stamp()
    assert.deepEqual(await call(redeem), approved)
    assert.deepEqual((await stamp()).rows, original.rows)
    await assert.rejects(call({ action: 'status', operation: 'invalid' }), { code: '22P02' })

    const rotation = { action: 'rotate', next: 'f'.repeat(64) }
    if ('sql' in target) {
      await assert.rejects(call(rotation), denied)
    } else {
      assert.deepEqual(await call(rotation), {
        kind: 'approved',
        terms: { ...terms, keyHash: rotation.next },
      })
      await assert.rejects(call(redeem), denied)
      assert.deepEqual(await call({ action: 'rotate', next: terms.keyHash }, rotation.next), approved)
    }

    const receipt = {
      saleId: randomUUID(),
      grantId: terms.id,
      operation: randomUUID(),
      fingerprint: '7'.repeat(64),
      settledAt: now,
      chargedCents: 7,
      state: 'completed',
      costUsd: '0.01',
    }
    await db.query(
      `
      INSERT INTO billing.connect_sale(id,grant_id,operation_id,fingerprint,maximum,exposure,sent_at,settled_at,charged,state,receipt,result)
      VALUES ($1,$2,$3,$4,14,10,$5,$5,7,'completed',$6,'[null]')
    `,
      [receipt.saleId, terms.id, receipt.operation, receipt.fingerprint, now, receipt],
    )
    const status = { action: 'status', operation: receipt.operation }
    const hidden = { kind: 'settled', receipt, values: null }
    if ('sql' in target) {
      assert.deepEqual(await call(status), hidden)
      const contract = await fund(db, target, terms.id, agreement)
      assert.deepEqual(await call({ action: 'balance' }), { kind: 'balance', availableCents: 100 })
      assert.deepEqual(await call(status), { ...hidden, values: [null] })
      await db.query('UPDATE billing.supplier_contract SET revoked_at=1 WHERE id=$1', [contract])
      assert.deepEqual(await call(status), hidden)
    } else {
      assert.deepEqual(await call(status), { ...hidden, values: [null] })
    }
    assert.deepEqual(await call({ action: 'revoke' }), { kind: 'revoked' })
    assert.deepEqual(await call(status), hidden)
    await assert.rejects(call(redeem), denied)
    await assert.rejects(call({ action: 'balance' }), denied)
  })
}
