// A pause stops new gifts only. What a payment, a refund or a dispute does to a gift is booked
// anyway, and a second gift that failed once is caught up by the daily check.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { PaymentStatus, PaymentView } from '@crawlfoundry/contracts/payments'
import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Client } from 'pg'
import { welcome, type Database } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { preparePayments } from './payment-setup.ts'
import { as, inCloud, sha } from './signup-fixture.ts'

await test('starting credit in a paused cloud', async (s) => {
  await using t = await setup()
  await using x = await preparePayments(t)
  await using cloud = await inCloud(t)
  const { app } = cloud.system
  const worker = await cloud.system.worker()
  await using resources = new AsyncDisposableStack()
  resources.defer(() => worker.close())
  await t.admin.query(
    'CREATE OR REPLACE FUNCTION billing.test_profile() RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT false $$',
  )
  await t.admin.query('UPDATE auth."user" SET "emailVerified"=true,"twoFactorEnabled"=(id=$1)', [
    x.other.subject,
  ])
  // Provider receipts reach the book in a pause too. The usual connection refuses all work then.
  const books = new Client({ connectionString: t.urls.worker })
  await books.connect()
  resources.defer(() => books.end())
  await books.query("SELECT set_config('cf.epoch',$1,false)", [t.epoch])
  const receipts: Database = {
    ...worker,
    process: (run) => drizzle({ client: books }).transaction(run),
  }
  x.use(app, receipts)

  const polar = { id: randomUUID(), provider: 'polar', reference: 'org_gift', mode: 'live' }
  const account = [polar.id, 0, 'polar', 'live', polar.reference, 'polar', 'sealed', '1234']
  assert.equal(
    await x.run(app, x.other, 'save_payment_account', ...account, 'sealed-hook', 'product'),
    'ok',
  )
  await x.run(app, x.other, 'record_payment_test', polar.id, 1, 'ok')
  assert.equal(await x.run(app, x.other, 'change_payment_account', polar.id, 1, 'enable'), 'ok')

  const campaign = (on: boolean) =>
    as(
      cloud.system,
      x.other,
      sql`SELECT billing.set_welcome(NULL::integer,5000,50000,${on},0,true) AS v`,
    )
  const claim = async (who: typeof x.owner, team: string) =>
    as(
      cloud.system,
      await x.signed(who, team as typeof x.org),
      sql`SELECT billing.start_welcome(${team},${sha(team)},false) AS v`,
    )
  const pause = (on: boolean) => t.admin.query('UPDATE app.installation SET paused=$1', [on])
  const buy = async (net: number, who: typeof x.owner, team: typeof x.org) => {
    const id = await x.order(polar.id, net, false, who, team)
    return { id, ...x.purchase(polar, id, { net, tax: Math.round(net * 0.19) }) }
  }
  const bonus = async (team: string) => {
    const { rows } = await t.admin.query<{ available: number; blocked: number; reversed: number }>(
      `SELECT f.available::int,f.blocked::int,f.reversed::int FROM billing.funding($1) f
       JOIN billing.welcome_claim w ON w.organization_id=$1 AND w.second_grant=f.grant_id`,
      [team],
    )
    return rows[0]
  }
  const gifts = async (team: string) =>
    (
      await t.admin.query("SELECT FROM billing.ledger_event WHERE kind='gift' AND organization_id=$1", [
        team,
      ])
    ).rowCount

  assert.equal(await campaign(true), 'done')
  assert.equal(await claim(x.owner, x.org), 'claimed')
  const owner = await x.signed(x.owner)
  const balance = async () => PaymentView.parse(await x.run(app, owner, 'payment_view', x.org, 1))
  await s.test(
    'each small top-up is paid credit, not progress towards a single qualifying payment',
    async () => {
      for (const paid of [500, 1000]) {
        assert.equal(await (await buy(500, x.owner, x.org)).pay(), 'applied')
        const view = await balance()
        assert.equal(view.availableCents, paid + 200)
        assert.deepEqual(view.credit?.sources, {
          paid: { balanceCents: paid, availableCents: paid },
          start: { balanceCents: 500, availableCents: 200 },
        })
        assert.ok(view.credit?.qualifyUntil)
        assert.equal(await bonus(x.org), undefined)
      }
      await assert.rejects(x.run(app, owner, 'payment_view', x.foreignOrg, 1))
    },
  )
  const before = Number(await gifts(x.org))
  const first = await buy(2000, x.owner, x.org)
  await pause(true)

  await s.test('no new gift', async () => {
    const { rows } = await t.admin.query<{ live: boolean; status: string }>(
      `SELECT billing.welcome_live() AS live,
       billing.welcome_budget((extract(epoch FROM clock_timestamp())*1000)::bigint)->>'status' AS status`,
    )
    assert.deepEqual(rows, [{ live: false, status: 'off' }])
    await assert.rejects(claim(x.other, x.foreignOrg))
    assert.equal(
      (await t.admin.query('SELECT FROM billing.welcome_claim WHERE beneficiary=$1', [x.other.subject]))
        .rowCount,
      0,
    )
  })
  await s.test('a payment brings the second gift', async () => {
    assert.equal(await first.pay(), 'applied')
    assert.deepEqual(await bonus(x.org), { available: 500, blocked: 0, reversed: 0 })
    assert.equal(await gifts(x.org), before + 1)
    await pause(false)
    const view = await balance()
    assert.equal(view.credit?.qualifyUntil, null)
    assert.deepEqual(view.credit?.sources, {
      paid: { balanceCents: 3000, availableCents: 3000 },
      start: { balanceCents: 500, availableCents: 500 },
      bonus: { balanceCents: 500, availableCents: 500 },
    })
    await pause(true)
  })
  await s.test('a dispute holds the second gift until it is won', async () => {
    assert.equal(await first.dispute('dispute', 'dp_pause'), 'applied')
    assert.deepEqual(await bonus(x.org), { available: 0, blocked: 500, reversed: 0 })
    assert.equal(await first.dispute('win', 'dp_pause'), 'applied')
    assert.deepEqual(await bonus(x.org), { available: 500, blocked: 0, reversed: 0 })
  })
  await s.test('a refund that leaves less than 10 euros takes the second gift back', async () => {
    assert.equal(await first.refund(1191, 1001), 'applied')
    assert.deepEqual(await bonus(x.org), { available: 0, blocked: 0, reversed: 500 })
    await pause(false)
    const view = await balance()
    assert.equal(view.credit?.sources.paid?.balanceCents, 1999)
    assert.equal(view.credit?.sources.start?.availableCents, 200)
    assert.equal(view.credit?.sources.bonus?.balanceCents, 0)
    assert.equal(view.credit?.qualifyUntil, null)
  })

  await s.test('the daily check grants a missed second gift exactly once', async () => {
    await pause(false)
    const team = x.foreignOrg
    assert.equal(await claim(x.other, team), 'claimed')
    const start = Number(await gifts(team))
    const { rows } = await t.admin.query<{ def: string }>(
      `SELECT pg_get_functiondef(p.oid) AS def FROM pg_proc p
       WHERE p.pronamespace='billing'::regnamespace AND p.proname='grant_payment_gift'`,
    )
    const lost = await buy(1000, x.other, team)
    const kept = await buy(2000, x.other, team)
    const later = await buy(1000, x.other, team)
    // The money arrives, its gift does not.
    await t.admin.query(rows[0]!.def.replace(/\bBEGIN\b/, 'BEGIN RAISE insufficient_privilege;'))
    try {
      assert.equal(await lost.pay(), 'applied')
      assert.equal(await lost.dispute('dispute', 'dp_lost'), 'applied')
      assert.equal(await gifts(team), start)
    } finally {
      await t.admin.query(rows[0]!.def)
    }
    // Neither a disputed nor a returned purchase earns it.
    assert.equal(await welcome.catchUp(worker), 0)
    assert.equal(await lost.dispute('lose', 'dp_lost'), 'applied')
    assert.equal(await welcome.catchUp(worker), 0)
    await t.admin.query(rows[0]!.def.replace(/\bBEGIN\b/, 'BEGIN RAISE insufficient_privilege;'))
    try {
      assert.equal(await kept.pay(), 'applied')
    } finally {
      await t.admin.query(rows[0]!.def)
    }
    assert.equal(await gifts(team), start)
    const buyer = await x.signed(x.other, team)
    const receipt = async (id: string) =>
      PaymentStatus.parse(await x.run(app, buyer, 'payment_status', team, id))
    const original = await receipt(kept.id)
    assert.equal(original.bonusCents, 0)
    assert.equal(await campaign(false), 'done')
    assert.equal(await welcome.catchUp(worker), 0)
    assert.equal(await campaign(true), 'done')
    const until = (value: string) =>
      t.admin.query(`UPDATE billing.welcome_claim SET qualify_until=${value} WHERE beneficiary=$1`, [
        x.other.subject,
      ])
    await until('at+1')
    assert.equal(await welcome.catchUp(worker), 0)
    await until('at+2592000000')
    const [one, two, paid] = await Promise.all([
      welcome.catchUp(worker),
      welcome.catchUp(worker),
      later.pay(),
    ])
    assert.equal(paid, 'applied')
    assert.ok(one + two <= 1)
    const current = await receipt(kept.id)
    assert.deepEqual(current.after, original.after)
    assert.equal(current.bonusIncluded, false)
    assert.equal(current.bonusCents + (await receipt(later.id)).bonusCents, 500)
    assert.equal((await receipt(lost.id)).bonusCents, 0)
    assert.equal(await gifts(team), start + 1)
    assert.deepEqual(await bonus(team), { available: 500, blocked: 0, reversed: 0 })
    assert.equal(await welcome.catchUp(worker), 0)
  })
})
