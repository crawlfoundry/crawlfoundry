// Refunds ordered before the providers recorded their rounds. Nobody noted the answers, so
// each of them counts as unknown and nobody may pay a second time.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { beforeMigration } from './before-migration.ts'

async function setup(resources: AsyncDisposableStack, migration: string) {
  const { db, f, epoch, upgrade } = await beforeMigration(resources, migration)
  const now = Date.now()
  const asked = now - 5 * 3_600_000
  const accounts = { stripe: randomUUID(), polar: randomUUID() }
  for (const [provider, id] of Object.entries(accounts))
    await db.query(
      `INSERT INTO billing.payment_account(id,epoch,provider,mode,reference,seller,version,created_at,updated_at,hook)
       VALUES ($1,$2,$3,'test',$3,$4,1,$5,$5,gen_random_uuid())`,
      [id, epoch, provider, provider === 'stripe' ? 'operator' : 'polar', now],
    )
  type Row = { attempts: number; outcome?: string; approvedAt: number | null; gone?: boolean }
  async function refund(provider: 'stripe' | 'polar', row: Row) {
    const [id, hold] = [randomUUID(), randomUUID()]
    await db.query(
      `INSERT INTO billing.checkout(id,organization_id,beneficiary,epoch,request_id,provider,mode,account,currency,price_version,
        tax_version,net,tax,gross,created_at,expires_at,payment_id,paid_at,refund_hold,refund_cents,account_id,seller,session,
        business_at,refund_approved_at)
       VALUES ($1::uuid,$2,$3,$4,$1::uuid,$5,'test',$5,'EUR',1,'de-19',1000,190,1190,$6::bigint-1000,$6,'pi_'||$1::uuid,$6::bigint-500,$7,$11,$8,
        $9,'cs_'||$1::uuid,$6,$10)`,
      [
        id,
        f.org,
        f.owner.subject,
        epoch,
        provider,
        asked,
        row.gone ? null : hold,
        accounts[provider],
        provider === 'stripe' ? 'operator' : 'polar',
        row.approvedAt,
        row.gone ? 0 : 500,
      ],
    )
    await db.query(
      `INSERT INTO billing.payment_delivery(id,account_id,delivery_key,kind,object,digest,received_at,attempts,due_at,done_at,outcome)
       VALUES (gen_random_uuid(),$1,'refund:'||$2,'refund',$3,repeat('a',64),$4,$5,$4,$6,$7)`,
      [
        accounts[provider],
        hold,
        id,
        asked,
        row.attempts,
        row.outcome ? asked + 1 : null,
        row.outcome ?? null,
      ],
    )
    return id
  }
  async function receipt(booked: string) {
    await db.query(
      `INSERT INTO billing.checkout_event(id,provider,mode,account,event_key,checkout_id,digest,receipt,received_at,processed_at,status)
       SELECT gen_random_uuid(),c.provider,c.mode,c.account,'refund:done',c.id,repeat('b',64),
         jsonb_build_object('action','refund','refundId',substr(d.delivery_key,8)),d.received_at,d.received_at,'applied'
       FROM billing.payment_delivery d JOIN billing.checkout c ON c.id=d.object::uuid WHERE d.object=$1`,
      [booked],
    )
  }
  return { db, now, asked, refund, receipt, upgrade }
}

await test('a refund ordered before the upgrade is looked for again, everything else stays', async () => {
  await using resources = new AsyncDisposableStack()
  const { db, now, asked, refund, receipt, upgrade } = await setup(resources, 'stripe_refund_rounds.sql')
  const given = { attempts: 8, outcome: 'failed', approvedAt: null }
  const running = await refund('stripe', { attempts: 2, approvedAt: asked })
  const failed = await refund('stripe', given)
  // Approved a second time and not tried since. The first approval may have paid.
  const again = await refund('stripe', { attempts: 0, approvedAt: asked + 60_000 })
  // A dispute or the operator has taken the request back after it was sent.
  const gone = await refund('stripe', { attempts: 3, outcome: 'ignored', approvedAt: null, gone: true })
  // Accepted by Stripe and still pending there, so nothing is booked yet.
  const pending = await refund('stripe', { attempts: 1, outcome: 'applied', approvedAt: asked })
  const fresh = await refund('stripe', { attempts: 0, approvedAt: asked })
  const polar = await refund('polar', given)
  const untouchedPolar = await refund('polar', { attempts: 0, approvedAt: asked })
  const renewed = await refund('polar', { attempts: 0, approvedAt: asked + 60_000 })
  const booked = await refund('polar', { attempts: 1, outcome: 'applied', approvedAt: null, gone: true })
  await receipt(booked)
  const multiple = await refund('polar', { attempts: 0, approvedAt: asked })
  await db.query(
    `INSERT INTO billing.payment_delivery(id,account_id,delivery_key,kind,object,digest,received_at,attempts,due_at,done_at,outcome)
     SELECT gen_random_uuid(),account_id,'refund:'||gen_random_uuid(),'refund',object,digest,received_at-1000,1,
       due_at,received_at-100,'failed' FROM billing.payment_delivery WHERE object=$1`,
    [multiple],
  )
  await db.query('COMMIT')
  await upgrade('all')

  const { rows } = await db.query<Record<string, unknown>>(
    `SELECT c.id,d.refund_state,d.refund_round,d.outcome,d.done_at IS NULL AS open,c.refund_approved_at IS NOT NULL AS approved,
      d.refund_first_at<=d.refund_last_at-82800000 AS only_read,d.refund_last_at>=$1 AS late,c.version
     FROM billing.checkout c JOIN billing.payment_delivery d ON d.object=c.id::text`,
    [now],
  )
  const row = (id: string) => rows.find((r) => r.id === id)
  const unknown = {
    refund_state: 'sent',
    refund_round: 0,
    outcome: null,
    open: true,
    approved: true,
    only_read: true,
    late: true,
  }
  assert.deepEqual(row(running), { id: running, ...unknown, version: 0 })
  // Not sent again, because the operator may have paid by hand in the meantime.
  assert.deepEqual(row(failed), { id: failed, ...unknown, approved: false, version: 0 })
  assert.deepEqual(row(gone), { id: gone, ...unknown, approved: false, version: 0 })
  assert.deepEqual(row(pending), { id: pending, ...unknown, version: 0 })
  assert.deepEqual(row(again), { id: again, ...unknown, version: 0 })
  const untouched = { refund_state: null, refund_round: 0, only_read: null, late: null, version: 0 }
  assert.deepEqual(row(fresh), { id: fresh, ...untouched, outcome: null, open: true, approved: true })
  const lookup = { ...unknown, only_read: false, version: 0 }
  assert.deepEqual(row(polar), { id: polar, ...lookup, approved: false })
  assert.deepEqual(row(renewed), { id: renewed, ...lookup })
  assert.deepEqual(row(untouchedPolar), {
    id: untouchedPolar,
    ...untouched,
    outcome: null,
    open: true,
    approved: true,
  })
  assert.deepEqual(row(booked), {
    id: booked,
    ...untouched,
    outcome: 'applied',
    open: false,
    approved: false,
  })
  assert.deepEqual(
    rows.filter((r) => r.id === multiple),
    Array.from({ length: 2 }, () => ({ id: multiple, ...lookup })),
  )
})

await test('an applied delivery without its own receipt is reopened for reading only', async () => {
  await using resources = new AsyncDisposableStack()
  const { db, asked, refund, receipt, upgrade } = await setup(resources, 'polar_refund_rounds.sql')
  const cases = []
  for (const provider of ['polar', 'stripe'] as const) {
    const row = { attempts: 1, outcome: 'applied', approvedAt: asked }
    const waiting = await refund(provider, row)
    const booked = await refund(provider, { ...row, approvedAt: null, gone: true })
    await receipt(booked)
    if (provider === 'stripe')
      await db.query(
        `UPDATE billing.payment_delivery SET refund_state='sent',refund_sends=1,
          refund_first_at=received_at,refund_last_at=received_at WHERE object IN ($1,$2)`,
        [waiting, booked],
      )
    cases.push({ waiting, booked })
  }
  await db.query('COMMIT')
  await upgrade('next')
  const { rows } = await db.query<Record<string, unknown>>(
    `SELECT object,refund_seen,refund_state,outcome,done_at IS NULL AS open
     FROM billing.payment_delivery WHERE kind='refund'`,
  )
  for (const { waiting, booked } of cases) {
    assert.deepEqual(
      rows.find((r) => r.object === waiting),
      {
        object: waiting,
        refund_seen: true,
        refund_state: 'sent',
        outcome: null,
        open: true,
      },
    )
    assert.partialDeepStrictEqual(
      rows.find((r) => r.object === booked),
      {
        refund_seen: false,
        outcome: 'applied',
        open: false,
      },
    )
  }
})
