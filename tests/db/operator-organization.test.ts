// What the operator sees about one organization and one refund, read from the real books.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { operatorBoardService } from '@crawlfoundry/core/operator-board'
import { operatorUserService } from '@crawlfoundry/core/operator-users'
import { setup } from '../setup.ts'
import { preparePayments } from './payment-setup.ts'
import { inCloud } from './signup-fixture.ts'

await test('an organization shows its owner, the origin of its credit and its linked installations', async () => {
  await using t = await setup({ price: 100 })
  const { owner, editor, other, org, foreignOrg } = t.fixture
  await t.admin.query(
    `WITH operator AS (UPDATE app.installation SET operator_id=$1)
     UPDATE auth."user" SET "twoFactorEnabled"=true WHERE id=$1`,
    [owner.subject],
  )
  await using cloud = await inCloud(t)
  const board = operatorBoardService(cloud.system.app)
  const read = (team = org) => board.organization(owner, team)
  for (const actor of [editor, other])
    await assert.rejects(board.organization(actor, org), { code: 'forbidden' })

  const { rows } = await t.admin.query<{ email: string }>('SELECT email FROM auth."user" WHERE id=$1', [
    owner.subject,
  ])
  const before = await read()
  assert.equal(before.ownerEmail, rows[0]!.email)
  // The seed writes no journal, so the day stays open instead of being guessed.
  assert.equal(before.createdAt, null)
  assert.deepEqual(before.links, [])
  await t.admin.query(
    `INSERT INTO app.organization_event(organization_id,at,action,actor,subject,target)
     VALUES($1::uuid,5000,'created',$2,$1::text,'Studio'),($1::uuid,4000,'addSite',$2,$1::text,'Studio')`,
    [org, owner.subject],
  )
  assert.equal((await read()).createdAt, 5000)

  // Goodwill of the operator, a starting balance and money that a run holds.
  const users = operatorUserService(cloud.system.app, 'https://seo.example')
  await users.credit(owner, org, { requestId: randomUUID(), cents: 150, reason: 'Ausfall' })
  await t.admin.query("SELECT set_config('cf.epoch',$1,false)", [t.epoch])
  const now = Date.now()
  const start = randomUUID()
  await t.admin.query('SELECT billing.grant_payment_gift($1,$2,$2,$3,500,$4,NULL,1)', [
    org,
    start,
    owner.subject,
    now,
  ])
  await t.admin.query(
    `INSERT INTO billing.welcome_claim(beneficiary,organization_id,at,qualify_until,first_grant)
     VALUES($1,$2,$3,$4,$5)`,
    [owner.subject, org, now, now + 86400000, start],
  )
  const given = await read()
  assert.ok(before.origins && given.origins)
  assert.deepEqual(given.origins.paid, before.origins.paid)
  assert.deepEqual(given.origins.start, { leftCents: 500, usableCents: 500 })
  assert.deepEqual(given.origins.goodwill, { leftCents: 150, usableCents: 150 })
  assert.equal(given.availableCents, before.availableCents + 650)
  await t.admin.query("SELECT billing.wallet_reserve($1,'audit',$2,$3,100,100,1,$4)", [
    org,
    randomUUID(),
    owner.subject,
    now,
  ])
  const held = await read()
  assert.ok(held.origins)
  const sum = (key: 'leftCents' | 'usableCents') =>
    Object.values(held.origins!).reduce((total, part) => total + part[key], 0)
  assert.deepEqual(
    [sum('leftCents'), sum('usableCents')],
    [given.balanceCents, given.availableCents - 100],
  )
  assert.equal(held.availableCents, sum('usableCents'))

  // A link counts what its limit counts: charged, or the maximum while a purchase is open.
  const link = randomUUID()
  await t.admin.query(
    `INSERT INTO billing.connect_grant(id,side,organization_id,approver,incarnation,epoch,installation,
       key_hash,price_version,issued_at,redeemed_at,term,monthly_limit,label,origin,peer_epoch,seen_at)
     SELECT $1,'cloud',m.organization_id,m.user_id,m.incarnation,$2,gen_random_uuid(),repeat('a',64),2,
       1,2,2,500,'Büro','https://seo.example',gen_random_uuid(),$5
     FROM app.membership m WHERE m.organization_id=$3 AND m.user_id=$4`,
    [link, t.epoch, org, owner.subject, now],
  )
  await t.admin.query(
    `INSERT INTO billing.connect_sale(id,grant_id,operation_id,fingerprint,maximum,exposure,sent_at,state,
       settled_at,charged,receipt)
     SELECT gen_random_uuid(),$1,gen_random_uuid(),repeat('b',64),v.maximum,10,v.at,v.state,v.settled,v.charged,v.receipt
     FROM (VALUES (40,$2::bigint,'sent',NULL::bigint,NULL::int,NULL::jsonb),
       (90,$2,'completed',$2::bigint,30,'{}'),(70,$2-3456000000,'completed',$2,70,'{}')) v(maximum,at,state,settled,charged,receipt)`,
    [link, now],
  )
  assert.deepEqual((await read()).links, [
    {
      ...{ id: link, name: 'Büro', host: 'seo.example', since: 2, seenAt: now },
      ...{ monthCents: 70, monthlyCents: 500, dailyCents: null, paused: false },
    },
  ])
  const foreign = await read(foreignOrg)
  assert.deepEqual(foreign.links, [])
  assert.equal(foreign.origins?.start.leftCents, 0)
  assert.notEqual(foreign.ownerEmail, before.ownerEmail)

  // Without a matching book nothing is claimed about the origin.
  await t.admin.query('UPDATE billing.wallet SET balance=balance+1 WHERE organization_id=$1', [org])
  assert.equal((await read()).origins, null)
})

await test('a refund waits since its request and the held amount is no longer usable', async () => {
  await using t = await setup({}, { own: true })
  await using x = await preparePayments(t)
  const stripe = { id: randomUUID(), provider: 'stripe', reference: 'acct_refund' }
  await x.save(stripe.id, 0, 'stripe', 'test', stripe.reference, 'operator')
  await x.enable(stripe.id)
  const id = await x.order(stripe.id, 1000, true)
  assert.equal(await x.purchase(stripe, id, { net: 1000, tax: 190 }).pay(), 'applied')
  const board = operatorBoardService(t.app)
  const paid = (await board.organization(x.other, x.org)).origins!.paid
  const from = Date.now()
  assert.equal(await x.run(t.app, await x.signed(x.owner), 'request_refund', x.org, id, 1, 300), 'ok')
  const { refunds } = (await x.run(t.app, x.other, 'operator_payments')) as {
    refunds: { id: string; requestedAt: number }[]
  }
  assert.equal(refunds.length, 1)
  assert.equal(refunds[0]!.id, id)
  assert.ok(refunds[0]!.requestedAt >= from - 5 && refunds[0]!.requestedAt <= Date.now() + 5)
  await assert.rejects(x.run(t.app, x.owner, 'operator_payments'))
  const after = await board.organization(x.other, x.org)
  assert.deepEqual(after.origins?.paid, {
    leftCents: paid.leftCents,
    usableCents: paid.usableCents - 300,
  })
  assert.equal(after.availableCents, after.balanceCents - after.reservedCents - 300)
})
