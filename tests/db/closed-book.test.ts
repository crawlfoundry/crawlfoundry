import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { organizationService } from '@crawlfoundry/core'
import { operatorUserService } from '@crawlfoundry/core/operator-users'
import { organizations } from '@crawlfoundry/database'
import { welcomeGifts } from '@crawlfoundry/database/testing'
import { setup, type TestSystem } from '../setup.ts'

// A test database always counts as open. The shared answer is replaced here, the same as
// a paused installation or a revoked approval, so that nothing in front of it refuses first.
async function closeBook(t: TestSystem) {
  const { rows } = await t.admin.query<{ def: string }>(
    "SELECT pg_get_functiondef('billing.book_open(uuid)'::regprocedure) AS def",
  )
  await t.admin.query(
    'CREATE OR REPLACE FUNCTION billing.book_open(team uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT false $$',
  )
  return () => t.admin.query(rows[0]!.def)
}
async function prepare(t: TestSystem) {
  const { org, owner } = t.fixture
  const info = await t.app.read(owner, (tx) => organizations.info(tx, org))
  assert.ok(info)
  const who = { ...owner, expectedAccess: info.accessRevision }
  const gifts = welcomeGifts(t.admin, t.app)
  await gifts.configure(5000, 2000, 3000, true)
  const challenge = await gifts.review(org, who.subject, 'allow')
  const claim = () => gifts.claim(who, org, challenge, true)
  const balance = async () => {
    const { rows } = await t.admin.query<{
      s: { matched: boolean; balanceCents: number; availableCents: number }
    }>('SELECT billing.reconciliation($1,(extract(epoch FROM clock_timestamp())*1000)::bigint) AS s', [
      org,
    ])
    assert.equal(rows[0]!.s.matched, true)
    return rows[0]!.s
  }
  return { org, who, claim, balance }
}

await test('a closed book books no new credit of ours: neither the first welcome gift nor one from the operator', async () => {
  await using t = await setup()
  const { org, who, claim, balance } = await prepare(t)
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [who.subject])
  const service = operatorUserService(t.app, 'https://seo.example')
  const credit = { requestId: randomUUID(), cents: 700, reason: 'Kulanz' }
  const gift = () =>
    t.admin.query(
      'SELECT billing.grant_gift($1,gen_random_uuid(),gen_random_uuid(),$2,500,$3::bigint,$3::bigint+86400000)',
      [org, who.subject, Date.now()],
    )
  const start = (await balance()).balanceCents

  const open = await closeBook(t)
  await assert.rejects(claim(), { code: 'forbidden' })
  await assert.rejects(service.credit(who, org, credit), { code: 'forbidden' })
  await assert.rejects(gift(), { code: '42501' })
  assert.equal((await balance()).balanceCents, start)
  const { rowCount } = await t.admin.query("SELECT FROM app.operator_event WHERE action='credit'")
  assert.equal(rowCount, 0)

  // Only the closed book was in the way.
  await open()
  assert.equal(await claim(), 'claimed')
  await service.credit(who, org, credit)
  assert.equal((await balance()).balanceCents, start + 500 + 700)
})

await test('the second welcome gift comes with its payment through a closed book and never holds the payment up', async () => {
  await using t = await setup()
  const { org, who, claim, balance } = await prepare(t)
  await t.admin.query("SELECT set_config('cf.epoch',$1,false)", [t.epoch])
  assert.equal(await claim(), 'claimed')
  const service = organizationService(t.app, randomBytes(32), randomBytes(32))
  const { packs } = await service.checkoutBook(who, org, 1)
  const pack = packs[0]!
  assert.equal(pack.netCents, 1000)
  const order = () =>
    service.checkoutAction(who, org, {
      action: 'create',
      requestId: randomUUID(),
      pack,
      confirmed: true,
    })
  // Ordering needs an open book, so the receipt is handed to the shared posting itself.
  const pay = async (id: string) => {
    const event = randomUUID()
    await t.admin.query(
      `INSERT INTO billing.checkout_event(id,provider,mode,account,event_key,checkout_id,digest,receipt,received_at,status)
       SELECT $1::uuid,'sample','test','sample-eu',$1::text,c.id,repeat('a',64),jsonb_build_object('action','pay',
         'paymentId','pay-'||c.id,'occurredAt',c.created_at,'pack',billing.checkout_pack(c),'refundId',NULL,
         'refundedGrossCents',0,'feeCents',0),c.created_at,'waiting' FROM billing.checkout c WHERE c.id=$2`,
      [event, id],
    )
    const { rows } = await t.admin.query<{ outcome: string }>(
      `SELECT billing.apply_checkout_event(v,(extract(epoch FROM clock_timestamp())*1000)::bigint) AS outcome
       FROM billing.checkout_event v WHERE v.id=$1`,
      [event],
    )
    return rows[0]!.outcome
  }
  const bonus = async () =>
    (
      await t.admin.query<{ checkout: string | null }>(
        'SELECT checkout_id AS checkout FROM billing.welcome_claim WHERE beneficiary=$1',
        [who.subject],
      )
    ).rows[0]!.checkout
  const orders = [await order(), await order()]
  const start = (await balance()).balanceCents
  await closeBook(t)

  const { rows } = await t.admin.query<{ def: string }>(
    "SELECT pg_get_functiondef('billing.grant_payment_gift(uuid,uuid,uuid,text,integer,bigint,bigint,integer)'::regprocedure) AS def",
  )
  await t.admin.query(
    `CREATE OR REPLACE FUNCTION billing.grant_payment_gift(team uuid,op uuid,tranche uuid,beneficiary text,cents integer,
     at_ms bigint,expires_at bigint,price_version integer) RETURNS uuid LANGUAGE plpgsql AS $$ BEGIN RAISE insufficient_privilege; END $$`,
  )
  assert.equal(await pay(orders[0]!.id), 'applied')
  assert.equal((await balance()).balanceCents, start + 1000)
  assert.equal(await bonus(), null)

  await t.admin.query(rows[0]!.def)
  assert.equal(await pay(orders[1]!.id), 'applied')
  const end = await balance()
  assert.equal(end.balanceCents, start + 2000 + 500)
  assert.equal(await bonus(), orders[1]!.id)
  // Booked is not spendable: that waits until the book is open again.
  assert.equal(end.availableCents, 0)
})
