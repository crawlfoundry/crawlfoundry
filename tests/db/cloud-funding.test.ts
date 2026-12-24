import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { policy } from '@crawlfoundry/core'
import { openDatabase } from '@crawlfoundry/database'
import { seed } from '@crawlfoundry/database/testing'
import { sharedPostgres } from '../../tools/shared-postgres.ts'
import { moduleQuery } from '../../packages/core/src/modules.ts'
import { cloudBank } from '../cloud-funding.ts'

const accountId = randomUUID()
const priceVersion = 2
const terms = { accountId, priceVersion }
const permissions = [
  'SELECT * FROM billing.cloud_approval',
  'SELECT * FROM billing.cloud_entry',
  'SELECT billing.approve_cloud(NULL)',
  'SELECT billing.credit_cloud(NULL,NULL)',
  'SELECT billing.cloud_order_enabled(NULL)',
  'SELECT billing.post_settlement(NULL,NULL,NULL,NULL,NULL)',
  'SELECT billing.post_paid_return(NULL,NULL,NULL)',
  'SELECT billing.journal_bank_entry(NULL,NULL)',
]

// The provider integration owns admission. This fixture starts at the
// original held amount so no supplier or transport participates here.
async function heldOrder(
  db: Client,
  epoch: string,
  organization: string,
  workspace: string,
  actor: string,
  bankId: string,
) {
  const at = Date.now()
  const held = randomUUID()
  const card = { channel: 'cloud', simulated: false, priceVersion }
  const order = {
    id: randomUUID(),
    actor,
    organization_id: organization,
    workspace_id: workspace,
    epoch,
    accepted_at: at,
    created_at: at,
    price_version: priceVersion,
    price: 400,
    plan: {
      quote: { ...card, kind: 'metrics', maximumCents: 400 },
      rates: { ...card, accountId, validUntil: at + 3600000 },
    },
  }
  // The guard finds no stored order here. purchase-guard.test.ts covers it.
  await db.query('ALTER TABLE billing.ledger_event DISABLE TRIGGER purchase_reservation')
  await db.query('BEGIN')
  await db.query(
    "SELECT billing.record_event($1,$2,'reserve',NULL,400,$3,person=>$4,version=>$5,origin=>'keyword',ref=>$6)",
    [organization, held, at, actor, priceVersion, order.id],
  )
  await db.query(
    "SELECT billing.post($1,$2,ledger_id,'available','reserved',400) FROM billing.cloud_entry WHERE bank_id=$3",
    [organization, held, bankId],
  )
  await db.query('SELECT billing.adjust_wallet($1,0,400)', [organization])
  await db.query('COMMIT')
  await db.query('ALTER TABLE billing.ledger_event ENABLE TRIGGER purchase_reservation')
  const enabled = async (override: object = {}) =>
    (
      await db.query<{ ok: boolean }>(
        'SELECT billing.cloud_order_enabled(jsonb_populate_record(NULL::jobs.keyword_order,$1::jsonb)) AS ok',
        [{ ...order, ...override }],
      )
    ).rows[0]!.ok
  const settle = (capture: number, stamp: number, override: object = {}) =>
    db.query(
      'SELECT billing.keyword_settle(jsonb_populate_record(NULL::jobs.keyword_order,$1::jsonb),$2,$3)',
      [{ ...order, ...override }, capture, stamp],
    )
  return { enabled, settle }
}
function line({
  kind,
  reference,
  grossCents,
  feeCents,
  bookedAtMs,
}: {
  kind: string
  reference: string
  grossCents: number
  feeCents: number
  bookedAtMs: number
}) {
  return { kind, reference, grossCents, feeCents, bookedAtMs }
}

await test('hosted Cloud credits only fresh approved bank payments, keeps one book, freezes disputes and reconciles returns', async () => {
  await using pg = await sharedPostgres()
  const { urls, epoch } = await pg.live('cloud')
  const { owner, org, a, foreignOrg } = await seed(urls.migrate, epoch)
  const db = new Client({ connectionString: urls.migrate })
  await db.connect()
  await using resources = new AsyncDisposableStack()
  resources.defer(() => db.end())
  const app = await openDatabase({
    url: urls.app,
    role: 'app',
    policy,
    epoch,
    serviceMode: 'cloud',
    onError(err) {
      throw err
    },
  })
  resources.defer(() => app.close())
  const bank = cloudBank(urls.migrate, { organization: org, workspace: a, epoch, ...terms })
  const enabled = (account: string = accountId, version = priceVersion, team: string = org) =>
    moduleQuery('keywords', app, owner, a, z.boolean(), async (tx) => {
      const result = await tx.execute(
        sql`SELECT billing.cloud_enabled(${team},${account},${version}) AS enabled`,
      )
      return z.boolean().parse(result.rows[0]?.enabled)
    })
  const wallet = async () =>
    (
      await db.query<{ balance: number; reserved: number; debt: number; qualified: number }>(
        `SELECT balance,reserved,(billing.reconciliation($1,$2)->>'debtCents')::integer AS debt,
    billing.qualified_paid_cents($1,$2)::integer AS qualified FROM billing.wallet WHERE organization_id=$1`,
        [org, Date.now()],
      )
    ).rows[0]
  await assert.rejects(bank.approve())
  await db.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  for (const url of [urls.app, urls.worker]) {
    const client = new Client({ connectionString: url })
    await client.connect()
    try {
      for (const statement of permissions)
        await assert.rejects(client.query(statement), { code: '42501' })
      if (url === urls.worker)
        await assert.rejects(client.query('SELECT billing.cloud_enabled(NULL,NULL,NULL)'), {
          code: '42501',
        })
    } finally {
      await client.end()
    }
  }
  assert.equal(await enabled(), false)
  await assert.rejects(bank.approve({}, { email: 'guest@studio.example' }))
  await assert.rejects(bank.approve({ expiresAtMs: Date.now() - 1 }))
  await assert.rejects(bank.approve({ taxHash: bank.approval.legalHash }))
  await assert.rejects(bank.approve({ epoch: randomUUID() }))
  await assert.rejects(bank.credit())
  const stale = bank.payment()
  await bank.record(stale)
  await bank.approve()
  await bank.approve()
  await assert.rejects(bank.approve({ accountId: randomUUID() }))
  await assert.rejects(bank.approve({ id: randomUUID() }))
  await assert.rejects(bank.credit(stale))
  const old = bank.payment()
  await bank.record(old)
  await assert.rejects(bank.credit(old))
  assert.deepEqual(await wallet(), { balance: 0, reserved: 0, debt: 0, qualified: 0 })
  const payment = bank.payment()
  await assert.rejects(bank.credit({ ...payment, bookedAtMs: 1 }))
  await assert.rejects(bank.credit({ ...payment, accountHash: 'f'.repeat(64) }))
  await assert.rejects(bank.credit({ ...payment, taxVersion: 'unapproved' }))
  await assert.rejects(bank.credit(payment, { grant: randomUUID() }))
  const entries = await Promise.all([bank.credit(payment), bank.credit(payment)])
  assert.deepEqual(entries.map((row) => ('status' in row ? row.status : null)).sort(), [
    'credited',
    'same',
  ])
  const duplicate = randomUUID()
  await assert.rejects(bank.credit({ ...payment, id: duplicate, paymentId: duplicate }))
  await assert.rejects(bank.credit({ ...payment, feeCents: 20 }))
  assert.equal(await enabled(), true)
  assert.equal(await enabled(randomUUID()), false)
  assert.equal(await enabled(accountId, 3), false)
  assert.equal(await enabled(accountId, priceVersion, foreignOrg), false)
  await db.query('UPDATE app.installation SET operator_id=NULL')
  assert.equal(await enabled(), false)
  await db.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 0, debt: 0, qualified: 1000 })
  const change = () => ({
    ...payment,
    id: randomUUID(),
    reference: randomUUID(),
    bookedAtMs: Date.now(),
    netCents: 500,
    grossCents: 595,
    taxCents: 95,
    feeCents: 0,
  })
  const hold = { ...change(), kind: 'hold', basis: 'voluntary' }
  await bank.record(hold)
  assert.equal(await enabled(), false)
  const refund = {
    ...change(),
    kind: 'refund',
    basis: 'voluntary',
    cumulativeGrossCents: 595,
    linked: hold.id,
  }
  await assert.rejects(bank.record({ ...refund, linked: null }))
  await bank.record(refund)
  await bank.record(refund)
  assert.deepEqual(await wallet(), { balance: 500, reserved: 0, debt: 0, qualified: 500 })
  assert.equal(await enabled(), true)
  const order = await heldOrder(db, epoch, org, a, owner.subject, payment.id)
  assert.equal(await order.enabled(), true)
  assert.equal(await order.enabled({ actor: randomUUID() }), false)
  assert.equal(await order.enabled({ price: 200 }), false)
  assert.equal(await order.enabled({ organization_id: foreignOrg }), false)
  const loss = { ...change(), kind: 'chargeback', basis: 'dispute', cumulativeGrossCents: 1190 }
  await bank.record(loss)
  assert.deepEqual(await wallet(), { balance: 400, reserved: 400, debt: 400, qualified: 0 })
  assert.equal(await enabled(), false)
  assert.equal(await order.enabled(), false)
  await bank.revoke()
  assert.equal(await enabled(), false)
  await assert.rejects(bank.credit(payment))
  const settledAt = Date.now()
  await assert.rejects(order.settle(300, settledAt, { actor: randomUUID() }))
  await order.settle(300, settledAt)
  await order.settle(300, settledAt)
  await assert.rejects(order.settle(301, settledAt))
  assert.deepEqual(await wallet(), { balance: 0, reserved: 0, debt: 300, qualified: 0 })
  const period = {
    fromMs: stale.bookedAtMs,
    untilMs: Date.now() + 1,
    openingCents: 0,
    closingCents: (1190 - 23) * 3 - 1190,
    entries: [stale, old, payment, refund, loss].map(line),
  }
  const outstanding = await bank.statement(period)
  assert.equal(outstanding.debtCents, 300)
  assert.equal(outstanding.matched, true)
  const restored = { ...change(), kind: 'reinstate', basis: 'dispute', linked: loss.id }
  await bank.record(restored)
  assert.deepEqual(await wallet(), { balance: 200, reserved: 0, debt: 0, qualified: 500 })
  assert.equal(await enabled(), false)
  const report = await bank.statement({
    fromMs: stale.bookedAtMs,
    untilMs: Date.now() + 1,
    openingCents: 0,
    closingCents: (1190 - 23) * 3 - 595,
    entries: [stale, old, payment, refund, loss, restored].map(line),
  })
  assert.deepEqual(report.findings, [])
  assert.equal(report.matched, true)
  assert.equal(report.debtCents, 0)
  await assert.rejects(db.query('DELETE FROM billing.cloud_entry'))
  await assert.rejects(db.query('UPDATE billing.cloud_approval SET revoked_at=NULL'))
  await assert.rejects(db.query('SELECT billing.lock_book($1)', [org]), { code: '42501' })
})

await test('a self-hosted installation cannot activate Cloud funding even with the active operator', async () => {
  await using pg = await sharedPostgres()
  const { urls, epoch } = await pg.live()
  const { owner, org, a } = await seed(urls.migrate, epoch)
  const db = new Client({ connectionString: urls.migrate })
  await db.connect()
  try {
    await db.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
    await assert.rejects(
      cloudBank(urls.migrate, { organization: org, workspace: a, epoch, ...terms }).approve(),
      { code: '42501' },
    )
  } finally {
    await db.end()
  }
})
