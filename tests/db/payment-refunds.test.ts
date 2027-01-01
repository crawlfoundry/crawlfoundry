import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import {
  paymentProviders,
  paymentService,
  polarSimulator,
  runPayments,
} from '@crawlfoundry/core/payments'
import { ProviderResponse } from '@crawlfoundry/core/providers'
import { payments } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { preparePayments } from './payment-setup.ts'

await test('payment refunds', async (s) => {
  await using t = await setup({}, { own: true })
  await using x = await preparePayments(t)

  await s.test(
    'our own sales keep the promised tax, a refund waits for the operator and reaches the provider once',
    async () => {
      const stripe = { id: randomUUID(), provider: 'stripe', reference: 'acct_refund' }
      await x.save(stripe.id, 0, 'stripe', 'test', stripe.reference, 'operator')
      await x.enable(stripe.id)
      await assert.rejects(x.order(stripe.id, 1000))
      const before = await x.state()
      const start = Number(before.availableCents)
      const id = await x.order(stripe.id, 1000, true)
      assert.equal(await x.purchase(stripe, id, { net: 1000, tax: 200 }).pay(), 'quarantined')
      const p = x.purchase(stripe, id, { net: 1000, tax: 190 })
      assert.equal(await p.pay(), 'applied')
      const mine = await x.signed(x.owner)
      assert.equal(await x.run(t.app, mine, 'request_refund', x.org, id, 1, 1001), 'unavailable')
      assert.equal(await x.run(t.app, mine, 'request_refund', x.org, id, 1, 300), 'ok')
      assert.equal((await x.state()).availableCents, start + 700)
      await assert.rejects(x.run(t.app, mine, 'decide_refund', id, 2, 'true', 'selbst'))
      await t.admin.query(
        "UPDATE billing.payment_delivery SET done_at=1,outcome='ignored' WHERE done_at IS NULL",
      )
      assert.equal(await x.run(t.app, x.other, 'decide_refund', id, 2, 'true', 'ungenutzt'), 'ok')
      assert.equal(await x.run(t.app, x.other, 'decide_refund', id, 2, 'true', 'ungenutzt'), 'conflict')
      const job = (await x.run(x.worker, null, 'claim_delivery')) as {
        refund: { id: string; grossCents: number; netCents: number }
      }
      assert.deepEqual(
        { gross: job.refund.grossCents, net: job.refund.netCents },
        { gross: 357, net: 300 },
      )
      assert.equal(await p.refund(357, null, job.refund.id), 'applied')
      const end = await x.state()
      assert.deepEqual([end.availableCents, end.blockedCents], [start + 700, before.blockedCents])
      const { rows } = await t.admin.query(
        'SELECT billing.qualifying_payment(c) AS q,refund_hold,refund_approved_at FROM billing.checkout c WHERE id=$1',
        [id],
      )
      assert.deepEqual(rows, [{ q: false, refund_hold: null, refund_approved_at: null }])
    },
  )

  await s.test(
    'a card that no longer takes money back: the operator pays by transfer, once and never next to the provider',
    async () => {
      const stripe = { id: randomUUID(), provider: 'stripe', reference: 'acct_card' }
      await x.save(stripe.id, 0, 'stripe', 'test', stripe.reference, 'operator')
      await x.enable(stripe.id)
      const start = Number((await x.state()).availableCents)
      const id = await x.order(stripe.id, 1000, true)
      const p = x.purchase(stripe, id, { net: 1000, tax: 190 })
      assert.equal(await p.pay(), 'applied')
      const mine = await x.signed(x.owner)
      const row = async () =>
        (
          await t.admin.query<{ version: number; refund_hold: string; refunded_gross: number }>(
            'SELECT version,refund_hold,refunded_gross FROM billing.checkout WHERE id=$1',
            [id],
          )
        ).rows[0]!
      const ask = async (cents: number) =>
        x.run(t.app, mine, 'request_refund', x.org, id, (await row()).version, cents)
      const decide = async (yes: boolean) =>
        x.run(t.app, x.other, 'decide_refund', id, (await row()).version, String(yes), 'geprüft')
      const transfer = async (hash: string, by = x.other) =>
        x.run(
          t.app,
          by,
          'refund_by_transfer',
          id,
          (await row()).version,
          hash.repeat(64),
          'Karte abgelaufen',
        )

      assert.equal(await transfer('d'), 'conflict')
      assert.equal(await ask(300), 'ok')
      assert.equal(await decide(true), 'ok')
      // The provider may still pay this refund out.
      assert.equal(await transfer('d'), 'conflict')
      assert.equal(await p.failed('re_card', (await row()).refund_hold), 'applied')
      assert.equal((await x.state()).availableCents, start + 1000)

      assert.equal(await ask(300), 'ok')
      await assert.rejects(transfer('d', x.owner))
      assert.equal(await transfer('d'), 'ok')
      assert.equal(await transfer('d'), 'conflict')
      assert.deepEqual(
        { ...(await row()), version: 0 },
        { version: 0, refund_hold: null, refunded_gross: 357 },
      )
      assert.equal((await x.state()).availableCents, start + 700)
      // One transfer on the bank statement pays one refund.
      assert.equal(await ask(100), 'ok')
      assert.equal(await transfer('d'), 'bank_used')
      assert.equal(await decide(false), 'ok')
      assert.equal((await x.state()).availableCents, start + 700)
      // A refund made at the provider comes on top.
      assert.equal(await p.refund(119), 'applied')
      assert.equal((await row()).refunded_gross, 476)
      assert.equal((await x.state()).availableCents, start + 600)
      assert.equal(await p.refund(1190), 'quarantined')
      const bills = await t.admin.query(
        'SELECT kind,net,gross FROM billing.invoice WHERE checkout_id=$1 ORDER BY gross DESC',
        [id],
      )
      assert.deepEqual(bills.rows, [
        { kind: 'invoice', net: 1000, gross: 1190 },
        { kind: 'correction', net: -100, gross: -119 },
        { kind: 'correction', net: -300, gross: -357 },
      ])
    },
  )

  await s.test(
    'a refund by transfer waits for a payment that is being booked without holding the wallet',
    async () => {
      const stripe = { id: randomUUID(), provider: 'stripe', reference: 'acct_order' }
      await x.save(stripe.id, 0, 'stripe', 'test', stripe.reference, 'operator')
      await x.enable(stripe.id)
      const sold = await x.order(stripe.id, 1000, true)
      assert.equal(await x.purchase(stripe, sold, { net: 1000, tax: 190 }).pay(), 'applied')
      const bank = randomUUID()
      assert.deepEqual(
        await x.run(
          t.app,
          x.other,
          'operator_payment',
          x.org,
          x.owner.subject,
          bank,
          1000,
          1190,
          '9'.repeat(64),
          Date.now() - 1000,
          'Überweisung',
        ),
        { id: bank },
      )
      const mine = await x.signed(x.owner)
      const version = async (id: string) =>
        (
          await t.admin.query<{ version: number }>('SELECT version FROM billing.checkout WHERE id=$1', [
            id,
          ])
        ).rows[0]!.version
      for (const [id, answer] of [
        [
          sold,
          (v: number) =>
            x.run(t.app, x.other, 'refund_by_transfer', sold, v, '8'.repeat(64), 'Karte abgelaufen'),
        ],
        [bank, (v: number) => x.run(t.app, x.other, 'decide_refund', bank, v, 'true', 'überwiesen')],
      ] as const) {
        assert.equal(
          await x.run(t.app, mine, 'request_refund', x.org, id, await version(id), 1000),
          'ok',
        )
        const now = await version(id)
        // A message about the same payment has its lock and asks for the wallet next.
        await t.admin.query('BEGIN')
        await t.admin.query(
          "SELECT pg_advisory_xact_lock(hashtext('cf.payment.id'),hashtext(payment_id)) FROM billing.checkout WHERE id=$1",
          [id],
        )
        const waiting = answer(now)
        try {
          for (let i = 0; ; i++) {
            const { rowCount } = await t.admin.query(
              'SELECT FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))',
            )
            if (rowCount) break
            assert.ok(i < 200, 'The refund did not wait for the payment')
            await delay(25)
          }
          await t.admin.query('SELECT FROM billing.wallet WHERE organization_id=$1 FOR UPDATE NOWAIT', [
            x.org,
          ])
        } finally {
          await t.admin.query('ROLLBACK')
          await waiting.catch(() => {})
        }
        assert.equal(await waiting, 'ok')
      }
      await x.state()
    },
  )

  await s.test(
    'every refund is booked on its own, one that comes back returns the balance and can be asked for again',
    async () => {
      const stripe = { id: randomUUID(), provider: 'stripe', reference: 'acct_back' }
      await x.save(stripe.id, 0, 'stripe', 'test', stripe.reference, 'operator')
      await x.enable(stripe.id)
      const start = Number((await x.state()).balanceCents)
      const id = await x.order(stripe.id, 1000, true)
      const p = x.purchase(stripe, id, { net: 1000, tax: 190 })
      assert.equal(await p.pay(), 'applied')
      const left = async () => Number((await x.state()).balanceCents) - start
      assert.equal(await p.refund(357, null, undefined, 're_a'), 'applied')
      assert.equal(await p.refund(119, null, undefined, 're_b'), 'applied')
      assert.equal(await left(), 600)
      assert.equal(await p.failed('re_a'), 'applied')
      assert.equal(await left(), 900)
      // Read before it failed, posted after.
      await p.failed('re_a')
      await p.refund(357, null, undefined, 're_a')
      assert.equal(await left(), 900)
      assert.equal(await p.failed('re_late'), 'ignored')
      assert.equal(await p.refund(119, null, undefined, 're_late'), 'ignored')
      // The same amount again is a new refund.
      assert.equal(await p.refund(357, null, undefined, 're_c'), 'applied')
      assert.equal(await left(), 600)
      const { rows } = await t.admin.query(
        'SELECT refunded_gross,returned_net FROM billing.checkout WHERE id=$1',
        [id],
      )
      assert.deepEqual(rows, [{ refunded_gross: 476, returned_net: 400 }])
      const bills = await t.admin.query(
        'SELECT reason,net,gross FROM billing.invoice WHERE checkout_id=$1 ORDER BY issued_at,gross',
        [id],
      )
      assert.deepEqual(
        bills.rows.map((b: { reason: string | null; net: number; gross: number }) => [
          b.reason,
          b.net,
          b.gross,
        ]),
        [
          [null, 1000, 1190],
          ['refund', -300, -357],
          ['refund', -100, -119],
          ['refund_failed', 300, 357],
          ['refund', -300, -357],
        ],
      )
    },
  )

  await s.test(
    'a refund the provider refuses returns to the operator, one that left anyway is still booked',
    async () => {
      const polar = { id: randomUUID(), provider: 'polar', reference: 'org-refused' }
      await x.save(polar.id, 0, 'polar', 'test', polar.reference, 'polar')
      await x.enable(polar.id)
      const start = Number((await x.state()).availableCents)
      const id = await x.order(polar.id, 1000)
      const p = x.purchase(polar, id, { net: 1000, tax: 190 })
      assert.equal(await p.pay(), 'applied')
      // Polar has returned the whole tax. The amount shown for the rest never drops below zero.
      assert.equal(await p.refund(190, 0), 'applied')
      const mine = await x.signed(x.owner)
      const row = async () =>
        (
          await t.admin.query<{ version: number; refund_hold: string }>(
            'SELECT version,refund_hold FROM billing.checkout WHERE id=$1',
            [id],
          )
        ).rows[0]!
      const ask = async (cents: number) =>
        x.run(t.app, mine, 'request_refund', x.org, id, (await row()).version, cents)
      const decide = async (yes: boolean) =>
        x.run(t.app, x.other, 'decide_refund', id, (await row()).version, String(yes), 'geprüft')
      const waiting = async () =>
        (
          (await x.run(t.app, x.other, 'operator_payments')) as {
            refunds: { id: string; grossCents: number; failed: boolean }[]
          }
        ).refunds.find((r) => r.id === id)
      type Job = {
        id: string
        attempts: number
        refund: { id: string; paymentId: string; netCents: number; grossCents: number } | null
      } | null
      const claim = async () => (await x.run(x.worker, null, 'claim_delivery')) as Job
      await t.admin.query(
        "UPDATE billing.payment_delivery SET done_at=1,outcome='ignored' WHERE done_at IS NULL",
      )

      assert.equal(await ask(100), 'ok')
      assert.partialDeepStrictEqual(await waiting(), { grossCents: 119, failed: false })
      const { refund_hold: hold } = await row()
      assert.equal(await decide(true), 'ok')
      assert.equal(await waiting(), undefined)
      const job = await claim()
      assert.deepEqual(job?.refund, { id: hold, paymentId: p.paymentId, netCents: 100, grossCents: 119 })
      // Polar has no idempotency key, so the next attempt keeps its distance.
      const {
        rows: [due],
      } = await t.admin.query<{ wait: number }>(
        'SELECT (due_at-extract(epoch FROM clock_timestamp())*1000)::int AS wait FROM billing.payment_delivery WHERE id=$1',
        [job.id],
      )
      assert.ok(due!.wait > 240_000)
      await x.run(x.worker, null, 'finish_delivery', job.id, 'failed')
      assert.partialDeepStrictEqual(await waiting(), { grossCents: 119, failed: true })
      assert.equal((await x.state()).availableCents, start + 900)
      // The request is the same. A worker from the old approval can no
      // longer finish the new delivery, even with the same attempt number.
      assert.equal(await decide(true), 'ok')
      assert.equal(await claim(), null)
      await t.admin.query(
        "UPDATE billing.payment_delivery SET due_at=1 WHERE delivery_key='refund:'||$1",
        [hold],
      )
      const current = await claim()
      assert.ok(current)
      assert.notEqual(current.id, job.id)
      assert.partialDeepStrictEqual(current, { attempts: 1, refund: { id: hold } })
      await x.run(x.worker, null, 'finish_delivery', job.id, 'failed')
      assert.equal(await waiting(), undefined)
      await x.run(x.worker, null, 'finish_delivery', current.id, 'failed')
      assert.equal(await decide(false), 'ok')
      assert.equal((await x.state()).availableCents, start + 1000)
      // The provider had paid it out after all.
      assert.equal(await p.refund(119, 100, hold, 're_lost'), 'applied')
      assert.equal((await x.state()).availableCents, start + 900)

      // A dispute arrives while the next refund is under way. Winning frees only the rest.
      assert.equal(await ask(300), 'ok')
      const { refund_hold: next } = await row()
      assert.equal(await decide(true), 'ok')
      assert.equal(await p.dispute('dispute', 'dp_between'), 'applied')
      assert.equal(await p.refund(357, 300, next, 're_between'), 'applied')
      assert.equal(await p.dispute('win', 'dp_between'), 'applied')
      const end = await x.state()
      assert.deepEqual([end.availableCents, end.debtCents], [start + 600, 0])
    },
  )

  await s.test(
    'a refund made at the provider next to a requested one: both are booked and nothing stays on hold',
    async () => {
      const polar = { id: randomUUID(), provider: 'polar', reference: 'org-both' }
      await x.save(polar.id, 0, 'polar', 'test', polar.reference, 'polar')
      await x.enable(polar.id)
      const { availableCents, blockedCents } = await x.state()
      const start = Number(availableCents)
      const id = await x.order(polar.id, 1000)
      const p = x.purchase(polar, id, { net: 1000, tax: 190 })
      assert.equal(await p.pay(), 'applied')
      const mine = await x.signed(x.owner)
      const row = async () =>
        (
          await t.admin.query<{
            version: number
            refund_hold: string | null
            refund_cents: number
            returned_net: number
          }>('SELECT version,refund_hold,refund_cents,returned_net FROM billing.checkout WHERE id=$1', [
            id,
          ])
        ).rows[0]!
      const request = async (cents: number) => {
        assert.equal(
          await x.run(t.app, mine, 'request_refund', x.org, id, (await row()).version, cents),
          'ok',
        )
        assert.equal(
          await x.run(t.app, x.other, 'decide_refund', id, (await row()).version, 'true', 'geprüft'),
          'ok',
        )
        return (await row()).refund_hold!
      }
      const settled = async (returned: number) => {
        assert.deepEqual(
          { ...(await row()), version: 0 },
          { version: 0, refund_hold: null, refund_cents: 0, returned_net: returned },
        )
        const now = await x.state()
        assert.deepEqual(
          [now.availableCents, now.blockedCents, now.debtCents],
          [start + 1000 - returned, blockedCents, 0],
        )
      }
      // The older one is read first and takes its part out of the hold.
      const first = await request(600)
      assert.equal(await p.refund(119, 100, undefined, 're_by_hand'), 'applied')
      assert.equal(await p.refund(714, 600, first, 're_first'), 'applied')
      await settled(700)
      // The provider returned less than requested. The rest is free again.
      const second = await request(200)
      assert.equal(await p.refund(119, 100, second, 're_second'), 'applied')
      await settled(800)
    },
  )

  await s.test(
    'a refund that comes back during a dispute, or weeks after everything was returned, is not lost',
    async () => {
      const polar = { id: randomUUID(), provider: 'polar', reference: 'org-return' }
      await x.save(polar.id, 0, 'polar', 'test', polar.reference, 'polar')
      await x.enable(polar.id)
      const start = Number((await x.state()).availableCents)
      // Nothing of a disputed payment is usable. What came back is booked on that payment and waits for the end of the case.
      const ends = async (id: string, end: 'win' | 'lose', free: number) => {
        const p = x.purchase(polar, id, { net: 1000, tax: 190 })
        assert.equal(await p.pay(), 'applied')
        assert.equal(await p.refund(357, 300, undefined, 're_' + end), 'applied')
        assert.equal(await p.dispute('dispute', 'dp_' + end), 'applied')
        assert.equal(await p.failed('re_' + end), 'applied')
        assert.equal((await x.state()).availableCents, free)
        const { rows } = await t.admin.query(
          'SELECT f.available::integer,f.blocked::integer,f.reversed::integer,f.eligible FROM billing.funding($1) f WHERE f.tranche=$2',
          [x.org, id],
        )
        assert.deepEqual(rows, [{ available: 300, blocked: 700, reversed: 0, eligible: false }])
        assert.equal(await p.dispute(end, 'dp_' + end), 'applied')
      }
      await ends(await x.order(polar.id, 1000), 'win', start)
      assert.equal((await x.state()).availableCents, start + 1000)
      await ends(await x.order(polar.id, 1000), 'lose', start + 1000)
      const lost = await x.state()
      assert.deepEqual([lost.availableCents, lost.debtCents], [start + 1000, 0])

      const id = await x.order(polar.id, 1000)
      const p = x.purchase(polar, id, { net: 1000, tax: 190 })
      assert.equal(await p.pay(), 'applied')
      assert.equal(await p.refund(1190, 1000, undefined, 're_all'), 'applied')
      const checks = async () => {
        await x.run(x.worker, null, 'schedule_checks')
        return (
          await t.admin.query(
            "DELETE FROM billing.payment_delivery WHERE delivery_key LIKE 'daily:%' AND object=$1",
            ['cs_' + id],
          )
        ).rowCount
      }
      assert.equal(await checks(), 1)
      assert.equal(await p.failed('re_all'), 'applied')
      assert.equal((await x.state()).availableCents, start + 2000)
      await t.admin.query(
        'UPDATE billing.checkout SET created_at=created_at-15638400000,expires_at=expires_at-15638400000,paid_at=paid_at-15638400000 WHERE id=$1',
        [id],
      )
      assert.equal(await checks(), 0)
    },
  )

  await s.test(
    'closing an organization asks for every unused purchase back, the operator decides each one',
    async () => {
      const polar = { id: randomUUID(), provider: 'polar', reference: 'org-closing' }
      await x.save(polar.id, 0, 'polar', 'test', polar.reference, 'polar')
      await x.enable(polar.id)
      const bought = await x.order(polar.id, 2000)
      assert.equal(await x.purchase(polar, bought, { net: 2000, tax: 380 }).pay(), 'applied')
      const bank = randomUUID()
      assert.deepEqual(
        await x.run(
          t.app,
          x.other,
          'operator_payment',
          x.org,
          x.owner.subject,
          bank,
          1000,
          1190,
          'e'.repeat(64),
          Date.now() - 1000,
          'Überweisung',
        ),
        { id: bank },
      )

      const before = await x.state()
      const unused = await t.admin.query<{ cents: number }>(
        `SELECT sum(f.available)::int AS cents FROM billing.funding($1) f JOIN billing.checkout c ON c.id=f.tranche
       WHERE c.provider<>'sample' AND c.refund_hold IS NULL AND c.dispute IN ('none','won')`,
        [x.org],
      )
      const total = unused.rows[0]!.cents
      assert.ok(total >= 3000)
      await assert.rejects(x.run(t.app, await x.signed(x.reader), 'request_refund_rest', x.org))
      const mine = await x.signed(x.owner)
      await assert.rejects(x.run(t.app, mine, 'request_refund_rest', x.foreignOrg))
      assert.equal(await x.run(t.app, mine, 'request_refund_rest', x.org), total)
      assert.equal(await x.run(t.app, mine, 'request_refund_rest', x.org), 0)
      const held = await x.state()
      assert.deepEqual(
        [held.availableCents, held.blockedCents],
        [Number(before.availableCents) - total, Number(before.blockedCents) + total],
      )

      const { rows: open } = await t.admin.query<{ id: string; version: number; cents: number }>(
        'SELECT id,version,refund_cents AS cents FROM billing.checkout WHERE organization_id=$1 AND refund_hold IS NOT NULL',
        [x.org],
      )
      assert.equal(
        open.reduce((sum, c) => sum + c.cents, 0),
        total,
      )
      // Polar returns its own sales. We never pay them out by transfer.
      const sold = open.find((c) => c.id === bought)!
      assert.equal(sold.cents, 2000)
      assert.equal(
        await x.run(
          t.app,
          x.other,
          'refund_by_transfer',
          sold.id,
          sold.version,
          'f'.repeat(64),
          'falscher Weg',
        ),
        'conflict',
      )
      for (const c of open)
        assert.equal(
          await x.run(
            t.app,
            x.other,
            'decide_refund',
            c.id,
            c.version,
            String(c.id === bank),
            'geprüft',
          ),
          'ok',
        )
      const end = await x.state()
      assert.deepEqual(
        [end.availableCents, end.blockedCents, end.balanceCents],
        [Number(before.availableCents) - 1000, before.blockedCents, Number(before.balanceCents) - 1000],
      )
    },
  )
})

// The whole way through the adapter: Polar refuses for an hour, takes the refund the
// second time, returns it weeks later, and the customer asks once more.
await test('one Polar update can cancel a booked refund and replace it in full', async () => {
  await using t = await setup()
  await using x = await preparePayments(t)
  const sim = polarSimulator()
  const providers = sim.providers()
  const key = randomBytes(32)
  const service = paymentService(t.app, { origin: 'https://app.example', key, providers })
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
  const account = saved.board.accounts[0] ?? assert.fail()
  await service.command(x.other, { action: 'enable', id: accountId, version: account.version })
  const before = Number((await x.state()).balanceCents)
  const made = await service.start(await x.signed(x.owner), x.org, {
    requestId: randomUUID(),
    accountId,
    netCents: 1000,
    grossCents: null,
    business: true,
    locale: 'de',
  })
  assert.ok(made.ok)
  const session = made.url.split('/').at(-1)!
  const order = sim.pay(session)
  const update = async () => {
    const data = { id: order, checkout_id: session }
    const { headers, body } = sim.message(sim.hookSecret, 'order.updated', data)
    await service.receive(account.hook, new Headers(headers), body)
    await runPayments(x.worker, key, providers)
  }
  const first = sim.refund(order, 600)
  await update()
  assert.equal((await x.state()).balanceCents, before + 400)
  sim.refundTo(first, 'failed')
  sim.refund(order, 1000)
  await update()
  await update()
  assert.equal((await x.state()).balanceCents, before)
  assert.equal((await service.board(x.other)).reviews.length, 0)
})

await test('a refund survives a provider that refuses and a bank that sends it back', async () => {
  await using t = await setup({}, { own: true })
  await using x = await preparePayments(t)
  const sim = polarSimulator()
  let denied = 0
  let lost = false
  let stale = false
  let staleAfterWrite = false
  let lastList = ''
  const providers = paymentProviders(async (request) => {
    const ordering = request.body && request.url.endsWith('/v1/refunds/')
    if (denied && ordering) throw new ProviderResponse(denied, 'private reply')
    const reply = await sim.send(request)
    if (lost && ordering) throw new ProviderResponse(503)
    if (ordering && staleAfterWrite) stale = true
    if (!request.body && new URL(request.url).pathname === '/v1/refunds/') {
      if (stale) return lastList
      lastList = reply
    }
    return reply
  })
  const key = randomBytes(32)
  const service = paymentService(t.app, { origin: 'https://app.example', key, providers })
  const accountId = randomUUID()
  const saved = await service.save(x.other, {
    id: accountId,
    provider: 'polar',
    mode: 'test',
    version: 0,
    enable: true,
    key: sim.key,
    product: sim.product,
  })
  assert.equal(saved.result, 'ok')
  assert.equal(saved.board.accounts[0]?.enabled, false)
  const enabled = await service.command(x.other, {
    action: 'enable',
    id: accountId,
    version: saved.board.accounts[0].version,
  })
  assert.equal(enabled.result, 'ok')
  assert.equal(enabled.board.accounts[0]?.enabled, true)
  const buyer = await x.signed(x.owner)
  const before = Number((await x.state()).availableCents)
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
  const pass = async () => {
    await t.admin.query('UPDATE billing.payment_delivery SET due_at=1 WHERE done_at IS NULL')
    await runPayments(x.worker, key, providers)
  }
  const check = async () => {
    await t.admin.query("DELETE FROM billing.payment_delivery WHERE kind='check'")
    await payments.scheduleChecks(x.worker)
    await pass()
  }
  const free = async () => Number((await x.state()).availableCents) - before
  const item = async () => (await service.view(buyer, x.org, 1)).items.find((i) => i.id === made.id)!
  const ask = async (netCents: number) => {
    const { version } = await item()
    assert.equal((await service.refund(buyer, x.org, made.id, { version, netCents })).result, 'ok')
  }
  const approve = async (yes = true, expected = 'ok', checked = false) => {
    const { refunds } = await service.board(x.other)
    const { result } = await service.command(x.other, {
      action: 'decideRefund',
      id: made.id,
      version: refunds[0]!.version,
      approve: yes,
      checked,
      note: 'geprüft',
    })
    assert.equal(result, expected)
  }
  const age = async (hours: number) => {
    await t.admin.query(
      `UPDATE billing.payment_delivery SET refund_first_at=refund_first_at-$2::bigint,
       refund_last_at=refund_last_at-$2::bigint,refund_absent_at=refund_absent_at-$2::bigint
       WHERE kind='refund' AND object=$1 AND done_at IS NULL`,
      [made.id, hours * 3_600_000],
    )
    await pass()
  }
  await check()
  assert.equal(await free(), 2000)
  sim.correctTax(order)
  await check()
  assert.equal(await free(), 2000)

  await ask(500)
  await approve()
  for (let i = 0; i < 8; i++) {
    sim.faults.push(503)
    await pass()
  }
  sim.faults.length = 0
  const [refused] = (await service.board(x.other)).refunds
  assert.deepEqual([refused?.id, refused?.failed], [made.id, true])
  assert.equal(await free(), 1500)
  await approve()
  const sent = () => [...sim.refunds.values()].filter((r) => r.amount === 500)
  // The write succeeded, its answer did not arrive, and the next list is still
  // the one from before the write. A second partial refund would fit the order.
  lost = true
  await pass()
  lost = false
  assert.equal(sent().length, 1)
  stale = true
  await pass()
  assert.equal(sent().length, 1)
  assert.deepEqual([(await item()).pendingCents, await free()], [500, 1500])
  stale = false
  await pass()
  assert.equal(sent().length, 1)
  assert.deepEqual(
    [(await item()).refundedNetCents, (await item()).pendingCents, await free()],
    [500, 0, 1500],
  )

  sim.refundTo(sent()[0]!.id, 'failed')
  await check()
  assert.deepEqual([(await item()).refundedNetCents, await free()], [0, 2000])
  await ask(500)
  await approve()
  // The write is acknowledged but the list still only contains older receipts.
  // Even the original payment returns applied. That is not this refund.
  staleAfterWrite = true
  await pass()
  staleAfterWrite = false
  await age(25)
  await age(2)
  assert.equal(sent().length, 2)
  assert.equal((await item()).pendingCents, 500)
  assert.partialDeepStrictEqual((await service.board(x.other)).refunds[0], {
    proof: 'waiting',
    decideAt: null,
  })
  await approve(true, 'unresolved', true)
  stale = false
  await pass()
  assert.equal(sent().length, 2)
  assert.deepEqual(
    [(await item()).refundedNetCents, (await item()).pendingCents, await free()],
    [500, 0, 1500],
  )
  assert.equal((await service.board(x.other)).reviews.length, 0)

  const keyStep = async () =>
    (await service.setup(x.other)).find((s) => s.accountId === accountId)!.steps[0]
  for (const [status, reason] of [
    [403, 'missing_refunds_read'],
    [401, 'invalid_key'],
    [403, 'missing_refunds_write'],
  ] as const) {
    const count = sim.refunds.size
    await ask(200)
    await approve()
    if (reason === 'missing_refunds_read') sim.faults.push(status)
    else denied = status
    await pass()
    const board = await service.board(x.other)
    assert.partialDeepStrictEqual(board.refunds[0], { reason, failed: true, proof: 'none' })
    assert.partialDeepStrictEqual(board.accounts[0], { testReason: reason, enabled: true })
    assert.partialDeepStrictEqual(await keyStep(), { state: 'failed', reason })
    assert.ok(!JSON.stringify(board).includes('private reply'))
    assert.equal(sim.refunds.size, count)
    assert.equal((await item()).pendingCents, 200)
    denied = 0
    const { version } = board.accounts[0]!
    const own = { id: accountId, provider: 'polar', mode: 'test', version } as const
    // A refused write takes the proof back, and the free check cannot bring it.
    await service.check(x.other, own)
    assert.partialDeepStrictEqual(await keyStep(), {
      state: 'done',
      reason: reason === 'missing_refunds_read' ? null : 'write_unproven',
    })
    const fixed = await service.save(x.other, { ...own, key: sim.key })
    assert.equal(fixed.result, 'ok')
    assert.partialDeepStrictEqual(await keyStep(), { state: 'done', reason: 'write_unproven' })
    await approve()
    await runPayments(x.worker, key, providers)
    assert.equal(sim.refunds.size, count + 1)
    await pass()
    assert.equal(sim.refunds.size, count + 1)
    assert.equal((await item()).pendingCents, 0)
    assert.partialDeepStrictEqual(await keyStep(), { state: 'done', reason: null })
  }
  assert.equal((await item()).refundedNetCents, 1100)

  // This earlier refusal is unrelated to the late marker below.
  await ask(100)
  await approve()
  denied = 403
  await pass()
  denied = 0
  await approve(false)
  // Polar paid, but the answer was lost and the key ended before anyone could look. The
  // operator declines and the customer asks once more. The money still leaves only once.
  await ask(100)
  await approve()
  lost = true
  await pass()
  lost = false
  sim.faults.push(401)
  await pass()
  assert.partialDeepStrictEqual((await service.board(x.other)).refunds[0], {
    reason: 'invalid_key',
    proof: 'waiting',
  })
  await approve(false, 'unresolved')
  await approve(true, 'unresolved', true)
  stale = true
  await age(25)
  await approve(true, 'unresolved', true)
  await age(2)
  await approve(true, 'unconfirmed')
  await approve(false)
  await ask(200)
  await approve(true, 'unconfirmed')
  await approve(true, 'ok', true)
  stale = false
  await pass()
  await pass()
  assert.equal([...sim.refunds.values()].filter((r) => r.amount === 100).length, 1)
  assert.partialDeepStrictEqual((await service.board(x.other)).refunds[0], {
    netCents: 100,
    proof: 'none',
  })
  await approve(false)
  assert.deepEqual(
    [(await item()).refundedNetCents, (await item()).pendingCents, await free()],
    [1200, 0, 800],
  )
  const { version } = (await service.board(x.other)).accounts[0]!
  await service.check(x.other, { id: accountId, provider: 'polar', mode: 'test', version })

  // Crash after recording the intent but before the write. A second worker
  // cannot use the same permission. A checked new round may send again.
  await ask(100)
  await approve()
  const job = await payments.claim(x.worker)
  assert.ok(job?.refund && job.object === made.id)
  assert.equal(await payments.sendRefund(x.worker, job), 0)
  assert.equal(await payments.sendRefund(x.worker, job), null)
  const prior = sim.refunds.size
  await age(25)
  await age(2)
  assert.equal(sim.refunds.size, prior)
  await approve(true, 'unconfirmed')
  await approve(true, 'ok', true)
  await t.admin.query('UPDATE billing.payment_delivery SET due_at=1 WHERE done_at IS NULL')
  const next = await payments.claim(x.worker)
  assert.ok(next?.refund && next.object === made.id)
  assert.notEqual(job.id, next.id)
  assert.equal(await payments.sendRefund(x.worker, job), null)
  await pass()
  assert.equal(sim.refunds.size, prior + 1)
  assert.deepEqual([(await item()).refundedNetCents, await free()], [1300, 700])

  // A refund made elsewhere between claim and send reduces the same hold.
  await ask(500)
  await approve()
  const original = await payments.claim(x.worker)
  assert.equal(original?.refund?.netCents, 500)
  assert.ok(original)
  sim.refund(order, 200)
  await t.admin.query("DELETE FROM billing.payment_delivery WHERE kind='check'")
  await payments.scheduleChecks(x.worker)
  await runPayments(x.worker, key, providers)
  assert.equal((await item()).pendingCents, 300)
  assert.equal(await payments.sendRefund(x.worker, original), null)
  await pass()
  assert.equal(sent().length, 2)
  assert.deepEqual([(await item()).refundedNetCents, await free()], [1800, 200])

  // Polar answers 403 as well once nothing is left. That is no missing right, and the
  // refund made by hand is booked at once.
  await ask(200)
  sim.refund(order, 200)
  await approve()
  const count = sim.refunds.size
  await runPayments(x.worker, key, providers)
  assert.equal(sim.refunds.size, count)
  assert.deepEqual(
    [(await item()).refundedNetCents, (await item()).pendingCents, await free()],
    [2000, 0, 0],
  )
  const last = await service.board(x.other)
  assert.deepEqual([last.refunds, last.accounts[0]?.testReason], [[], null])
  const { rows: open } = await t.admin.query(
    "SELECT FROM billing.payment_delivery WHERE kind='refund' AND done_at IS NULL",
  )
  assert.equal(open.length, 0)
})
