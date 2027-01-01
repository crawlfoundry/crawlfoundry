import { operatorBoardService } from '@crawlfoundry/core/operator-board'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { z } from 'zod'
import { readBalance, readFunds, work } from '@crawlfoundry/database'
import { migrate, validateHistory } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import { policy, startAudit } from '@crawlfoundry/core'
import { disposablePostgres } from '../../tools/postgres.ts'
import { euro, setup, standard } from '../setup.ts'

const value = z.int().nonnegative()
const summary = z.strictObject({
  matched: z.boolean(),
  balanceCents: value,
  reservedCents: value,
  ledgerBalanceCents: value,
  ledgerReservedCents: value,
  blockedCents: value,
  debtCents: value,
  giftCents: value,
  openingCents: value,
  paidCents: value,
  availableCents: value,
})
const breakdown = z.strictObject({
  kind: z.enum(['paid', 'gift', 'opening']),
  beneficiary: z.string().nullable(),
  expiresAt: value.nullable(),
  grantedCents: value,
  reversedCents: value,
  reservedCents: value,
  blockedCents: value,
  debtCents: value,
  availableCents: value,
})
type Command =
  | 'grant_paid'
  | 'grant_gift'
  | 'hold'
  | 'release'
  | 'reverse'
  | 'reinstate'
  | 'held_cents'
  | 'expire_gifts'
  | 'wallet_reserve'
  | 'wallet_settle'
  | 'reconciliation'
  | 'tranche_state'
  | 'qualified_paid_cents'
  | 'has_qualified_payment'
  | 'gift_remaining'
function book(db: Client, team: string) {
  const call = async (command: Command, ...args: (string | number | boolean | null)[]) => {
    const params = args.map((_, i) => '$' + (i + 1)).join(',')
    const result = await db.query<{ value: unknown }>(
      'SELECT billing.' + command + '(' + params + ') AS value',
      args,
    )
    return result.rows[0]?.value
  }
  const paid = (id: string, tranche: string, person: string, amount: number, at: number) =>
    call(
      'grant_paid',
      team,
      id,
      tranche,
      person,
      amount,
      at,
      amount + 190,
      190,
      20,
      1,
      'tax-19',
      'eur-1',
    )
  const gift = (tranche: string, person: string, at: number, expires: number, cents = 500) =>
    call('grant_gift', team, randomUUID(), tranche, person, cents, at, expires)
  const reserve = (id: string, actor: string, cents: number, paidCeiling: number, at: number) =>
    call('wallet_reserve', team, 'connect', id, actor, cents, paidCeiling, 1, at)
  const settle = (id: string, amount: number, at: number) =>
    call('wallet_settle', team, 'connect', id, amount, at)
  const current = async (at: number) => summary.parse(await call('reconciliation', team, at))
  const tranche = async (id: string, at: number) =>
    breakdown.parse(await call('tranche_state', team, id, at))
  return { team, call, paid, gift, reserve, settle, current, tranche }
}
const denied = { code: '23514' }
const conflict = { code: '23505' }

await test('balanced postings are immutable, role-restricted, scoped, idempotent and recover from a dispute without restoring previous refunds', async () => {
  await using t = await setup()
  const { org, owner, foreignOrg, a } = t.fixture
  const w = book(t.admin, org)
  const payment = randomUUID(),
    lot = randomUUID(),
    person = owner.subject,
    now = Date.now() - 100
  for (const role of ['app', 'worker'] as const) {
    const client = new Client({ connectionString: t.urls[role] })
    await client.connect()
    try {
      for (const sql of [
        'SELECT * FROM billing.ledger_event',
        'SELECT * FROM billing.ledger_transfer',
        'SELECT billing.reconciliation(NULL,NULL)',
        'SELECT billing.test_profile()',
        'SELECT billing.grant_gift(NULL,NULL,NULL,NULL,NULL,NULL,NULL)',
        'SELECT billing.grant_paid(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)',
        'SELECT billing.hold(NULL,NULL,NULL,NULL,NULL)',
        'SELECT billing.release(NULL,NULL,NULL,NULL,NULL)',
        'SELECT billing.reverse(NULL,NULL,NULL,NULL,NULL)',
        'SELECT billing.reinstate(NULL,NULL,NULL,NULL,NULL)',
        'SELECT billing.wallet_reserve(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)',
        'SELECT billing.wallet_settle(NULL,NULL,NULL,NULL,NULL)',
        'SELECT billing.expire_gifts(NULL,NULL)',
        'SELECT billing.expire_due_gifts()',
      ])
        await assert.rejects(client.query(sql), { code: '42501' })
    } finally {
      await client.end()
    }
  }
  await assert.rejects(
    w.call('grant_paid', org, payment, lot, person, 1000, now, 1189, 190, 20, 1, 'tax-19', 'eur-1'),
    denied,
  )
  assert.equal((await w.current(now)).balanceCents, 0)
  assert.equal(await w.paid(payment, lot, person, 1000, now), payment)
  assert.equal(await w.paid(payment, lot, person, 1000, now), payment)
  await assert.rejects(w.paid(payment, lot, person, 2000, now), conflict)
  await assert.rejects(w.paid(randomUUID(), lot, person, 1000, now), conflict)
  await assert.rejects(w.call('hold', foreignOrg, randomUUID(), lot, 200, now), denied)
  assert.equal(await w.call('tranche_state', foreignOrg, lot, now), null)
  assert.equal(await w.call('has_qualified_payment', person, now), true)
  for (const sql of ['UPDATE billing.ledger_event SET cents=1', 'DELETE FROM billing.ledger_transfer'])
    await assert.rejects(t.admin.query(sql), { code: '55000' })
  await assert.rejects(
    t.admin.query(
      `INSERT INTO billing.ledger_event(id,organization_id,kind,tranche,cents,at,price_version)
    VALUES(gen_random_uuid(),$1,'opening',gen_random_uuid(),300,123,1)`,
      [org],
    ),
    denied,
  )
  const hold = randomUUID(),
    release = randomUUID(),
    reversal = randomUUID()
  await w.call('hold', org, hold, lot, 600, now)
  await w.call('hold', org, hold, lot, 600, now)
  assert.equal((await w.current(now)).blockedCents, 600)
  assert.equal(await w.call('has_qualified_payment', person, now), false)
  assert.equal((await t.app.read(owner, (tx) => readBalance(tx, org))).availableCents, 400)
  assert.equal((await t.app.read(owner, (tx) => readFunds(tx, org))).wallet?.availableCents, 400)
  await w.call('release', org, release, hold, 100, now)
  await w.call('release', org, release, hold, 100, now)
  assert.equal(await w.call('held_cents', org, hold), 500)
  await assert.rejects(w.call('reverse', org, reversal, lot, 501, now, hold), denied)
  await assert.rejects(w.call('reverse', org, reversal, lot, 500, now), denied)
  await w.call('reverse', org, reversal, lot, 500, now, hold)
  await w.call('reverse', org, reversal, lot, 500, now, hold)
  await assert.rejects(w.call('release', org, randomUUID(), hold, 1, now), denied)
  const spend = randomUUID()
  assert.equal(await w.reserve(spend, person, 350, 350, now), true)
  assert.equal(await w.settle(spend, 350, now), true)
  const dispute = randomUUID()
  await w.call('reverse', org, dispute, lot, 500, now, null, true)
  assert.equal((await w.current(now)).debtCents, 350)
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [person])
  const figures = async () =>
    (await operatorBoardService(t.app).figures(owner, { from: now, until: now + 1 })).total
  assert.partialDeepStrictEqual(await figures(), {
    revenueCents: 350,
    refundCents: 500,
    chargebackCents: 500,
    paymentFeeCents: 20,
    uncoveredCents: 350,
    marginCents: -20,
  })
  assert.equal((await w.current(now)).balanceCents, 0)
  const extra = randomUUID()
  await w.paid(randomUUID(), extra, person, 150, now)
  assert.equal((await w.current(now)).availableCents, 0)
  assert.equal(await w.reserve(randomUUID(), person, 1, 1, now), false)
  await t.admin.query('UPDATE billing.wallet SET price=100 WHERE organization_id=$1', [org])
  await assert.rejects(startAudit(t.app, owner, a, randomUUID(), standard, euro), {
    code: 'limit_reached',
  })
  const returned = randomUUID()
  await w.call('reinstate', org, returned, dispute, 200, now)
  await w.call('reinstate', org, returned, dispute, 200, now)
  assert.equal((await w.current(now)).debtCents, 150)
  assert.partialDeepStrictEqual(await figures(), {
    restoredCents: 200,
    uncoveredCents: 150,
    paymentFeeCents: 40,
    marginCents: 160,
  })
  await w.call('reinstate', org, randomUUID(), dispute, 300, now)
  await assert.rejects(w.call('reinstate', org, randomUUID(), dispute, 1, now), denied)
  assert.equal((await w.tranche(lot, now)).reversedCents, 500)
  assert.equal((await w.tranche(lot, now)).availableCents, 150)
  assert.deepEqual(await w.current(now), {
    balanceCents: 300,
    reservedCents: 0,
    ledgerBalanceCents: 300,
    ledgerReservedCents: 0,
    openingCents: 0,
    paidCents: 300,
    giftCents: 0,
    blockedCents: 0,
    availableCents: 300,
    debtCents: 0,
    matched: true,
  })
  await t.admin.query('UPDATE billing.wallet SET balance=balance+1 WHERE organization_id=$1', [org])
  assert.equal((await w.current(now)).matched, false)
  assert.equal((await w.current(now)).availableCents, 0)
  assert.equal(await w.reserve(randomUUID(), person, 1, 1, now), false)
})

await test('one gift day spans paying organizations, actors and channels, including a Berlin daylight saving boundary and protected expiry', async () => {
  await using t = await setup()
  const { owner, editor, org, foreignOrg } = t.fixture
  const now = Date.UTC(2026, 2, 29, 21, 59),
    tomorrow = now + 60000,
    expires = tomorrow + 30000
  const guest = new Client({ connectionString: t.urls.migrate })
  await guest.connect()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => guest.end())
  const one = book(t.admin, org),
    two = book(guest, foreignOrg),
    person = owner.subject
  await one.gift(randomUUID(), person, now, expires)
  await two.gift(randomUUID(), person, now, expires)
  const first = randomUUID(),
    second = randomUUID()
  const pair = await Promise.all([
    one.reserve(first, editor.subject, 200, 0, now),
    two.call('wallet_reserve', foreignOrg, 'keyword', second, editor.subject, 200, 0, 1, now),
  ])
  assert.equal(pair.filter(Boolean).length, 1)
  const source = pair[0] ? one : two
  const other = pair[0] ? two : one
  assert.equal(await source.call('gift_remaining', person, now), 0)
  assert.equal(await source.call('gift_remaining', person, tomorrow), 200)
  assert.equal(
    await source.call(
      'wallet_settle',
      source.team,
      pair[0] ? 'connect' : 'keyword',
      pair[0] ? first : second,
      120,
      tomorrow,
    ),
    true,
  )
  assert.equal(await source.call('gift_remaining', person, now), 80)
  assert.equal(await source.call('gift_remaining', person, tomorrow), 200)
  const pending = randomUUID()
  assert.equal(await other.reserve(pending, editor.subject, 200, 0, tomorrow), true)
  assert.equal(await other.call('expire_gifts', other.team, expires), '300')
  assert.equal(await other.call('expire_gifts', other.team, expires), '0')
  assert.equal((await other.current(expires)).reservedCents, 200)
  assert.equal((await other.current(expires)).availableCents, 0)
  assert.equal(await other.settle(pending, 120, expires + 1), true)
  assert.equal((await other.current(expires + 1)).balanceCents, 0)
  assert.equal((await other.current(expires + 1)).matched, true)
  assert.equal((await source.current(expires + 1)).availableCents, 0)
})

await test('operator balances match the per-wallet funding calculation at each gift posting', async () => {
  await using t = await setup()
  const { owner, other, org, foreignOrg } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const board = operatorBoardService(t.app)
  const a = book(t.admin, org)
  const b = book(t.admin, foreignOrg)
  const start = Date.now() - 60000
  const expires = start + 30000
  const lot = randomUUID()
  const hold = randomUUID()
  const job = randomUUID()
  const check = async (expected: number) => {
    const { rows } = await t.admin.query<{ balance: number; reserved: number; gifts: number }>(
      `SELECT sum(w.balance)::int AS balance,sum(w.reserved)::int AS reserved,
         sum(least(w.balance,greatest(0,g.remaining))) FILTER(WHERE w.balance>0)::int AS gifts
       FROM billing.wallet w CROSS JOIN LATERAL (
         SELECT sum(f.available+f.reserved+f.blocked) AS remaining
         FROM billing.funding(w.organization_id) f WHERE f.kind='gift'
       ) g`,
    )
    const figures = await board.figures(owner, { from: start, until: expires })
    assert.equal(rows[0]!.gifts, expected)
    assert.deepEqual(
      {
        balance: figures.balanceCents,
        reserved: figures.reservedCents,
        gifts: figures.balanceGiftCents,
      },
      rows[0],
    )
    return figures
  }
  await a.gift(lot, owner.subject, start, start + 86400000)
  await b.gift(randomUUID(), other.subject, start, expires)
  await a.call('hold', org, hold, lot, 100, start)
  assert.equal(await a.reserve(job, owner.subject, 180, 0, start), true)
  await check(1000) // Includes the expired lot, the hold and the reservation.
  assert.equal(await a.settle(job, 80, start + 1), true)
  const partial = await check(920)
  assert.equal(partial.total.giftCents, 80)
  assert.equal(
    partial.daily.reduce((sum, day) => sum + day.giftCents, 0),
    80,
  )
  await a.call('reverse', org, randomUUID(), lot, 60, start + 2, hold, false)
  await check(860)
  assert.equal(await b.call('expire_gifts', foreignOrg, expires), '500')
  await check(360)
})

await test('worker cleanup skips a locked or inconsistent payer and expires only free gift amounts', async () => {
  await using t = await setup()
  const { org, foreignOrg, owner, other } = t.fixture
  const worker = await t.worker()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  const drift = book(t.admin, org),
    healthy = book(t.admin, foreignOrg),
    grant = randomUUID(),
    job = randomUUID(),
    hold = randomUUID(),
    start = Date.now() - 60000,
    expires = start + 30000
  await drift.gift(randomUUID(), owner.subject, start, expires)
  await healthy.gift(grant, other.subject, start, expires)
  await healthy.call('hold', foreignOrg, hold, grant, 100, start)
  assert.equal(await healthy.reserve(job, other.subject, 200, 0, start), true)
  await t.admin.query('UPDATE billing.wallet SET balance=balance+1 WHERE organization_id=$1', [org])
  await t.admin.query('BEGIN')
  try {
    await t.admin.query('SELECT FROM billing.wallet WHERE organization_id=$1 FOR UPDATE', [foreignOrg])
    await work.cleanup(worker)
    assert.equal((await healthy.current(expires)).balanceCents, 500)
  } finally {
    await t.admin.query('ROLLBACK')
  }
  await work.cleanup(worker)
  assert.equal((await drift.current(expires)).balanceCents, 501)
  assert.equal((await healthy.current(expires)).balanceCents, 300)
  assert.equal((await healthy.current(expires)).reservedCents, 200)
  assert.equal((await healthy.current(expires)).blockedCents, 100)
  await healthy.call('release', foreignOrg, randomUUID(), hold, 100, expires)
  await healthy.settle(job, 120, expires)
  assert.equal((await healthy.current(expires)).balanceCents, 0)
  assert.equal((await healthy.current(expires)).matched, true)
  await t.admin.query('UPDATE billing.wallet SET balance=balance-1 WHERE organization_id=$1', [org])
  await work.cleanup(worker)
  await work.cleanup(worker)
  assert.equal((await drift.current(expires)).balanceCents, 0)
  assert.equal((await drift.current(expires)).matched, true)
})

await test('a paid ceiling protects mixed gift and FIFO allocations, repeated partial fulfillment and reversal during a reservation', async () => {
  await using t = await setup()
  const { owner, editor, org, foreignOrg } = t.fixture
  const w = book(t.admin, org)
  const now = Date.now(),
    person = owner.subject,
    gift = randomUUID(),
    early = randomUUID(),
    first = randomUUID(),
    next = randomUUID()
  await w.paid(randomUUID(), first, person, 600, now)
  await w.paid(randomUUID(), next, person, 400, now + 1)
  await w.gift(gift, person, now, now + 86400000, 420)
  await w.gift(early, person, now, now + 43200000, 80)
  assert.equal((await w.current(now - 1)).availableCents, 0)
  assert.equal((await w.current(now)).availableCents, 800)
  assert.equal((await w.tranche(next, now)).availableCents, 0)
  await assert.rejects(w.call('hold', org, randomUUID(), next, 1, now), denied)
  assert.equal(await w.reserve(randomUUID(), person, 801, 801, now), false)
  assert.equal(await w.call('qualified_paid_cents', org, now + 1), '1000')
  assert.equal(await w.call('has_qualified_payment', person, now + 1), false)
  const job = randomUUID()
  assert.equal(await w.reserve(job, editor.subject, 350, 149, now + 2), false)
  assert.equal(await w.reserve(job, editor.subject, 350, 150, now + 2), true)
  assert.equal(await w.reserve(job, editor.subject, 350, 150, now + 2), true)
  await assert.rejects(w.reserve(job, editor.subject, 350, 151, now + 2), conflict)
  assert.equal((await w.tranche(first, now + 2)).reservedCents, 150)
  assert.equal((await w.tranche(next, now + 2)).reservedCents, 0)
  assert.equal((await w.tranche(early, now + 2)).reservedCents, 80)
  assert.equal((await w.tranche(gift, now + 2)).reservedCents, 120)
  await assert.rejects(w.settle(job, 351, now + 3), denied)
  await w.settle(job, 290, now + 3)
  await w.settle(job, 290, now + 3)
  await assert.rejects(w.settle(job, 289, now + 3), conflict)
  assert.equal((await w.tranche(first, now + 3)).availableCents, 510)
  assert.equal((await w.tranche(next, now + 3)).availableCents, 400)
  assert.equal((await w.tranche(gift, now + 3)).availableCents, 300)
  assert.equal((await w.current(now + 3)).availableCents, 910)
  assert.equal(await w.call('qualified_paid_cents', org, now + 3), '1000')

  const foreign = book(t.admin, foreignOrg),
    qualifying = randomUUID(),
    purchase = randomUUID()
  await foreign.paid(randomUUID(), qualifying, person, 1000, now + 4)
  assert.equal((await w.current(now + 4)).availableCents, 1210)
  assert.equal(await foreign.reserve(purchase, person, 800, 800, now + 4), true)
  const chargeback = randomUUID()
  await foreign.call('reverse', foreignOrg, chargeback, qualifying, 1000, now + 5, null, true)
  assert.equal((await foreign.current(now + 5)).debtCents, 800)
  assert.equal((await w.current(now + 5)).availableCents, 910)
  await foreign.settle(purchase, 250, now + 6)
  assert.equal((await foreign.current(now + 6)).debtCents, 250)
  assert.equal((await foreign.current(now + 6)).balanceCents, 0)
  await foreign.call('reinstate', foreignOrg, randomUUID(), chargeback, 1000, now + 7)
  assert.equal((await foreign.current(now + 7)).availableCents, 750)
  assert.equal((await foreign.current(now + 7)).matched, true)
  assert.equal((await w.current(now + 7)).availableCents, 1210)
})

await test('checkout disputes freeze money returned by jobs and reconcile a later win exactly once', async () => {
  await using t = await setup()
  const { org, foreignOrg, owner, other } = t.fixture
  await t.admin.query("SELECT set_config('cf.epoch',$1,false)", [t.epoch])
  for (const [team, person, lose] of [
    [org, owner.subject, false],
    [foreignOrg, other.subject, true],
  ] as const) {
    const w = book(t.admin, team),
      id = randomUUID(),
      job = randomUUID(),
      now = Date.now(),
      payment = randomUUID()
    await t.admin.query(
      `INSERT INTO billing.checkout(id,organization_id,beneficiary,epoch,request_id,provider,mode,
        account,currency,price_version,tax_version,net,tax,gross,created_at,expires_at)
       VALUES($1,$2,$3,$4,gen_random_uuid(),'sample','test','sample-eu','EUR',1,'tax-19',2000,380,2380,$5,$6)`,
      [id, team, person, t.epoch, now, now + 60000],
    )
    const event = async (action: 'pay' | 'dispute' | 'lose' | 'win') => {
      const { rows } = await t.admin.query<{ result: string }>(
        `WITH receipt AS (
          INSERT INTO billing.checkout_event(id,provider,mode,account,event_key,checkout_id,digest,
            receipt,received_at,status)
          SELECT gen_random_uuid(),provider,mode,account,gen_random_uuid()::text,id,repeat('a',64),
            jsonb_build_object('action',$2::text,'paymentId',$3::text,'occurredAt',$4::bigint,
              'feeCents',20,'refundedGrossCents',0,'pack',billing.checkout_pack(c)),$4,'waiting'
          FROM billing.checkout c WHERE id=$1 RETURNING *)
         SELECT billing.apply_checkout_event(r::billing.checkout_event,$4) AS result FROM receipt r`,
        [id, action, payment, now],
      )
      assert.deepEqual(rows, [{ result: 'applied' }])
    }
    await event('pay')
    assert.equal(await w.reserve(job, person, 1300, 1300, now), true)
    await event('dispute')
    assert.equal(await w.call('has_qualified_payment', person, now), false)
    assert.equal(await w.call('qualified_paid_cents', team, now), '0')
    assert.equal((await w.current(now)).blockedCents, 700)
    if (lose) {
      await event('lose')
      assert.equal((await w.current(now)).debtCents, 1300)
    }
    await w.settle(job, 350, now)
    const state = await w.current(now)
    assert.equal(state.matched, true)
    assert.equal(state.debtCents, lose ? 350 : 0)
    assert.equal(state.blockedCents, lose ? 0 : 1650)
    assert.equal((await w.tranche(id, now)).availableCents, 0)
    assert.equal(await w.reserve(randomUUID(), person, 1, 1, now), false)
    await event('win')
    assert.equal(await w.call('has_qualified_payment', person, now), true)
    assert.equal((await w.current(now)).availableCents, 1650)
    assert.equal((await w.current(now)).debtCents, 0)
    assert.equal((await w.current(now)).matched, true)
  }
})

await test('upgrade preserves live holds and refuses to invent receipts or explain missing funds', async () => {
  await using pg = await disposablePostgres()
  const { urls, epoch } = await pg.create()
  await migrate(urls.migrate, epoch, policy, { baseline: true })
  const f = await seed(urls.migrate, epoch, { price: 100 })
  const db = new Client({ connectionString: urls.migrate })
  await db.connect()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => db.end())
  const { pending } = await validateHistory(db)
  const cut = pending.findIndex(({ source }) => source.includes('CREATE TABLE "billing"."ledger_event"'))
  assert.ok(cut > 0)
  await db.query('BEGIN')
  for (const { id, source, digest } of pending.slice(0, cut)) {
    await db.query(source)
    await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [id, digest])
  }
  const audit = randomUUID(),
    keyword = randomUUID(),
    now = Date.now()
  await db.query(
    `INSERT INTO jobs.operation(id,organization_id,workspace_id,customer_id,actor,input,
      created_at,status,result_id,price,price_version,access_revision)
     VALUES($1,$2,$3,$4,$5,$6,$7,'queued',gen_random_uuid(),100,1,'v0')`,
    [audit, f.org, f.a, f.customerA, f.owner.subject, standard, now],
  )
  await db.query("INSERT INTO billing.journal VALUES($1,$2,'reserve',100,$3)", [f.a, audit, now])
  await db.query(
    `INSERT INTO jobs.request(organization_id,actor,command,key,hash,operation_id)
     VALUES($1,'user:'||$2,'audit.start',gen_random_uuid(),'fixture',$3)`,
    [f.org, f.owner.subject, audit],
  )
  await db.query(
    "INSERT INTO pgboss.job(name,id,data) VALUES('audit-v1',$1,jsonb_build_object('v',1,'operationId',$1::uuid))",
    [audit],
  )
  await db.query(
    `INSERT INTO jobs.keyword_order(id,workspace_id,organization_id,customer_id,epoch,actor,
        session_hash,access_stamp,modules_stamp,scope_key,plan,state,price,price_version,exposure,
        created_at,expires_at,accepted_at)
     VALUES($1,$2,$3,$4,$5,$6,'session','access','modules',repeat('c',64),'{}','queued',3,1,2,100,200,110)`,
    [keyword, f.a, f.org, f.customerA, epoch, f.owner.subject],
  )
  await db.query("INSERT INTO billing.keyword_journal VALUES($1,'reserve',3,110)", [keyword])
  await db.query('UPDATE billing.wallet SET reserved=104 WHERE organization_id=$1', [f.org])
  await db.query('UPDATE app.installation SET paused=true')
  await db.query('COMMIT')
  await assert.rejects(migrate(urls.migrate, epoch, policy), /Reconcile prior reservations/)
  await db.query('UPDATE billing.wallet SET reserved=103 WHERE organization_id=$1', [f.org])
  await migrate(urls.migrate, epoch, policy)
  await migrate(urls.migrate, epoch, policy)
  const w = book(db, f.org)
  assert.equal((await w.current(now)).availableCents, 897)
  assert.equal((await w.current(now)).openingCents, 1000)
  assert.equal((await w.current(now)).paidCents, 0)
  assert.equal((await w.current(now)).reservedCents, 103)
  assert.equal(await w.call('qualified_paid_cents', f.org, now), '0')
  assert.equal(await w.call('has_qualified_payment', f.owner.subject, now), false)
  await w.call('wallet_settle', f.org, 'keyword', keyword, 1, now)
  await w.call('wallet_settle', f.org, 'audit', audit, 80, now)
  assert.equal((await w.current(now)).matched, true)
  assert.equal((await w.current(now)).availableCents, 919)
  assert.equal((await w.current(now)).openingCents, 919)
})

await test('a fresh non-sample database on the disposable cluster cannot spend an imported opening or unlock a payment tier', async () => {
  await using pg = await disposablePostgres()
  // This provisions cf_development inside the new, temporary cluster only.
  const urls = await pg.developer(true)
  const epoch = randomUUID()
  await migrate(urls.migrate, epoch, policy, { baseline: true })
  const { org, owner } = await seed(urls.migrate, epoch, { price: 100 })
  const db = new Client({ connectionString: urls.migrate })
  await db.connect()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => db.end())
  await db.query('UPDATE app.installation SET paused=true')
  await migrate(urls.migrate, epoch, policy)
  const now = Date.now(),
    w = book(db, org),
    person = owner.subject,
    restricted = { code: '42501' }
  const state = await w.current(now)
  assert.equal(state.matched, true)
  assert.equal(state.balanceCents, 1000)
  assert.equal(state.openingCents, 1000)
  assert.equal(state.paidCents, 0)
  assert.equal(state.availableCents, 0)
  assert.equal(await w.call('qualified_paid_cents', org, now), '0')
  assert.equal(await w.call('has_qualified_payment', person, now), false)
  await assert.rejects(w.reserve(randomUUID(), person, 100, 100, now), restricted)
  await assert.rejects(w.gift(randomUUID(), person, now, now + 1000), restricted)
  assert.deepEqual(await w.current(now), state)
  // Money that has arrived is always booked. It stays out of reach until the book is open.
  await w.paid(randomUUID(), randomUUID(), person, 1000, now)
  const arrived = await w.current(now)
  assert.deepEqual(
    [
      arrived.matched,
      arrived.balanceCents,
      arrived.openingCents,
      arrived.paidCents,
      arrived.availableCents,
    ],
    [true, 2000, 1000, 1000, 0],
  )
  await assert.rejects(w.reserve(randomUUID(), person, 100, 100, now), restricted)
  await assert.rejects(
    w.call('wallet_reserve', org, 'audit', randomUUID(), person, 100, 100, 1, now),
    restricted,
  )
  assert.deepEqual(await w.current(now), arrived)
})
