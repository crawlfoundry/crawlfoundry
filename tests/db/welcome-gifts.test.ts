import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { policy } from '@crawlfoundry/core'
import { openDatabase, organizations } from '@crawlfoundry/database'
import { restore } from '@crawlfoundry/database/migrate'
import { seed, welcomeGifts } from '@crawlfoundry/database/testing'
import { sharedPostgres } from '../../tools/shared-postgres.ts'
import { testDatabase } from '../../tools/test-database.ts'
import { setup, type TestSystem } from '../setup.ts'
import { preparePayments } from './payment-setup.ts'

async function actor(t: TestSystem, who = t.fixture.owner, team = t.fixture.org) {
  const info = await t.app.read(who, (tx) => organizations.info(tx, team))
  assert.ok(info)
  return { ...who, expectedAccess: info.accessRevision }
}

await test('one place funds both stages across teams and survives a pause', async () => {
  await using t = await setup()
  const { org, foreignOrg, other } = t.fixture
  const gifts = welcomeGifts(t.admin, t.app)
  const a = await actor(t)
  const b = await actor(t, other, foreignOrg)
  const left = await gifts.review(org, a.subject, 'allow')
  const right = await gifts.review(foreignOrg, b.subject, 'allow')
  const claimA = () => gifts.claim(a, org, left, true)
  const claimB = () => gifts.claim(b, foreignOrg, right, true)
  assert.equal((await gifts.status()).status, 'off')
  assert.equal(await claimA(), 'off')
  await assert.rejects(gifts.configure(0, 1000, 1000, true), { code: '23514' })
  await gifts.configure(1000, 1000, 1000, true)
  await assert.rejects(gifts.claim(a, org, left, false), { code: 'forbidden' })
  const result = await Promise.all([claimA(), claimB()])
  assert.deepEqual([...result].sort(), ['claimed', 'total'])
  assert.deepEqual(await Promise.all([claimA(), claimB()]), result)
  assert.deepEqual(await gifts.status(), {
    status: 'total',
    committedCents: 1000,
    promisedCents: 1000,
    reservedCents: 0,
    riskCents: 0,
    pendingCents: 0,
    actualCents: 0,
    todayCents: 1000,
    monthCents: 1000,
    remainingCents: 0,
  })
  await assert.rejects(gifts.configure(2000, 1000, 1000, true), { code: '23514' })
  await gifts.configure(1000, 1000, 1000, false)
  assert.equal((await gifts.status()).status, 'off')
  assert.equal((await gifts.status()).committedCents, 1000)
  assert.equal((await t.admin.query("SELECT FROM billing.ledger_event WHERE kind='gift'")).rowCount, 1)
})

await test('a failed Polar refund restores the original bonus once', async () => {
  await using t = await setup()
  await using x = await preparePayments(t)
  const gifts = welcomeGifts(t.admin, t.app)
  await gifts.configure(1000, 1000, 1000, true)
  const who = await actor(t)
  const token = await gifts.review(x.org, who.subject, 'allow')
  assert.equal(await gifts.claim(who, x.org, token, true), 'claimed')
  const polar = { id: randomUUID(), provider: 'polar', reference: 'org-bonus' }
  await x.save(polar.id, 0, 'polar', 'test', polar.reference, 'polar')
  await x.enable(polar.id)
  const p = x.purchase(polar, await x.order(polar.id, 1000), { net: 1000, tax: 190 })
  assert.equal(await p.pay(), 'applied')
  assert.equal((await x.state()).giftCents, 1000)
  assert.equal(await p.refund(119, 100, undefined, 'partial'), 'applied')
  assert.equal((await x.state()).giftCents, 500)
  assert.equal((await gifts.status()).committedCents, 1000)
  assert.equal(await p.failed('partial'), 'applied')
  await p.failed('partial')
  assert.equal((await x.state()).giftCents, 1000)
  assert.equal((await gifts.status()).committedCents, 1000)
})

await test('verified email, manual review, attempt limit and permanent person binding', async () => {
  await using t = await setup()
  const { org, foreignOrg, reader, owner, other } = t.fixture
  const gifts = welcomeGifts(t.admin, t.app)
  await gifts.configure(5000, 2000, 3000, true)
  const who = await actor(t)
  const token = await gifts.review(org, who.subject, 'review')
  const permissions = await t.admin
    .query(`SELECT FROM pg_proc p CROSS JOIN (VALUES ('cf_worker'),('cf_app')) roles(name)
    WHERE p.pronamespace='billing'::regnamespace AND p.proname LIKE '%welcome%'
      AND NOT (roles.name='cf_app' AND p.proname IN ('welcome_offer','start_welcome','welcome_state','operator_welcome','set_welcome','decide_welcome'))
      AND NOT (roles.name='cf_worker' AND p.proname IN ('sweep_welcome','catch_up_welcome'))
      AND has_function_privilege(roles.name,p.oid,'execute')`)
  assert.equal(permissions.rowCount, 0)
  await assert.rejects(gifts.claim(await actor(t, reader), org, token, true), { code: 'forbidden' })
  await assert.rejects(gifts.claim(who, foreignOrg, token, true), { code: 'forbidden' })
  await assert.rejects(gifts.claim({ ...who, expectedAccess: 'stale' }, org, token, true), {
    code: 'forbidden',
  })
  assert.equal(await gifts.claim(who, org, token, true), 'review')
  const fresh = await gifts.review(org, who.subject, 'allow')
  assert.equal(await gifts.claim(who, org, token, true), 'challenge')
  await t.admin.query('UPDATE auth."user" SET "emailVerified"=false WHERE id=$1', [owner.subject])
  assert.equal(await gifts.claim(who, org, fresh, true), 'unverified')
  await t.admin.query('UPDATE auth."user" SET "emailVerified"=true WHERE id=$1', [owner.subject])
  assert.equal(await gifts.claim(who, org, fresh, true), 'claimed')
  await t.admin.query(
    `INSERT INTO app.membership(user_id,organization_id,role,scope,level)
    VALUES ($1,$2,'admin','all','edit')`,
    [owner.subject, foreignOrg],
  )
  await t.admin.query('UPDATE auth."user" SET email=$2 WHERE id=$1', [
    owner.subject,
    'changed@demo.example',
  ])
  const moved = await actor(t, owner, foreignOrg)
  assert.equal(
    await gifts.claim(moved, foreignOrg, await gifts.review(foreignOrg, owner.subject, 'allow'), true),
    'used',
  )
  const another = await actor(t, other, foreignOrg)
  for (let i = 0; i < 5; i++)
    assert.equal(await gifts.claim(another, foreignOrg, randomUUID(), true), 'challenge')
  assert.equal(
    await gifts.claim(another, foreignOrg, await gifts.review(foreignOrg, other.subject, 'allow'), true),
    'limited',
  )
  assert.equal((await gifts.status()).committedCents, 1000)
})

await test('one daily allowance across channels, open holds, cost receipts and expiry', async () => {
  await using t = await setup()
  const { org, editor } = t.fixture
  const gifts = welcomeGifts(t.admin, t.app)
  await gifts.configure(3000, 1000, 2000, true)
  const who = await actor(t)
  const challenge = await gifts.review(org, who.subject, 'allow')
  assert.equal(await gifts.claim(who, org, challenge, true), 'claimed')
  assert.equal((await gifts.status()).status, 'day')
  const now = Date.now()
  const tomorrow = now + 86400000
  const later = now + 32 * 86400000
  const other = new Client({ connectionString: t.urls.migrate })
  await other.connect()
  const one = randomUUID()
  const two = randomUUID()
  const reserve = async (client: Client, source: string, id: string, at: number) => {
    const { rows } = await client.query<{ okay: boolean }>(
      'SELECT billing.wallet_reserve($1,$2,$3,$4,125,0,1,$5) AS okay',
      [org, source, id, editor.subject, at],
    )
    return rows[0]?.okay
  }
  const quota = async (at: number) => {
    const { rows } = await t.admin.query<{ cents: number }>(
      'SELECT billing.gift_remaining($1,$2) AS cents',
      [who.subject, at],
    )
    return rows[0]?.cents
  }
  let source: 'audit' | 'connect'
  let id: string
  try {
    const decisions = await Promise.all([
      reserve(t.admin, 'audit', one, now),
      reserve(other, 'connect', two, now),
    ])
    assert.deepEqual([...decisions].sort(), [false, true])
    source = decisions[0] ? 'audit' : 'connect'
    id = decisions[0] ? one : two
  } finally {
    await other.end()
  }
  assert.equal((await gifts.status()).reservedCents, 125)
  assert.equal((await gifts.status()).promisedCents, 875)
  assert.equal(await quota(now), 75)
  assert.equal(await quota(tomorrow), 200)
  assert.equal((await gifts.status(tomorrow)).reservedCents, 125)
  const proof = randomUUID()
  await assert.rejects(gifts.receipt(org, source, id, proof, 40), { code: '23514' })
  await t.admin.query('SELECT billing.wallet_settle($1,$2,$3,100,$4)', [org, source, id, tomorrow])
  assert.equal(await quota(now), 100)
  assert.equal(await quota(tomorrow), 200)
  assert.equal((await gifts.status(tomorrow)).pendingCents, 100)
  assert.equal((await gifts.status(tomorrow)).committedCents, 1000)
  assert.equal((await gifts.status(later)).committedCents, 100)
  await assert.rejects(gifts.receipt(org, source, id, proof, 101), { code: '23514' })
  await gifts.receipt(org, source, id, proof, 40)
  await gifts.receipt(org, source, id, proof, 40)
  await assert.rejects(gifts.receipt(org, source, id, proof, 43), { code: '23505' })
  assert.equal((await gifts.status(tomorrow)).committedCents, 940)
  assert.equal((await gifts.status(later)).actualCents, 40)
  assert.equal((await gifts.status(later)).remainingCents, 2960)
})

await test('unresolved supplier expense survives release and the next order cannot overbook', async () => {
  await using t = await setup()
  const { org } = t.fixture
  const who = await actor(t)
  const gifts = welcomeGifts(t.admin, t.app)
  await gifts.configure(1010, 1010, 1010, true)
  assert.equal(
    await gifts.claim(who, org, await gifts.review(org, who.subject, 'allow'), true),
    'claimed',
  )
  const grant = randomUUID()
  const now = Date.now()
  await t.admin.query(
    `INSERT INTO billing.connect_grant(id,side,organization_id,approver,incarnation,epoch,
    installation,key_hash,price_version,daily_limit,issued_at,expires_at)
    SELECT $1,'cloud',organization_id,user_id,incarnation,$2,gen_random_uuid(),repeat('0',64),1,100,$3,$4
    FROM app.membership WHERE organization_id=$5 AND user_id=$6`,
    [grant, t.epoch, now, now + 3600000, org, who.subject],
  )
  const sale = async () => {
    const ref = randomUUID()
    await t.admin.query(
      `INSERT INTO billing.connect_sale(id,grant_id,operation_id,fingerprint,maximum,exposure,sent_at,state)
      VALUES ($1,$2,gen_random_uuid(),repeat('a',64),14,10,$3,'sent')`,
      [ref, grant, now],
    )
    return ref
  }
  const first = await sale()
  const next = await sale()
  const reserve = (id: string) =>
    t.admin.query("SELECT billing.wallet_reserve($1,'connect',$2,$3,14,0,1,$4)", [
      org,
      id,
      who.subject,
      now,
    ])
  await reserve(first)
  const bound = await gifts.status()
  assert.equal(bound.reservedCents, 14)
  assert.equal(bound.riskCents, 10)
  assert.equal(bound.committedCents, 1010)
  await assert.rejects(reserve(next), { code: 'CF409' })
  await t.admin.query(
    "SELECT billing.connect_close(s,'unresolved',$2,NULL) FROM billing.connect_sale s WHERE id=$1",
    [first, now + 1],
  )
  const open = await gifts.status()
  assert.equal(open.reservedCents, 0)
  assert.equal(open.riskCents, 0)
  assert.equal(open.pendingCents, 10)
  assert.equal(open.committedCents, 1010)
  await assert.rejects(reserve(next), { code: 'CF409' })
  await gifts.receipt(org, 'connect', first, randomUUID(), 0)
  await reserve(next)
  assert.equal((await gifts.status()).committedCents, 1010)
})

await test('monthly commitments and mixed payments use a single ceiling and a rounded gift share', async () => {
  await using t = await setup({ price: 100 })
  const { org, foreignOrg, other } = t.fixture
  const who = await actor(t)
  const second = await actor(t, other, foreignOrg)
  const gifts = welcomeGifts(t.admin, t.app)
  await gifts.configure(3000, 3000, 1000, true)
  assert.equal(
    await gifts.claim(who, org, await gifts.review(org, who.subject, 'allow'), true),
    'claimed',
  )
  assert.equal(
    await gifts.claim(second, foreignOrg, await gifts.review(foreignOrg, second.subject, 'allow'), true),
    'month',
  )
  const ref = randomUUID()
  await t.admin.query("SELECT billing.wallet_reserve($1,'audit',$2,$3,300,100,1,$4)", [
    org,
    ref,
    who.subject,
    Date.now(),
  ])
  assert.equal((await gifts.status()).reservedCents, 200)
  await t.admin.query("SELECT billing.wallet_settle($1,'audit',$2,300,$3)", [org, ref, Date.now()])
  await gifts.receipt(org, 'audit', ref, randomUUID(), 64)
  const paid = await gifts.status()
  assert.equal(paid.actualCents, 43)
  assert.equal(paid.pendingCents, 0)
  assert.equal(paid.committedCents, 843)
})

await test('an isolated restored database retains the promise, open reservation and original daily allowance', async () => {
  await using pg = await sharedPostgres()
  const db = await testDatabase(pg)
  const { org, owner } = await seed(db.urls.migrate, db.epoch)
  const app = await openDatabase({ url: db.urls.app, role: 'app', epoch: db.epoch, policy })
  const source = new Client({ connectionString: db.urls.migrate })
  let at: number
  const ref = randomUUID()
  try {
    await source.connect()
    const info = await app.read(owner, (tx) => organizations.info(tx, org))
    assert.ok(info)
    const gifts = welcomeGifts(source, app)
    await gifts.configure(1000, 1000, 1000, true)
    const challenge = await gifts.review(org, owner.subject, 'allow')
    assert.equal(
      await gifts.claim({ ...owner, expectedAccess: info.accessRevision }, org, challenge, true),
      'claimed',
    )
    at = Date.now()
    await source.query("SELECT billing.wallet_reserve($1,'audit',$2,$3,125,0,1,$4)", [
      org,
      ref,
      owner.subject,
      at,
    ])
  } finally {
    await Promise.all([app.close(), source.end()])
  }
  const copy = await pg.create(db.name)
  const epoch = await restore(copy.urls.migrate, policy)
  assert.notEqual(epoch, db.epoch)
  const target = new Client({ connectionString: copy.urls.migrate })
  await target.connect()
  try {
    const retained = await target.query(
      `SELECT FROM app.installation i JOIN billing.welcome_claim w ON w.beneficiary=$1
      JOIN billing.ledger_event r ON r.organization_id=w.organization_id AND r.source_id=$2 AND r.kind='reserve'
      WHERE i.paused AND i.epoch=$3 AND billing.gift_remaining(w.beneficiary,$4)=75
        AND billing.welcome_budget($4) @> '{"reservedCents":125,"committedCents":1000}'::jsonb
        AND billing.reconciliation(w.organization_id,$4) @> '{"matched":true,"availableCents":75}'::jsonb`,
      [owner.subject, ref, epoch, at],
    )
    assert.equal(retained.rowCount, 1)
  } finally {
    await target.end()
  }
})
