// The starting credit in the test profile first, then on the same database as a cloud.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { WelcomeOverview } from '@crawlfoundry/contracts/signup'
import { operatorBoardService } from '@crawlfoundry/core/operator-board'
import { organizations, type Principal } from '@crawlfoundry/database'
import { setup, type TestSystem } from '../setup.ts'
import { as, denied, inCloud, people, sha, sweep, visit } from './signup-fixture.ts'

const seller = {
  active: true,
  name: 'Test Verkauf',
  street: 'Testweg 1',
  postal: '10115',
  city: 'Berlin',
  country: 'DE',
  email: 'rechnung@seller.example',
  taxNumber: '12/345/67890',
  taxation: 'regular',
  rate: 19,
  prefix: 'RE',
}
const company = {
  kind: 'business',
  country: 'DE',
  name: 'Studio Nord GmbH',
  street: 'Allee 1',
  postal: '20095',
  city: 'Hamburg',
  email: 'buch@nord.example',
  locale: 'de',
}

await test('welcome gift: one per person and address, operator decides on risk, tenants stay apart', async () => {
  await using base = await setup()
  const { operator, reader } = await people(base)
  let t: TestSystem = base
  const { org, foreignOrg, owner, other } = t.fixture
  const actor = async (who: typeof owner, team: typeof org) => {
    const info = await t.app.read(who, (tx) => organizations.info(tx, team))
    assert.ok(info)
    return { ...who, expectedAccess: info.accessRevision }
  }
  const claim = async (who: typeof owner, team: typeof org, address: string, risky = false) =>
    as(
      t,
      await actor(who, team),
      sql`SELECT billing.start_welcome(${team},${sha(address)},${risky}) AS v`,
    )
  const configure = (who: Principal, total: number | null, on = true, days = 0) =>
    as(t, who, sql`SELECT billing.set_welcome(${total},5000,${total ?? 50000},${on},${days},true) AS v`)
  await t.admin.query('UPDATE auth."user" SET "emailVerified"=true')
  const offered = () => visit(t, sql`SELECT billing.welcome_offer() AS v`)
  assert.equal(await claim(owner, org, 'a'), 'off')
  assert.equal(await offered(), 'none')
  await assert.rejects(configure(reader, 50000), denied)
  assert.equal(await configure(operator, 50000), 'done')
  assert.equal(await offered(), 'gift')
  // Without a ceiling over the whole campaign day and month still count.
  assert.equal(await configure(operator, null), 'done')
  assert.equal(await offered(), 'gift')
  assert.equal(await configure(operator, 50000), 'done')

  assert.equal(await claim(other, foreignOrg, 'b', true), 'review')
  assert.equal(await claim(other, foreignOrg, 'b', false), 'review')
  await assert.rejects(claim(other, org, 'b'))
  const reviews = async () =>
    WelcomeOverview.parse(await as(t, operator, sql`SELECT billing.operator_welcome() AS v`)).reviews
  const pending = await reviews()
  assert.deepEqual(
    pending.map(({ userId, reason }) => ({ userId, reason })),
    [{ userId: other.subject, reason: 'address' }],
  )
  await assert.rejects(
    as(t, reader, sql`SELECT billing.decide_welcome(${other.subject},true,'ok') AS v`),
    denied,
  )
  assert.equal(
    await as(t, operator, sql`SELECT billing.decide_welcome(${other.subject},true,'geprüft') AS v`),
    'done',
  )
  assert.equal(await claim(other, foreignOrg, 'b'), 'claimed')
  assert.equal(await claim(other, foreignOrg, 'b'), 'claimed')
  assert.equal((await t.admin.query("SELECT FROM billing.ledger_event WHERE kind='gift'")).rowCount, 1)

  // From here on a real cloud. billing.test_profile() is always true in a test
  // database, so guards that only fail in the cloud would stay invisible.
  await using cloud = await inCloud(base)
  await base.admin.query(
    'CREATE OR REPLACE FUNCTION billing.test_profile() RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT false $$',
  )
  await base.admin.query('UPDATE auth."user" SET "twoFactorEnabled"=true WHERE id=$1', [
    operator.subject,
  ])
  t = cloud.system
  assert.equal(await configure(operator, 50000, false), 'done')
  assert.equal(await offered(), 'none')
  assert.equal(await claim(owner, org, 'a'), 'off')
  await assert.rejects(configure(reader, 50000), denied)
  assert.equal(await configure(operator, 50000), 'done')
  assert.equal(await offered(), 'gift')
  assert.equal(await claim(owner, org, 'b'), 'used')
  await assert.rejects(claim(other, org, 'c'))
  assert.equal(await claim(owner, org, 'a'), 'claimed')
  assert.equal((await t.admin.query("SELECT FROM billing.ledger_event WHERE kind='gift'")).rowCount, 2)
  assert.equal(await configure(operator, 5000, true, 30), 'done')
  assert.deepEqual((await as(t, owner, sql`SELECT billing.welcome_state(${org}) AS v`)).state, 'claimed')
  assert.equal(await as(t, owner, sql`SELECT billing.welcome_state(${foreignOrg}) AS v`), null as never)

  // A transfer the operator booked is a first purchase, 10 euros net are enough, once.
  // The shop only sells to companies and needs the data of both sides first.
  await as(t, operator, sql`SELECT billing.approve_sales('Test') AS v`)
  assert.equal(
    await as(t, operator, sql`SELECT billing.save_seller(0,${JSON.stringify(seller)}::jsonb) AS v`),
    'ok',
  )
  for (const [who, team] of [
    [owner, org],
    [other, foreignOrg],
  ] as const)
    assert.equal(
      await as(
        t,
        await actor(who, team),
        sql`SELECT billing.save_invoice_profile(${team},0,${JSON.stringify(company)}::jsonb) AS v`,
      ),
      'ok',
    )
  const transfer = async (who: typeof owner, team: string, net: number, key: string) => {
    const id = randomUUID()
    const made = await as(
      t,
      operator,
      sql`SELECT billing.operator_payment(${team},${who.subject},${id}::uuid,${net}::int,${(net * 119) / 100}::int,
      ${sha(key)},${Date.now() - 1000}::bigint,'Überweisung') AS v`,
    )
    assert.deepEqual(made, { id })
    return id
  }
  const second = async (who = owner, team = org) =>
    (await as(t, who, sql`SELECT billing.welcome_state(${team}) AS v`)).secondUntil
  const gifts = async () =>
    (await t.admin.query("SELECT FROM billing.ledger_event WHERE kind='gift'")).rowCount
  assert.equal(await second(), null)
  const first = await transfer(owner, org, 2000, 'x')
  assert.ok(Number(await second()) > Date.now())
  const next = await transfer(owner, org, 1000, 'y')
  const receipt = async (id: string) =>
    as(t, await actor(owner, org), sql`SELECT billing.payment_status(${org},${id}::uuid) AS v`)
  assert.partialDeepStrictEqual(await receipt(first), {
    paidCents: 2380,
    creditedCents: 2000,
    bonusCents: 500,
    bonusIncluded: true,
    before: { balanceCents: 500, availableCents: 200 },
    after: { balanceCents: 3000, availableCents: 3000 },
  })
  assert.equal((await receipt(next)).bonusCents, 0)
  assert.equal(await gifts(), 3)
  const giftBalance = async () =>
    (await operatorBoardService(t.app).figures(operator, { from: 0, until: 1 })).balanceGiftCents
  assert.equal(await giftBalance(), 1500)

  // Only what stays paid counts. The bonus goes once less than 10 euros net are left of the
  // purchase that earned it, and only when the operator has sent the money back.
  const bonus = async (team: string) => {
    const { rows } = await t.admin.query<{ available: number; blocked: number; reversed: number }>(
      `SELECT f.available::int,f.blocked::int,f.reversed::int FROM billing.funding($1) f
       JOIN billing.welcome_claim w ON w.organization_id=$1 AND w.second_grant=f.grant_id`,
      [team],
    )
    return rows[0]
  }
  const balance = async (team: string) =>
    (
      await t.admin.query<{ balance: number }>(
        'SELECT balance::int FROM billing.wallet WHERE organization_id=$1',
        [team],
      )
    ).rows[0]!.balance
  const version = async (id: string) =>
    (await t.admin.query<{ version: number }>('SELECT version FROM billing.checkout WHERE id=$1', [id]))
      .rows[0]!.version
  const refund = async (
    who: typeof owner,
    team: typeof org,
    id: string,
    cents: number,
    approve = true,
  ) => {
    assert.equal(
      await as(
        t,
        await actor(who, team),
        sql`SELECT billing.request_refund(${team},${id}::uuid,${await version(id)}::int,${cents}::int) AS v`,
      ),
      'ok',
    )
    assert.equal(
      await as(
        t,
        operator,
        sql`SELECT billing.decide_refund(${id}::uuid,${await version(id)}::int,${approve},'geprüft') AS v`,
      ),
      'ok',
    )
  }
  const kept = { available: 500, blocked: 0, reversed: 0 }
  const taken = { available: 0, blocked: 0, reversed: 500 }

  // Exactly 10 euros are left: the bonus stays. A declined request changes nothing either.
  await refund(owner, org, first, 1000)
  assert.deepEqual(await bonus(org), kept)
  await refund(owner, org, first, 1, false)
  assert.deepEqual(await bonus(org), kept)
  const before = await balance(org)
  await refund(owner, org, first, 1)
  assert.deepEqual(await bonus(org), taken)
  assert.equal(await balance(org), before - 501)
  assert.partialDeepStrictEqual(await receipt(first), {
    refundedNetCents: 1001,
    reversedBonusCents: 500,
    after: { balanceCents: 3000, availableCents: 3000 },
  })
  assert.equal(await giftBalance(), 1000)
  assert.deepEqual(
    (await reviews()).map(({ userId, reason }) => ({ userId, reason })),
    [{ userId: owner.subject, reason: 'refund' }],
  )
  // Another refund of the same purchase takes nothing twice, and a new purchase brings no new bonus.
  await refund(owner, org, first, 99)
  assert.deepEqual(await bonus(org), taken)
  assert.equal(await balance(org), before - 600)
  await transfer(owner, org, 1000, 'z')
  assert.equal(await gifts(), 3)

  // 10 euros are enough for the bonus, one cent less is not. The other organization keeps its own book.
  const smallest = await transfer(other, foreignOrg, 1000, 'w')
  assert.equal(await gifts(), 4)
  assert.deepEqual(await bonus(foreignOrg), kept)
  await assert.rejects(refund(owner, foreignOrg, smallest, 1))
  await refund(other, foreignOrg, smallest, 1)
  assert.deepEqual(await bonus(foreignOrg), taken)
  assert.deepEqual(await bonus(org), taken)

  // The address stays blocked for the configured time, then it is free again.
  await t.admin.query('SELECT billing.retire_welcome_address($1)', [other.subject])
  assert.equal(
    (await t.admin.query('SELECT FROM billing.welcome_address WHERE expires_at IS NOT NULL')).rowCount,
    1,
  )
  await t.admin.query(
    'UPDATE billing.welcome_address SET at=1,expires_at=2 WHERE expires_at IS NOT NULL',
  )
  await sweep(t, sql`SELECT billing.sweep_welcome()`)
  assert.equal((await t.admin.query('SELECT FROM billing.welcome_address')).rowCount, 1)
})
