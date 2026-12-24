import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { paymentService, polarSimulator, runPayments } from '@crawlfoundry/core/payments'
import { payments } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { company, preparePayments, type Value } from './payment-setup.ts'

await test('payment providers', async (s) => {
  await using t = await setup({}, { own: true })
  await using x = await preparePayments(t)

  await s.test(
    'a verified payment posts once, whatever arrives twice, late or out of order',
    async () => {
      const polar = { id: randomUUID(), provider: 'polar', reference: 'org-first' }
      assert.equal(await x.save(polar.id, 0, 'polar', 'test', polar.reference, 'polar'), 'ok')
      assert.equal(
        await x.run(t.app, x.other, 'change_payment_account', polar.id, 1, 'enable'),
        'not_ready',
      )
      await x.enable(polar.id)
      const start = Number((await x.state()).balanceCents)

      // Tax is unknown until the provider confirms it.
      const id = await x.order(polar.id, 2000)
      const { rows } = await t.admin.query('SELECT tax,gross,seller FROM billing.checkout WHERE id=$1', [
        id,
      ])
      assert.deepEqual(rows, [{ tax: null, gross: null, seller: 'polar' }])
      const p = x.purchase(polar, id, { net: 2000, tax: 380 })
      assert.equal(await p.refund(595, 500), 'waiting')
      assert.equal((await x.state()).balanceCents, start)
      assert.deepEqual(await Promise.all([p.pay(), p.pay(), p.pay()]), ['applied', 'applied', 'applied'])
      assert.equal((await x.state()).balanceCents, start + 1500)
      assert.equal(await p.refund(595, 500), 'applied')
      assert.equal((await x.state()).balanceCents, start + 1500)

      // A tax-only correction returns money to the buyer, never balance.
      assert.equal(await p.refund(285, 0), 'applied')
      assert.equal((await x.state()).balanceCents, start + 1500)

      // A different net amount or a second purchase on the same payment stops.
      const wrong = await x.order(polar.id, 1000)
      assert.equal(await x.purchase(polar, wrong, { net: 900, tax: 171 }).pay(), 'quarantined')
      const reused = await x.order(polar.id, 2000)
      assert.equal(
        await x.purchase(polar, reused, { net: 2000, tax: 380 }, p.paymentId).pay(),
        'quarantined',
      )
      assert.equal((await x.state()).balanceCents, start + 1500)

      // The provider's clock may be up to five minutes behind ours.
      for (const [behind, outcome, booked] of [
        [300_001, 'quarantined', 1500],
        [300_000, 'applied', 2500],
      ] as const) {
        const early = await x.order(polar.id, 1000)
        const {
          rows: [made],
        } = await t.admin.query<{ at: string }>(
          'SELECT created_at AS at FROM billing.checkout WHERE id=$1',
          [early],
        )
        assert.equal(
          await x
            .purchase(polar, early, { net: 1000, tax: 190 }, undefined, Number(made!.at) - behind)
            .pay(),
          outcome,
        )
        assert.equal((await x.state()).balanceCents, start + booked)
      }

      // Paid after the session expired: the money arrived, so it is booked.
      const late = await x.order(polar.id, 1000)
      await t.admin.query(
        'UPDATE billing.checkout SET created_at=created_at-172800000,expires_at=expires_at-172800000 WHERE id=$1',
        [late],
      )
      assert.equal(await x.purchase(polar, late, { net: 1000, tax: 0 }).pay(), 'applied')
      assert.equal((await x.state()).balanceCents, start + 3500)
    },
  )

  await s.test(
    'gross refunds round once and disputes hold, lose, win late and reopen only for a new case',
    async () => {
      const stripe = { id: randomUUID(), provider: 'stripe', reference: 'acct_first' }
      assert.equal(await x.save(stripe.id, 0, 'stripe', 'test', stripe.reference, 'operator'), 'ok')
      await x.enable(stripe.id)
      const start = Number((await x.state()).balanceCents)
      const p = x.purchase(stripe, await x.order(stripe.id, 1000, true), { net: 1000, tax: 190 })
      assert.equal(await p.pay(), 'applied')
      assert.equal(await p.refund(595), 'applied')
      assert.equal((await x.state()).balanceCents, start + 500)
      // A failed refund that never counted changes nothing.
      assert.equal(await p.failed('re_never'), 'ignored')
      assert.equal((await x.state()).balanceCents, start + 500)
      assert.equal(await p.dispute('lose', 'dp_1', 595), 'waiting')
      assert.equal(await p.dispute('dispute', 'dp_1', 595), 'applied')
      assert.equal((await x.state()).balanceCents, start)
      assert.equal(await p.dispute('win', 'dp_1', 595), 'applied')
      assert.equal((await x.state()).availableCents, start + 500)
      assert.equal(await p.dispute('dispute', 'dp_1', 595), 'applied')
      assert.equal((await x.state()).availableCents, start + 500)
      assert.equal(await p.dispute('dispute', 'dp_2', 595), 'applied')
      assert.equal((await x.state()).availableCents, start)
      assert.equal(await p.dispute('lose', 'dp_2', 100), 'quarantined')
      assert.equal((await x.state()).availableCents, start)
    },
  )

  await s.test(
    'changing the provider keeps the old account working until its purchases are settled',
    async () => {
      const first = { id: randomUUID(), provider: 'stripe', reference: 'acct_old' }
      const next = { id: randomUUID(), provider: 'stripe', reference: 'acct_new' }
      await x.save(first.id, 0, 'stripe', 'test', first.reference, 'operator')
      await x.enable(first.id)
      const start = Number((await x.state()).balanceCents)
      const id = await x.order(first.id, 5000, true)
      await x.save(next.id, 0, 'stripe', 'test', next.reference, 'operator')
      assert.deepEqual(
        await x.run(
          t.app,
          await x.signed(x.owner),
          'begin_checkout',
          x.org,
          randomUUID(),
          1000,
          first.id,
          1190,
          'true',
        ),
        { error: 'unavailable' },
      )
      assert.equal(
        await x.run(t.app, x.other, 'change_payment_account', first.id, 3, 'forget'),
        'in_use',
      )
      const p = x.purchase(first, id, { net: 5000, tax: 950 })
      assert.equal(await p.pay(), 'applied')
      assert.equal((await x.state()).balanceCents, start + 5000)
      assert.equal(await p.refund(5950), 'applied')
      assert.equal((await x.state()).balanceCents, start)
      assert.equal(await x.run(t.app, x.other, 'change_payment_account', first.id, 3, 'forget'), 'ok')
      await assert.rejects(p.refund(5951))
    },
  )

  await s.test('the inbox stores before it confirms and retries without losing a delivery', async () => {
    const id = randomUUID()
    await x.save(id, 0, 'polar', 'test', 'org-polar', 'polar')
    const accounts = (await x.run(t.app, x.other, 'payment_accounts')) as { id: string; hook: string }[]
    const account = accounts.find((row) => row.id === id)
    assert.equal(JSON.stringify(account).includes('sealed-'), false)
    const accept = (key: string, hash: string, hook = account!.hook) =>
      x.run(t.app, null, 'accept_delivery', hook, key, 'order.paid', 'ord_1', hash)
    assert.equal(await accept('evt_1', 'a'.repeat(64)), 'stored')
    assert.equal(await accept('evt_1', 'a'.repeat(64)), 'known')
    assert.equal(await accept('evt_1', 'b'.repeat(64)), 'conflict')
    await assert.rejects(accept('evt_2', 'a'.repeat(64), randomUUID()))
    const job = (await x.run(x.worker, null, 'claim_delivery')) as { id: string; attempts: number }
    assert.equal(job.attempts, 1)
    assert.equal(await x.run(x.worker, null, 'claim_delivery'), null)
    await t.admin.query('UPDATE billing.payment_delivery SET due_at=1')
    assert.equal(((await x.run(x.worker, null, 'claim_delivery')) as { attempts: number }).attempts, 2)
    await x.run(x.worker, null, 'finish_delivery', job.id, 'applied')
    await t.admin.query('UPDATE billing.payment_delivery SET received_at=1,done_at=1,conflict_hash=NULL')
    assert.equal(await x.run(x.worker, null, 'sweep_deliveries'), 1)
  })

  await s.test(
    'thirty days after an order ran out a person decides about our own sale, the buyer details are gone',
    async () => {
      const stripe = { id: randomUUID(), provider: 'stripe', reference: 'acct_late' }
      const polar = { id: randomUUID(), provider: 'polar', reference: 'org-late' }
      await x.save(stripe.id, 0, 'stripe', 'test', stripe.reference, 'operator')
      await x.save(polar.id, 0, 'polar', 'test', polar.reference, 'polar')
      for (const account of [stripe, polar]) await x.enable(account.id)
      // An order is open for one day, so 30 days back is inside the limit and 32 is outside.
      const aged = async (account: string, days: number, ours = false) => {
        const id = await x.order(account, 1000, ours)
        await t.admin.query(
          'UPDATE billing.checkout SET created_at=created_at-$2::bigint,expires_at=expires_at-$2::bigint WHERE id=$1',
          [id, days * 86_400_000],
        )
        return id
      }
      const inside = await aged(stripe.id, 30, true)
      const outside = await aged(stripe.id, 32, true)
      const foreign = await aged(polar.id, 32)
      const start = Number((await x.state()).availableCents)

      await x.run(x.worker, null, 'schedule_checks')
      const checked = await t.admin.query<{ object: string }>(
        "SELECT object FROM billing.payment_delivery WHERE delivery_key LIKE 'daily:%' AND object=ANY($1)",
        [[inside, outside, foreign].map((id) => 'cs_' + id)],
      )
      assert.deepEqual(checked.rows, [{ object: 'cs_' + inside }])
      // The key stays as long as a bank debit can still pay an order.
      assert.equal(await x.run(t.app, x.other, 'change_payment_account', stripe.id, 2, 'retire'), 'ok')
      assert.equal(
        await x.run(t.app, x.other, 'change_payment_account', stripe.id, 3, 'forget'),
        'in_use',
      )
      await x.run(x.worker, null, 'sweep_deliveries')
      const kept = await t.admin.query(
        'SELECT checkout_id AS id FROM billing.invoice_request WHERE checkout_id=ANY($1)',
        [[inside, outside]],
      )
      assert.deepEqual(kept.rows, [{ id: inside }])

      const money = { net: 1000, tax: 190 }
      assert.equal(await x.purchase(stripe, outside, money).pay(), 'quarantined')
      assert.equal((await x.state()).availableCents, start)
      assert.equal(await x.purchase(stripe, inside, money).pay(), 'applied')
      // Polar sold it and has written the invoice. We only owe the balance.
      assert.equal(await x.purchase(polar, foreign, money).pay(), 'applied')
      assert.equal((await x.state()).availableCents, start + 2000)
    },
  )

  await s.test(
    'a payment first settles spending that a chargeback left open, a late win gives it back',
    async () => {
      const polar = { id: randomUUID(), provider: 'polar', reference: 'org-debt' }
      await x.save(polar.id, 0, 'polar', 'test', polar.reference, 'polar')
      await x.enable(polar.id)
      const first = x.purchase(polar, await x.order(polar.id, 1000), { net: 1000, tax: 190 })
      assert.equal(await first.pay(), 'applied')
      // Everything the organization owns is spent.
      const at = Date.now() + 1000
      const all = Number((await x.state()).availableCents)
      const job = randomUUID()
      await t.admin.query("SELECT billing.wallet_reserve($1,'audit',$2,$3,$4,$4,1,$5)", [
        x.org,
        job,
        x.owner.subject,
        all,
        at,
      ])
      await t.admin.query("SELECT billing.wallet_settle($1,'audit',$2,$3,$4)", [x.org, job, all, at + 1])
      assert.equal((await x.state()).availableCents, 0)
      await first.dispute('dispute', 'dp_x')
      assert.equal(await first.dispute('lose', 'dp_x'), 'applied')
      assert.equal((await x.state()).debtCents, 1000)
      const second = x.purchase(polar, await x.order(polar.id, 5000), { net: 5000, tax: 950 })
      assert.equal(await second.pay(), 'applied')
      const settled = await x.state()
      assert.deepEqual([settled.debtCents, settled.availableCents], [0, 4000])
      assert.equal(await first.dispute('win', 'dp_x'), 'applied')
      assert.equal((await x.state()).availableCents, 5000)
      assert.equal(await second.refund(5950, 5000), 'applied')
      const end = await x.state()
      assert.deepEqual([end.debtCents, end.matched], [0, true])
      // The first payment pays for the ten euros that were really spent.
      assert.equal(end.availableCents, 0)
    },
  )

  await s.test(
    'the page shows what was paid, the operator sees what waits, nobody else reads either',
    async () => {
      const account = { id: randomUUID(), provider: 'polar', reference: 'org-view' }
      await x.save(account.id, 0, 'polar', 'test', account.reference, 'polar')
      await x.enable(account.id)
      const mine = await x.signed(x.owner)
      type View = {
        accounts: { id: string }[]
        items: Record<string, unknown>[]
        total: number
        confirmed: boolean
        privateBuyer: boolean
      }
      const view = async () => (await x.run(t.app, mine, 'payment_view', x.org, 1)) as View
      const before = await view()
      assert.ok(before.accounts.some((a) => a.id === account.id))
      const id = await x.order(account.id, 2000)
      assert.equal((await view()).total, before.total)
      const status = async () =>
        ((await x.run(t.app, mine, 'payment_status', x.org, id)) as { state: string }).state
      assert.equal(await status(), 'checking')
      assert.equal(await x.purchase(account, id, { net: 2000, tax: 380 }).pay(), 'applied')
      assert.equal(await status(), 'paid')
      const after = await view()
      assert.deepEqual(
        [after.total, after.confirmed, after.privateBuyer],
        [before.total + 1, true, false],
      )
      const item = after.items.find((i) => i.id === id)!
      assert.deepEqual(
        [item.netCents, item.grossCents, item.refundableCents, item.review],
        [2000, 2380, 2000, false],
      )
      assert.equal(
        await x.run(t.app, mine, 'request_refund', x.org, id, Number(item.version), 500),
        'ok',
      )
      const board = (await x.run(t.app, x.other, 'operator_payments')) as {
        refunds: Record<string, unknown>[]
        recent: { id: string }[]
        reviews: unknown[]
      }
      const asked = board.refunds.find((r) => r.id === id)!
      assert.deepEqual([asked.netCents, asked.grossCents], [500, 595])
      assert.ok(board.recent.some((r) => r.id === id) && board.reviews.length > 0)
      assert.deepEqual(await x.run(t.app, x.other, 'transfer_quote', x.org, 5000), { grossCents: 5950 })
      const buyer = (await x.run(t.app, mine, 'payment_buyer', x.org)) as { profile: { name: string } }
      assert.equal(buyer.profile.name, company.name)
      for (const [name, ...args] of [
        ['payment_view', x.org, 1],
        ['payment_status', x.org, id],
        ['payment_buyer', x.org],
      ] as [string, ...Value[]][])
        await assert.rejects(x.run(t.app, await x.signed(x.reader), name, ...args), name)
      await assert.rejects(x.run(t.app, mine, 'payment_view', x.foreignOrg, 1))
      await assert.rejects(x.run(t.app, x.owner, 'operator_payments'))
      await assert.rejects(x.run(t.app, x.owner, 'transfer_quote', x.org, 5000))
    },
  )
})

// Webhook, return and daily check reach the same payment through four workers. Each has
// read the paid order before the first one books it.
await test('webhook, return and daily check meet: the payment posts once', async () => {
  await using t = await setup({}, { own: true })
  await using x = await preparePayments(t)
  const sim = polarSimulator()
  const real = sim.providers().polar
  const reads = { count: 0, together: Promise.withResolvers<void>() }
  const polar = {
    ...real,
    read: async (...args: Parameters<typeof real.read>) => {
      const state = await real.read(...args)
      if (++reads.count === 4) reads.together.resolve()
      await Promise.race([
        reads.together.promise,
        delay(20_000, undefined, { ref: false }).then(() => {
          throw new Error('The four never met')
        }),
      ])
      return state
    },
  }
  const key = randomBytes(32)
  const service = paymentService(t.app, { origin: 'https://app.example', key, providers: { polar } })
  const accountId = randomUUID()
  const saved = await service.save(x.other, {
    id: accountId,
    provider: 'polar',
    mode: 'test',
    version: 0,
    enable: true,
    key: sim.key,
    hookSecret: sim.hookSecret,
    product: sim.product,
  })
  assert.equal(saved.result, 'ok')
  const { hook } = saved.board.accounts[0]!
  const buyer = await x.signed(x.owner)
  const before = Number((await x.state()).balanceCents)
  const made = await service.start(buyer, x.org, {
    requestId: randomUUID(),
    accountId,
    netCents: 2000,
    grossCents: null,
    business: true,
    locale: 'de',
  })
  assert.ok(made.ok)
  const session = made.url.split('/').at(-1)!
  const order = sim.pay(session)

  const second = await t.worker()
  await using resources = new AsyncDisposableStack()
  resources.defer(() => second.close())
  const messages = [
    sim.message(sim.hookSecret, 'order.paid', { id: order, checkout_id: session }),
    sim.message(sim.hookSecret, 'checkout.updated', { id: session }),
  ]
  await Promise.all([
    ...messages.map(({ headers, body }) => service.receive(hook, new Headers(headers), body)),
    service.status(buyer, x.org, made.id, true),
    payments.scheduleChecks(x.worker),
  ])
  await Promise.all([x.worker, second, x.worker, second].map((db) => runPayments(db, key, { polar })))

  assert.equal(reads.count, 4)
  const { rows: inbox } = await t.admin.query(
    'SELECT outcome,count(*)::integer AS n FROM billing.payment_delivery GROUP BY outcome',
  )
  assert.deepEqual(inbox, [{ outcome: 'applied', n: 4 }])
  const { rows: booked } = await t.admin.query(
    "SELECT cents FROM billing.ledger_event WHERE kind='paid' AND tranche=$1",
    [made.id],
  )
  assert.deepEqual(booked, [{ cents: 2000 }])
  assert.equal((await x.state()).balanceCents, before + 2000)
})
