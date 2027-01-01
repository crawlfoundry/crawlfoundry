import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { policy } from '@crawlfoundry/core'
import { paymentService, polarSimulator, runPayments } from '@crawlfoundry/core/payments'
import { openDatabase } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { preparePayments } from './payment-setup.ts'

await test('only an observed outcome ends an unpaid checkout, and late money still posts', async () => {
  await using t = await setup({}, { own: true })
  await using x = await preparePayments(t)
  const sim = polarSimulator()
  const providers = sim.providers()
  const key = randomBytes(32)
  const service = paymentService(t.app, { origin: 'https://app.example', key, providers })
  const accountId = randomUUID()
  const saved = await service.save(x.other, {
    id: accountId,
    version: 0,
    mode: 'test',
    provider: 'polar',
    product: sim.product,
    key: sim.key,
    hookSecret: sim.hookSecret,
  })
  const account = saved.board.accounts[0]!
  const enabled = await service.command(x.other, {
    action: 'enable',
    id: accountId,
    version: account.version,
  })
  assert.equal(enabled.result, 'ok')
  const buyer = await x.signed(x.owner)
  const foreign = await x.order(accountId, 1000, false, x.other, x.foreignOrg)
  for (const id of [foreign, randomUUID()])
    await assert.rejects(service.status(buyer, x.org, id, true, true), { code: 'not_found' })
  await assert.rejects(x.run(t.app, buyer, 'note_payment_state', randomUUID(), 1, foreign, 'expired'), {
    code: 'forbidden',
  })
  for (const state of ['failed', 'expired', 'review'] as const) {
    const made = await service.start(buyer, x.org, {
      requestId: randomUUID(),
      accountId,
      netCents: 500,
      grossCents: null,
      business: false,
      locale: 'de',
      returnPath: '/o/unknown/w/no-site/keywords',
    })
    assert.ok(made.ok)
    const session = made.url.split('/').at(-1)!
    await t.admin.query(
      'UPDATE billing.checkout SET created_at=created_at-172800000,expires_at=expires_at-172800000 WHERE id=$1',
      [made.id],
    )
    const remote = sim.checkout(session)!
    const metadata = remote.metadata
    if (state === 'review') remote.metadata = {}
    else remote.status = state
    assert.equal((await service.status(buyer, x.org, made.id, true)).state, 'checking')
    await runPayments(x.worker, key, providers)
    const outcome = await service.status(buyer, x.org, made.id, false, true)
    assert.partialDeepStrictEqual(outcome, {
      state,
      paidCents: null,
      creditedCents: 0,
      celebrate: false,
      returnPath: null,
    })
    assert.ok(!('notCharged' in outcome))
    remote.metadata = metadata
    const id = sim.pay(session)
    const message = sim.message(sim.hookSecret, 'order.paid', { id, checkout_id: session })
    await service.receive(account.hook, new Headers(message.headers), message.body)
    await runPayments(x.worker, key, providers)
    assert.equal((await service.status(buyer, x.org, made.id, false)).state, 'paid')
    // A previous row has no historical readings. The amount still comes from the ledger.
    await t.admin.query('UPDATE billing.checkout SET credit_snapshot=NULL WHERE id=$1', [made.id])
    assert.partialDeepStrictEqual(await service.status(buyer, x.org, made.id, false), {
      creditedCents: 500,
      before: null,
      after: null,
      celebrate: false,
    })
  }
})

await test('payment sales', async (s) => {
  await using t = await setup({}, { own: true })
  await using x = await preparePayments(t)

  await s.test(
    'a private Polar checkout credits only the net amount and never confirms a business',
    async () => {
      const sim = polarSimulator({ taxRate: 7 })
      const providers = sim.providers()
      const key = randomBytes(32)
      const service = paymentService(t.app, { origin: 'https://app.example', key, providers })
      const accountId = randomUUID()
      const saved = await service.save(x.other, {
        id: accountId,
        version: 0,
        mode: 'test',
        provider: 'polar',
        product: sim.product,
        key: sim.key,
      })
      assert.equal(saved.result, 'ok')
      const enabled = await service.command(x.other, {
        action: 'enable',
        id: accountId,
        version: saved.board.accounts[0]!.version,
      })
      assert.equal(enabled.result, 'ok')
      const buyer = await x.signed(x.owner)
      const view = () => service.view(buyer, x.org, 1)
      const order = {
        requestId: randomUUID(),
        accountId,
        netCents: 1700,
        grossCents: null,
        business: false,
        locale: 'de',
      } as const
      const start = Number((await x.state()).balanceCents)
      await t.admin.query("UPDATE billing.invoice_profile SET kind='private' WHERE organization_id=$1", [
        x.org,
      ])
      try {
        const before = await view()
        assert.equal(before.privateBuyer, true)
        assert.ok(before.accounts.some((a) => a.id === accountId))
        const made = await service.start(buyer, x.org, order)
        assert.ok(made.ok)
        assert.deepEqual(await service.start(buyer, x.org, order), made)
        for (const change of [{ business: true }, { netCents: 1800 }]) {
          assert.deepEqual(await service.start(buyer, x.org, { ...order, ...change }), {
            ok: false,
            reason: 'conflict',
          })
        }
        assert.equal(
          sim.requests.filter((r) => r.method === 'POST' && r.path === '/v1/checkouts/').length,
          1,
        )
        const { rows } = await t.admin.query(
          'SELECT net, tax, gross, business_at FROM billing.checkout WHERE id=$1',
          [made.id],
        )
        assert.deepEqual(rows, [{ net: 1700, tax: null, gross: null, business_at: null }])
        assert.equal((await x.state()).balanceCents, start)
        sim.pay(made.url.split('/').at(-1)!)
        await service.status(buyer, x.org, made.id, true)
        await runPayments(x.worker, key, providers)
        const paid = await view()
        assert.equal(paid.privateBuyer, true)
        assert.equal(paid.confirmed, false)
        assert.partialDeepStrictEqual(
          paid.items.find((i) => i.id === made.id),
          {
            netCents: 1700,
            taxCents: 119,
            grossCents: 1819,
            refundableCents: 1700,
          },
        )
        assert.equal((await x.state()).balanceCents, start + 1700)
      } finally {
        await t.admin.query(
          "UPDATE billing.invoice_profile SET kind='business' WHERE organization_id=$1",
          [x.org],
        )
      }
    },
  )

  await s.test(
    'the operator books a bank transfer without joining the organization, once per bank reference',
    async () => {
      const { rows } = await t.admin.query(
        'SELECT FROM app.membership WHERE organization_id=$1 AND user_id=$2',
        [x.org, x.other.subject],
      )
      assert.equal(rows.length, 0)
      const start = Number((await x.state()).balanceCents)
      const request = randomUUID()
      const book = (id: string, by = x.other, received = 11900) =>
        x.run(
          t.app,
          by,
          'operator_payment',
          x.org,
          x.owner.subject,
          id,
          10000,
          received,
          'c'.repeat(64),
          Date.now() - 1000,
          'Überweisung vom 23.12.',
        )
      assert.equal(((await book(randomUUID(), x.other, 10000)) as { error: string }).error, 'amount')
      assert.deepEqual(await book(request), { id: request })
      assert.deepEqual(await book(request), { id: request })
      const bill = await t.admin.query(
        'SELECT kind,net,gross FROM billing.invoice WHERE checkout_id=$1',
        [request],
      )
      assert.deepEqual(bill.rows, [{ kind: 'invoice', net: 10000, gross: 11900 }])
      assert.deepEqual(await book(randomUUID()), { error: 'conflict' })
      await assert.rejects(book(randomUUID(), x.owner))
      assert.equal((await x.state()).balanceCents, start + 10000)
      const log = await t.admin.query("SELECT actor FROM app.system_event WHERE event='payment_bank'")
      assert.deepEqual(log.rows, [{ actor: x.other.subject }])
    },
  )

  await s.test(
    'only Polar accepts private buyers and custom amounts, and live sales still need approval',
    async () => {
      const live = randomUUID()
      const trial = randomUUID()
      await x.save(live, 0, 'polar', 'live', 'org-terms', 'polar')
      await x.run(t.app, x.other, 'record_payment_test', live, 1, 'ok')
      await x.save(trial, 0, 'polar', 'test', 'org-trial', 'polar')
      await x.enable(trial)
      const mine = await x.signed(x.owner)
      const buy = (
        account: string,
        company: string | null = 'true',
        cents = 1000,
        gross: number | null = null,
        request = randomUUID(),
      ) => x.run(t.app, mine, 'begin_checkout', x.org, request, cents, account, gross, company)
      const book = (cents = 1000) =>
        x.run(
          t.app,
          x.other,
          'operator_payment',
          x.org,
          x.owner.subject,
          randomUUID(),
          cents,
          (cents * 119) / 100,
          '9'.repeat(64),
          Date.now() - 1000,
          'Überweisung',
        )
      const kind = (value: string) =>
        t.admin.query('UPDATE billing.invoice_profile SET kind=$2 WHERE organization_id=$1', [
          x.org,
          value,
        ])
      const {
        rows: [saved],
      } = await t.admin.query<{ profile: object }>(
        'SELECT to_jsonb(p) AS profile FROM billing.invoice_profile p WHERE organization_id=$1',
        [x.org],
      )
      await assert.rejects(x.run(t.app, x.owner, 'approve_sales', 'selbst'))
      try {
        await x.run(t.app, x.other, 'approve_sales', null)
        assert.equal(
          await x.run(t.app, x.other, 'change_payment_account', live, 1, 'enable'),
          'not_ready',
        )
        assert.deepEqual(await book(), { error: 'unavailable' })
        const request = randomUUID()
        const made = (await buy(trial, 'true', 1000, null, request)) as { id: string }
        assert.deepEqual(await buy(trial, 'false', 1000, null, request), { error: 'conflict' })
        const { rows } = await t.admin.query(
          'SELECT business_at IS NOT NULL AS confirmed FROM billing.checkout WHERE id=$1',
          [made.id],
        )
        assert.deepEqual(rows, [{ confirmed: true }])

        await x.run(t.app, x.other, 'approve_sales', 'Steuerberater, 20.12.')
        assert.equal(await x.run(t.app, x.other, 'change_payment_account', live, 1, 'enable'), 'ok')
        // Taking the note back also stops an account that is already on.
        await x.run(t.app, x.other, 'approve_sales', null)
        assert.deepEqual(await buy(live), { error: 'unavailable' })
        assert.deepEqual(await buy(live, 'false', 500), { error: 'unavailable' })
        await x.run(t.app, x.other, 'approve_sales', 'Steuerberater, 20.12.')

        for (const amount of [400, 501, 20100]) await assert.rejects(buy(trial, 'false', amount))
        await assert.rejects(buy(trial, 'false', 500, 595))
        assert.deepEqual(await buy(trial, null), { error: 'business_only' })
        assert.ok(((await buy(trial, 'false', 600)) as { id?: string }).id)
        await assert.rejects(book(1700))
        await assert.rejects(x.run(t.app, x.other, 'transfer_quote', x.org, 1700))
        for (const seller of ['operator', 'stripe']) {
          const stripe = randomUUID()
          assert.equal(await x.save(stripe, 0, 'stripe', 'test', 'acct_' + seller, seller), 'ok')
          await x.enable(stripe)
          assert.deepEqual(await buy(stripe, 'false', 1000, seller === 'operator' ? 1190 : null), {
            error: 'business_only',
          })
          assert.deepEqual(await buy(stripe, 'true', 1700, seller === 'operator' ? 2023 : null), {
            error: 'unavailable',
          })
        }
        await kind('private')
        assert.ok(((await buy(trial, 'false', 20000)) as { id?: string }).id)
        assert.deepEqual(
          [await buy(trial), await book()],
          [{ error: 'business_only' }, { error: 'business_only' }],
        )
        await t.admin.query('DELETE FROM billing.invoice_profile WHERE organization_id=$1', [x.org])
        // Polar asks for name and address itself, our own invoice needs them here.
        assert.deepEqual(await book(), { error: 'details_missing' })
        assert.ok(((await buy(trial, 'false', 500)) as { id?: string }).id)
        assert.equal(((await buy(trial)) as { error?: string }).error, undefined)
      } finally {
        await x.run(t.app, x.other, 'approve_sales', 'Steuerberater, 20.12.')
        await t.admin.query(
          'INSERT INTO billing.invoice_profile SELECT * FROM jsonb_populate_record(NULL::billing.invoice_profile,$1) ON CONFLICT (organization_id) DO UPDATE SET kind=excluded.kind',
          [JSON.stringify(saved?.profile)],
        )
      }
    },
  )

  await s.test(
    'foreign teams, readers and other roles are refused, an account works without a webhook',
    async () => {
      const id = randomUUID()
      assert.equal(
        await x.run(
          t.app,
          x.other,
          'save_payment_account',
          id,
          0,
          'polar',
          'live',
          'org-live',
          'polar',
          'sealed-key',
          '1234',
          null,
          'product',
        ),
        'ok',
      )
      await x.run(t.app, x.other, 'record_payment_test', id, 1, 'ok')
      // The provider's consent is a dated note. It never blocks.
      assert.equal(await x.run(t.app, x.other, 'change_payment_account', id, 1, 'enable'), 'ok')
      assert.equal(
        await x.run(t.app, x.other, 'change_payment_account', id, 2, 'approve', 'Zusage vom 20.12.'),
        'ok',
      )
      const mine = await x.signed(x.owner)
      const reader = await x.signed(x.reader)
      for (const business of ['true', 'false']) {
        await assert.rejects(
          x.run(t.app, mine, 'begin_checkout', x.foreignOrg, randomUUID(), 1000, id, null, business),
        )
        await assert.rejects(
          x.run(t.app, reader, 'begin_checkout', x.org, randomUUID(), 1000, id, null, business),
        )
      }
      await assert.rejects(
        x.run(t.app, mine, 'begin_checkout', x.org, randomUUID(), 1234, id, null, 'true'),
      )
      await assert.rejects(x.run(t.app, x.owner, 'payment_accounts'))
      await assert.rejects(x.run(t.app, null, 'claim_delivery'))
      await assert.rejects(x.run(x.worker, null, 'payment_accounts'))
      await assert.rejects(t.app.entry((tx) => tx.execute('SELECT sealed FROM billing.payment_account')))
    },
  )

  await s.test(
    'a closed book stops new orders and spending, never money on its way in or back',
    async () => {
      const stripe = { id: randomUUID(), provider: 'stripe', reference: 'acct_paused' }
      await x.save(stripe.id, 0, 'stripe', 'test', stripe.reference, 'operator')
      await x.enable(stripe.id)
      // A closed book reports nothing as spendable, so this reads what is booked.
      const free = async () => {
        const now = await x.state()
        return Number(now.balanceCents) - Number(now.blockedCents) - Number(now.reservedCents)
      }
      const start = await free()
      const id = await x.order(stripe.id, 1000, true)
      const p = x.purchase(stripe, id, { net: 1000, tax: 190 })
      // A test database always counts as open, so the case closes the shared answer
      // itself: the same as a paused installation or a revoked seller approval.
      const { rows } = await t.admin.query<{ def: string }>(
        "SELECT pg_get_functiondef('billing.book_open(uuid)'::regprocedure) AS def",
      )
      await t.admin.query(
        'CREATE OR REPLACE FUNCTION billing.book_open(team uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT false $$',
      )
      try {
        await assert.rejects(x.order(stripe.id, 1000, true))
        await assert.rejects(t.admin.query('SELECT billing.lock_book($1)', [x.org]))
        assert.equal(await p.pay(), 'applied')
        assert.equal(await free(), start + 1000)
        const mine = await x.signed(x.owner)
        assert.equal(await x.run(t.app, mine, 'request_refund', x.org, id, 1, 300), 'ok')
        assert.equal(await x.run(t.app, x.other, 'decide_refund', id, 2, 'false', 'noch offen'), 'ok')
        assert.equal(await p.dispute('dispute', 'dp_closed'), 'applied')
        assert.equal(await free(), start)
        assert.equal(await p.dispute('lose', 'dp_closed'), 'applied')
        assert.partialDeepStrictEqual(await x.run(t.app, mine, 'payment_status', x.org, id), {
          dispute: 'lost',
          refundedNetCents: 1000,
          after: { availableCents: 0 },
        })
        assert.equal(await p.dispute('win', 'dp_closed'), 'applied')
        assert.equal(await free(), start + 1000)
        assert.equal(await p.refund(1190), 'applied')
        assert.equal(await free(), start)
      } finally {
        await t.admin.query(rows[0]!.def)
      }
      assert.ok(await x.order(stripe.id, 1000, true))
    },
  )

  // Last case: from here on the throwaway database is a real cloud. test_profile
  // is always true in a test database and would hide rules that only hold there.
  await s.test(
    'in the real cloud a refund request locks its own amount, a disputed payment stops everything',
    async () => {
      await t.admin.query('ALTER TABLE app.installation DISABLE TRIGGER service_mode_fixed')
      await t.admin.query("UPDATE app.installation SET service_mode='cloud'")
      await t.admin.query('ALTER TABLE app.installation ENABLE TRIGGER service_mode_fixed')
      await t.admin.query(
        'CREATE OR REPLACE FUNCTION billing.test_profile() RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT false $$',
      )
      const open = (role: 'app' | 'worker') =>
        openDatabase({
          url: t.urls[role],
          role,
          epoch: t.epoch,
          policy,
          serviceMode: 'cloud',
          onError: () => {},
        })
      await using hosted = {
        app: await open('app'),
        worker: await open('worker'),
        async [Symbol.asyncDispose]() {
          await Promise.all([this.app.close(), this.worker.close()])
        },
      }
      const { app, worker } = hosted
      // Only with a second step the operator of a hosted installation gets in.
      await t.admin.query('UPDATE auth."user" SET "twoFactorEnabled"=true WHERE id=$1', [
        x.other.subject,
      ])
      x.use(app, worker)
      const team = x.foreignOrg
      const number = async (text: string) =>
        (await t.admin.query<{ v: string | null }>(`SELECT (${text})::text AS v`, [team])).rows[0]!.v
      const now = '(extract(epoch FROM clock_timestamp())*1000)::bigint'
      // Every way to spend asks one of these. Keyword data in the Cloud brings the third.
      const cloud =
        (await number(
          "($1::uuid IS NOT NULL AND to_regprocedure('billing.cloud_balance(uuid,uuid,bigint)') IS NOT NULL)",
        )) === 'true'
      const ways = async () => [
        await number(`billing.reconciliation($1,${now})->>'availableCents'`),
        await number(`billing.purchase_funds($1,${now})->>'availableCents'`),
        ...(cloud
          ? [await number(`billing.cloud_balance($1,(SELECT epoch FROM app.installation),${now})`)]
          : []),
      ]
      const all = (cents: string) => Array.from({ length: cloud ? 3 : 2 }, () => cents)
      const reserve = (cents: number) =>
        number(
          `billing.purchase_reserve($1,'audit',gen_random_uuid(),'${x.other.subject}',${cents},1,${now})`,
        )
      assert.deepEqual(await ways(), all('0'))
      const polar = { id: randomUUID(), provider: 'polar', reference: 'org_cloud', mode: 'live' }
      assert.equal(
        await x.run(
          app,
          x.other,
          'save_payment_account',
          polar.id,
          0,
          'polar',
          'live',
          polar.reference,
          'polar',
          'sealed',
          '1234',
          null,
          'product',
        ),
        'ok',
      )
      await x.run(app, x.other, 'record_payment_test', polar.id, 1, 'ok')
      assert.equal(await x.run(app, x.other, 'change_payment_account', polar.id, 1, 'enable'), 'ok')
      const mine = await x.signed(x.other, team)
      const request = randomUUID()
      const buy = () => x.run(app, mine, 'begin_checkout', team, request, 500, polar.id, null, 'false')
      const small = (await buy()) as { id: string }
      assert.ok(small.id)
      assert.equal(await x.run(app, mine, 'bind_session', team, small.id, 'cs_' + small.id), true)
      const service = paymentService(app, {
        key: randomBytes(32),
        origin: 'https://app.example',
        providers: {},
      })
      const status = (id: string) => service.status(mine, team, id, true, true)
      const privatePayment = x.purchase(polar, small.id, { net: 500, tax: 95 })
      assert.equal((await status(small.id)).celebrate, false)
      assert.equal(await privatePayment.pay(), 'applied')
      assert.equal(await privatePayment.pay(), 'applied')
      const receipts = await Promise.all([status(small.id), status(small.id)])
      assert.equal(receipts.filter((r) => r.celebrate).length, 1)
      assert.partialDeepStrictEqual(await status(small.id), {
        state: 'paid',
        paidCents: 595,
        creditedCents: 500,
        before: { availableCents: 0, balanceCents: 0 },
        after: { availableCents: 500, balanceCents: 500 },
        celebrate: false,
      })
      // Repeating the original order still works after Polar has filled in the tax.
      assert.partialDeepStrictEqual(await buy(), {
        id: small.id,
        session: 'cs_' + small.id,
        taxCents: 95,
      })
      assert.deepEqual(await ways(), all('500'))
      assert.equal(await privatePayment.refund(595, 500), 'applied')
      assert.equal(await privatePayment.refund(595, 500), 'applied')
      assert.deepEqual(await ways(), all('0'))

      const id = await x.order(polar.id, 5000, false, x.other, team)
      const p = x.purchase(polar, id, { net: 5000, tax: 950 })
      assert.equal(await p.pay(), 'applied')
      assert.deepEqual(await ways(), all('5000'))
      assert.equal(await x.run(app, mine, 'request_refund', team, id, 1, 5001), 'unavailable')
      assert.equal(await x.run(app, mine, 'request_refund', team, id, 1, 1250), 'ok')
      assert.deepEqual(await ways(), all('3750'))
      assert.equal(await reserve(3751), 'balance')
      assert.partialDeepStrictEqual(await status(id), { pendingCents: 1250, celebrate: false })
      // The approved refund on its way to Polar changes nothing for the rest.
      assert.equal(await x.run(app, x.other, 'decide_refund', id, 2, 'true', 'Kulanz'), 'ok')
      assert.deepEqual(await ways(), all('3750'))
      const { rows } = await t.admin.query<{ hold: string }>(
        'SELECT refund_hold AS hold FROM billing.checkout WHERE id=$1',
        [id],
      )
      assert.equal(await p.refund(1488, 1250, rows[0]!.hold), 'applied')
      assert.deepEqual(await ways(), all('3750'))
      assert.equal(await p.dispute('dispute', 'dp_cloud'), 'applied')
      assert.partialDeepStrictEqual(await status(id), {
        dispute: 'open',
        refundedNetCents: 1250,
        after: { balanceCents: 5000, availableCents: 5000 },
        celebrate: false,
      })
      assert.equal((await ways())[0], '0')
      assert.equal(await reserve(1), 'balance')
      // The refund comes back meanwhile. Its amount stays frozen with the rest until the case is won.
      assert.equal(await p.failed(p.paymentId + ':1488'), 'applied')
      assert.equal((await ways())[0], '0')
      assert.equal(await reserve(1), 'balance')
      assert.equal(await p.dispute('win', 'dp_cloud'), 'applied')
      assert.deepEqual(await ways(), all('5000'))
      assert.equal(await p.refund(1488, 1250, undefined, 're_again'), 'applied')
      assert.deepEqual(await ways(), all('3750'))
      assert.equal(await reserve(3750), 'ok')
      assert.equal((await ways())[0], '0')
      // A dispute about a purchase that is already used up still stops the next one.
      const more = await x.order(polar.id, 2000, false, x.other, team)
      assert.equal(await x.purchase(polar, more, { net: 2000, tax: 380 }).pay(), 'applied')
      assert.deepEqual(await ways(), all('2000'))
      assert.equal(await p.dispute('dispute', 'dp_spent'), 'applied')
      assert.equal((await ways())[0], '0')
      assert.equal(await reserve(1), 'balance')
      assert.equal(await p.dispute('win', 'dp_spent'), 'applied')
      assert.deepEqual(await ways(), all('2000'))
    },
  )
})
