import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { dashboard, policy } from '@crawlfoundry/core'
import { paymentService, polarSimulator, runPayments } from '@crawlfoundry/core/payments'
import { openDatabase, payments, type Database, type Principal } from '@crawlfoundry/database'
import { setup, type TestSystem } from '../setup.ts'

// Without a seller and invoice details no sale of our own can be ordered.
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
const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
type Value = string | number | null
const quote = (v: Value) =>
  v === null ? 'NULL' : typeof v === 'number' ? String(v) : `'${v.replaceAll("'", "''")}'`
type Money = { net: number; tax: number }

async function prepare(t: TestSystem) {
  const { org, foreignOrg, owner, other, reader } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [other.subject])
  await t.admin.query("SELECT set_config('cf.epoch',$1,false)", [t.epoch])
  let app = t.app
  const first = await t.worker()
  let worker = first
  const run = async (db: Database, who: Principal | null, name: string, ...args: Value[]) => {
    const text = `SELECT billing.${name}(${args.map(quote).join(',')}) AS value`
    const query = async (tx: { execute(q: string): Promise<{ rows: unknown[] }> }) => {
      const [row] = (await tx.execute(text)).rows as { value: unknown }[]
      return row?.value
    }
    if (who) return db.write(who, (tx) => query(tx as never))
    return db === worker ? db.process((tx) => query(tx as never)) : db.entry((tx) => query(tx as never))
  }
  const signed = async (who: typeof owner, team = org) => {
    const info = (await dashboard(app, who)).directory?.organizations.find(
      (o) => o.organizationId === team,
    )
    assert.ok(info)
    return { ...who, expectedAccess: info.accessRevision }
  }
  const save = (
    id: string,
    version: number,
    provider: string,
    mode: string,
    reference: string,
    seller: string,
  ) =>
    run(
      t.app,
      other,
      'save_payment_account',
      id,
      version,
      provider,
      mode,
      reference,
      seller,
      'sealed-key',
      '1234',
      'sealed-hook',
      provider === 'polar' ? 'product' : null,
    )
  const enable = async (id: string) => {
    assert.equal(await run(t.app, other, 'record_payment_test', id, 1, 'ok'), true)
    assert.equal(await run(t.app, other, 'change_payment_account', id, 1, 'enable'), 'ok')
  }
  const state = async (team = org) => {
    const { rows } = await t.admin.query<{ s: Record<string, number | boolean> }>(
      'SELECT billing.reconciliation($1,(extract(epoch FROM clock_timestamp())*1000)::bigint) AS s',
      [team],
    )
    assert.equal(rows[0]!.s.matched, true)
    return rows[0]!.s
  }
  // What the adapter derives from the provider's current state.
  const purchase = (
    account: { id: string; provider: string; reference: string; mode?: string },
    checkoutId: string,
    m: Money,
    paymentId = 'pay_' + randomUUID(),
    at = Date.now(),
  ) => {
    const base = {
      provider: account.provider,
      mode: account.mode ?? 'test',
      account: account.reference,
      checkoutId,
      paymentId,
      occurredAt: at,
      pack: {
        netCents: m.net,
        taxCents: m.tax,
        grossCents: m.net + m.tax,
        currency: 'EUR',
        priceVersion: 1,
        taxVersion: account.provider === 'stripe' ? 'de-19' : 'polar',
      },
    }
    const send = async (eventId: string, extra: object) => {
      const receipt = { ...base, eventId, refundedGrossCents: 0, ...extra }
      return run(worker, null, 'receive_payment', account.id, JSON.stringify(receipt), sha(receipt))
    }
    return {
      paymentId,
      pay: () => send('pay:' + paymentId, { action: 'pay', feeCents: null }),
      // What one refund returned. The same reference is the same refund.
      refund: (
        gross: number,
        net: number | null = null,
        refundId?: string,
        refundRef = `${paymentId}:${gross}`,
      ) =>
        send('refund:' + refundRef, {
          action: 'refund',
          refundRef,
          refundedGrossCents: gross,
          ...(net === null ? {} : { refundedNetCents: net }),
          ...(refundId && { refundId }),
        }),
      // The provider reports this refund as failed.
      failed: (refundRef: string, refundId?: string) =>
        send('refund-failed:' + refundRef, {
          action: 'cancelRefund',
          refundRef,
          ...(refundId && { refundId }),
        }),
      dispute: (action: 'dispute' | 'win' | 'lose', id: string, contested = m.net + m.tax) =>
        send(`dispute:${id}:${action}`, { action, disputeId: id, disputedGrossCents: contested }),
    }
  }
  const tax = (net: number) => Math.round(net * 0.19)
  const order = async (account: string, net: number, ours = false, by = owner, team = org) => {
    const who = await signed(by, team)
    const made = (await run(
      app,
      who,
      'begin_checkout',
      team,
      randomUUID(),
      net,
      account,
      ours ? net + tax(net) : null,
      'true',
    )) as { id: string; error?: string }
    assert.equal(made.error, undefined)
    assert.equal(await run(app, who, 'bind_session', team, made.id, 'cs_' + made.id), true)
    return made.id
  }
  await run(t.app, other, 'approve_sales', 'Steuerberater, 20.12.')
  assert.equal(await run(t.app, other, 'save_seller', 0, JSON.stringify(seller)), 'ok')
  assert.equal(
    await run(t.app, await signed(owner), 'save_invoice_profile', org, 0, JSON.stringify(company)),
    'ok',
  )
  const use = (nextApp: Database, nextWorker: Database) => {
    app = nextApp
    worker = nextWorker
  }
  return {
    [Symbol.asyncDispose]: () => first.close(),
    use,
    org,
    foreignOrg,
    owner,
    other,
    reader,
    worker,
    run,
    signed,
    save,
    enable,
    state,
    purchase,
    order,
  }
}

await test('payment providers', async (s) => {
  await using t = await setup({}, { own: true })
  await using x = await prepare(t)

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
    'only a business with complete details buys, and nothing real is sold before the tax side is cleared',
    async () => {
      const live = randomUUID()
      const trial = randomUUID()
      await x.save(live, 0, 'polar', 'live', 'org-terms', 'polar')
      await x.run(t.app, x.other, 'record_payment_test', live, 1, 'ok')
      await x.save(trial, 0, 'polar', 'test', 'org-trial', 'polar')
      await x.enable(trial)
      const mine = await x.signed(x.owner)
      const buy = (account: string, company = 'true') =>
        x.run(t.app, mine, 'begin_checkout', x.org, randomUUID(), 1000, account, null, company)
      const book = () =>
        x.run(
          t.app,
          x.other,
          'operator_payment',
          x.org,
          x.owner.subject,
          randomUUID(),
          1000,
          1190,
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
        const made = (await buy(trial)) as { id: string }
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
        await x.run(t.app, x.other, 'approve_sales', 'Steuerberater, 20.12.')

        assert.deepEqual(await buy(trial, 'false'), { error: 'business_only' })
        await kind('private')
        assert.deepEqual(
          [await buy(trial), await book()],
          [{ error: 'business_only' }, { error: 'business_only' }],
        )
        await t.admin.query('DELETE FROM billing.invoice_profile WHERE organization_id=$1', [x.org])
        // Polar asks for name and address itself, our own invoice needs them here.
        assert.deepEqual(await book(), { error: 'details_missing' })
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
      await assert.rejects(
        x.run(t.app, mine, 'begin_checkout', x.foreignOrg, randomUUID(), 1000, id, null, 'true'),
      )
      await assert.rejects(
        x.run(
          t.app,
          await x.signed(x.reader),
          'begin_checkout',
          x.org,
          randomUUID(),
          1000,
          id,
          null,
          'true',
        ),
      )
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
      // Approving again repeats the same request, not a second one.
      assert.equal(await decide(true), 'ok')
      assert.equal(await claim(), null)
      await t.admin.query('UPDATE billing.payment_delivery SET due_at=1 WHERE id=$1', [job.id])
      assert.partialDeepStrictEqual(await claim(), { id: job.id, attempts: 1, refund: { id: hold } })
      await x.run(x.worker, null, 'finish_delivery', job.id, 'failed')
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
      const id = await x.order(polar.id, 5000, false, x.other, team)
      const p = x.purchase(polar, id, { net: 5000, tax: 950 })
      assert.equal(await p.pay(), 'applied')
      assert.deepEqual(await ways(), all('5000'))
      const mine = await x.signed(x.other, team)
      assert.equal(await x.run(app, mine, 'request_refund', team, id, 1, 5001), 'unavailable')
      assert.equal(await x.run(app, mine, 'request_refund', team, id, 1, 1250), 'ok')
      assert.deepEqual(await ways(), all('3750'))
      assert.equal(await reserve(3751), 'balance')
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

// Webhook, return and daily check reach the same payment through four workers. Each has
// read the paid order before the first one books it.
await test('webhook, return and daily check meet: the payment posts once', async () => {
  await using t = await setup({}, { own: true })
  await using x = await prepare(t)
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

// The whole way through the adapter: Polar refuses for an hour, takes the refund the
// second time, returns it weeks later, and the customer asks once more.
await test('a refund survives a provider that refuses and a bank that sends it back', async () => {
  await using t = await setup({}, { own: true })
  await using x = await prepare(t)
  const sim = polarSimulator()
  const { polar } = sim.providers()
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
    product: sim.product,
  })
  assert.equal(saved.result, 'ok')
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
    await runPayments(x.worker, key, { polar })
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
  const approve = async () => {
    const { refunds } = await service.board(x.other)
    const { result } = await service.command(x.other, {
      action: 'decideRefund',
      id: made.id,
      version: refunds[0]!.version,
      approve: true,
      note: 'geprüft',
    })
    assert.equal(result, 'ok')
  }
  await check()
  assert.equal(await free(), 2000)
  sim.correctTax(order)
  await check()
  assert.equal(await free(), 2000)

  await ask(500)
  await approve()
  for (let i = 0; i < 8; i++) {
    sim.faults.push(403)
    await pass()
  }
  sim.faults.length = 0
  const [refused] = (await service.board(x.other)).refunds
  assert.deepEqual([refused?.id, refused?.failed], [made.id, true])
  assert.equal(await free(), 1500)
  await approve()
  await pass()
  const sent = () => [...sim.refunds.values()].filter((r) => r.amount === 500)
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
  await pass()
  await check()
  assert.equal(sent().length, 2)
  assert.deepEqual(
    [(await item()).refundedNetCents, (await item()).pendingCents, await free()],
    [500, 0, 1500],
  )
  assert.equal((await service.board(x.other)).reviews.length, 0)
})
