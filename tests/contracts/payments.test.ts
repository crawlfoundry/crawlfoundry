import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from 'pg'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import {
  PaymentAccountResult,
  PaymentBoard,
  PaymentCommand,
  PaymentSetups,
  PaymentStatus,
  PaymentView,
  RefundAnswer,
  StartedPayment,
} from '@crawlfoundry/contracts/payments'
import { policy } from '@crawlfoundry/core'
import { polarSimulator, stripeSimulator } from '@crawlfoundry/core/payments'
import { openDatabase } from '@crawlfoundry/database'
import { local } from '../../tools/local.ts'
import { account } from '../checkout.ts'
import { expectProblem, login } from '../client.ts'
import { ok } from '../features.ts'

type Site = Awaited<ReturnType<typeof local>>
async function prepare(t: Site) {
  const client = new Client({ connectionString: t.urls.migrate })
  await client.connect()
  try {
    await client.query(
      'UPDATE app.installation SET operator_id=(SELECT id FROM auth."user" WHERE email=$1)',
      ['editor@demo.example'],
    )
  } finally {
    await client.end()
  }
}
async function until<T>(read: () => Promise<T>, done: (value: T) => boolean) {
  for (let i = 0; i < 100; i++) {
    const value = await read()
    if (done(value)) return value
    await delay(100)
  }
  throw new Error('Not reached in time')
}

await test('a simulated purchase runs from the order to the balance, with and without messages of the provider', async () => {
  const sim = polarSimulator()
  await using t = await local({ worker: false, payments: { providers: sim.providers(), page: sim } })
  await prepare(t)
  await using worker = {
    db: await openDatabase({ url: t.urls.worker, role: 'worker', epoch: t.epoch, policy }),
    async [Symbol.asyncDispose]() {
      await this.db.close()
    },
  }

  const owner = await account(t)
  const cookie = await login(t, 'editor')
  const root = t.origin + '/api/v1/'
  const { identity } = Dashboard.parse(
    await ok(await fetch(root + 'dashboard', { headers: { cookie } })),
  )
  const operator = (path = '', body?: unknown) =>
    fetch(root + 'operator/payments' + path, {
      headers: {
        cookie,
        origin: t.origin,
        'content-type': 'application/json',
        'X-Crawl-Session': identity.session,
      },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    })

  // ---------- Operator ----------
  const id = randomUUID()
  const save = async (extra: object) =>
    PaymentAccountResult.parse(
      await ok(
        await operator('/account', {
          id,
          provider: 'polar',
          mode: 'test',
          version: 0,
          enable: true,
          ...extra,
        }),
      ),
    )
  assert.equal((await save({ key: 'polar_oat_wrong' })).result, 'auth')
  assert.equal((await save({})).result, 'secret_required')
  const preview = PaymentAccountResult.parse(
    await ok(
      await operator('/check', {
        id,
        provider: 'polar',
        mode: 'test',
        version: 0,
        key: sim.key,
      }),
    ),
  )
  assert.deepEqual(preview.check?.products, [{ id: sim.product, name: 'Balance' }])
  assert.equal(preview.board.accounts.length, 0)
  const denied = await save({ key: sim.key, product: randomUUID() })
  assert.deepEqual([denied.result, denied.board.accounts[0]?.enabled], ['invalid', false])
  // No webhook secret: a local installation has no public address.
  const stored = await save({ version: denied.board.accounts[0]!.version, product: sim.product })
  assert.equal(stored.result, 'ok')
  assert.equal(stored.board.accounts[0]?.enabled, false)
  const setup = PaymentSetups.parse(await ok(await operator('/setup')))
  const polar = setup.find((s) => s.accountId === id)!
  assert.equal(setup.length, 4)
  assert.equal(polar.next, 'enable')
  assert.partialDeepStrictEqual(polar.steps[0], { state: 'done', reason: 'write_unproven' })
  assert.equal(polar.publicWebhook, false)
  assert.equal(polar.steps.find((s) => s.id === 'webhook')?.state, 'skipped')
  const command = PaymentCommand.parse({ action: 'provision', id, version: polar.version })
  assert.equal(PaymentCommand.safeParse({ ...command, version: 0 }).success, false)
  assert.equal(PaymentCommand.safeParse({ ...command, hookSecret: 'unexpected' }).success, false)
  assert.ok(polar.steps[0]?.copy.some((c) => c.value === 'products:write'))
  assert.ok(!polar.steps[0]?.copy.some((c) => c.value.startsWith('webhook')))
  const provisioned = PaymentAccountResult.parse(await ok(await operator('/command', command)))
  assert.equal(provisioned.result, 'ok')
  assert.partialDeepStrictEqual(provisioned.board.accounts[0], {
    product: sim.product,
    hookSet: false,
    enabled: false,
    version: polar.version,
  })
  assert.ok(sim.requests.every((r) => r.method === 'GET' && !r.path.includes('webhook')))
  const saved = PaymentAccountResult.parse(
    await ok(await operator('/command', { action: 'enable', id, version: polar.version })),
  )
  assert.deepEqual(
    [saved.result, saved.board.accounts[0]?.enabled, saved.board.hookPrefix],
    ['ok', true, null],
  )
  assert.ok(!JSON.stringify(saved).includes(sim.key))
  const view = async () => PaymentView.parse(await ok(await owner.call('payments/page/1')))
  const start = await view()
  assert.deepEqual([start.accounts.map((a) => a.provider), start.total], [['polar'], 0])

  // ---------- Order, pay, come back ----------
  const order = async (netCents: number, extra: object = {}) =>
    StartedPayment.parse(
      await ok(
        await owner.call('payments', {
          requestId: randomUUID(),
          accountId: id,
          netCents,
          grossCents: null,
          business: true,
          locale: 'de',
          ...extra,
        }),
      ),
    )
  const requestId = randomUUID()
  const returnPath = '/o/studio-nord/funds'
  const made = await order(2000, { requestId, business: false, returnPath })
  assert.ok(made.ok)
  const after = PaymentSetups.parse(await ok(await operator('/setup')))
  assert.partialDeepStrictEqual(after.find((s) => s.accountId === id)?.steps[0], {
    state: 'done',
    reason: null,
  })
  assert.deepEqual(await order(2000, { requestId }), { ok: false, reason: 'conflict' })
  const again = await order(2000, { requestId, business: false, returnPath: '/jobs' })
  assert.ok(again.ok)
  assert.equal(again.url, made.url)
  const session = made.url.split('/').at(-1)!
  const check = async (purchase: string, body: object = {}) =>
    PaymentStatus.parse(await ok(await owner.call(`payments/${purchase}/check`, body)))
  const cancelled = new URL(String(sim.checkout(session)?.return_url))
  assert.equal(cancelled.searchParams.get('checkout'), made.id)
  assert.equal(cancelled.pathname, returnPath)
  await expectProblem(await owner.call(`payments/${randomUUID()}/check`, {}), 404)
  const pending = await check(made.id, { claimCelebration: true })
  assert.partialDeepStrictEqual(pending, {
    state: 'checking',
    returnPath,
    before: null,
    after: null,
    paidCents: null,
    creditedCents: 0,
    celebrate: false,
  })
  for (const field of ['notCharged', 'accountId', 'paymentId', 'session', 'beneficiary'])
    assert.ok(!(field in pending))
  // Coming back without paying changes nothing.
  assert.equal((await check(made.id)).state, 'checking')
  await delay(300)
  assert.equal((await view()).availableCents, start.availableCents)
  const payment = sim.pay(session)
  const { rows } = await sql(t, 'DELETE FROM billing.payment_delivery RETURNING id')
  assert.ok(rows.length > 0)
  assert.equal(
    (
      await until(
        () => check(made.id),
        (s) => s.state === 'paid',
      )
    ).usable,
    true,
  )
  const receipt = await check(made.id, { claimCelebration: true })
  assert.partialDeepStrictEqual(receipt, {
    paidCents: 2380,
    creditedCents: 2000,
    bonusCents: 0,
    before: { availableCents: start.availableCents },
    after: { availableCents: start.availableCents + 2000 },
    celebrate: false,
  })
  const bought = await view()
  assert.equal(bought.availableCents, start.availableCents + 2000)
  assert.deepEqual([bought.items[0]?.grossCents, bought.items[0]?.refundableCents], [2380, 2000])

  // ---------- A signed message alone, twice, forged, late and of another tool ----------
  const [shown] = PaymentBoard.parse(await ok(await operator())).accounts
  await save({ version: shown!.version, hookSecret: sim.hookSecret })
  const send = ({ body, headers }: ReturnType<typeof sim.message>, hook = shown!.hook) =>
    fetch(t.origin + '/api/payments/' + hook, { method: 'POST', headers, body })
  const second = await order(5000)
  assert.ok(second.ok)
  const paidOrder = sim.pay(second.url.split('/').at(-1)!)
  const data = { id: paidOrder, checkout_id: second.url.split('/').at(-1)! }
  const forged = sim.message('whsec_' + Buffer.alloc(24, 1).toString('base64'), 'order.paid', data)
  await expectProblem(await send(forged), 403)
  await expectProblem(
    await send(sim.message(sim.hookSecret, 'order.paid', data, { at: Date.now() - 400_000 })),
    403,
  )
  await expectProblem(await send(sim.message(sim.hookSecret, 'order.paid', data), randomUUID()), 404)
  const message = sim.message(sim.hookSecret, 'order.paid', data)
  for (let i = 0; i < 3; i++) assert.equal((await send(message)).status, 204)
  await until(view, (v) => v.availableCents === start.availableCents + 7000)
  const foreign = sim.foreignOrder()
  assert.equal(
    (
      await send(
        sim.message(sim.hookSecret, 'order.paid', { id: foreign.order, checkout_id: foreign.checkout }),
      )
    ).status,
    204,
  )

  // ---------- Refund on request ----------
  const item = (await view()).items.find((i) => i.id === made.id)!
  const refund = async (netCents: number) =>
    RefundAnswer.parse(
      await ok(await owner.call(`payments/${made.id}/refund`, { version: item.version, netCents })),
    )
  assert.equal((await refund(2500)).result, 'unavailable')
  assert.equal((await refund(500)).result, 'ok')
  const board = PaymentBoard.parse(await ok(await operator()))
  assert.deepEqual(
    board.refunds.map((r) => [r.netCents, r.grossCents]),
    [[500, 595]],
  )
  const decide = await operator('/command', {
    action: 'decideRefund',
    id: made.id,
    version: board.refunds[0]!.version,
    approve: true,
    note: 'Nicht benötigt',
  })
  assert.equal(PaymentAccountResult.parse(await ok(decide)).result, 'ok')
  const back = await until(view, (v) =>
    v.items.some((i) => i.id === made.id && i.refundedNetCents === 500 && i.pendingCents === 0),
  )
  assert.equal(back.availableCents, start.availableCents + 6500)
  assert.partialDeepStrictEqual(await check(made.id), {
    before: receipt.before,
    after: receipt.after,
    refundedGrossCents: 595,
    refundedNetCents: 500,
    celebrate: false,
  })
  // Nothing of the other tool arrived, nothing waits for a person.
  assert.equal(PaymentBoard.parse(await ok(await operator())).reviews.length, 0)

  // The provider may already have returned the full amount when the first message arrives.
  const small = await order(500, { business: false })
  assert.ok(small.ok)
  const checkout = small.url.split('/').at(-1)!
  const paid = sim.pay(checkout)
  const returned = sim.refund(paid, 500)
  const notice = sim.message(sim.hookSecret, 'refund.updated', { id: returned, order_id: paid })
  for (let i = 0; i < 2; i++) assert.equal((await send(notice)).status, 204)
  const reconciled = await until(view, (v) =>
    v.items.some((i) => i.id === small.id && i.refundedNetCents === 500 && i.pendingCents === 0),
  )
  assert.equal(reconciled.availableCents, back.availableCents)
  for (const kind of ['order.paid', 'order.refunded']) {
    const late = sim.message(sim.hookSecret, kind, { id: paid, checkout_id: checkout })
    assert.equal((await send(late)).status, 204)
  }
  await until(
    () =>
      sql(
        t,
        `SELECT kind FROM billing.payment_delivery
       WHERE object IN ($1,$2) AND done_at IS NOT NULL AND outcome='applied'`,
        [checkout, 'order:' + paid],
      ),
    (result) => result.rowCount === 3,
  )
  const receipts = await sql(
    t,
    `SELECT c.net,c.tax,c.gross,c.refunded_gross,c.refund_cents,
      array_agg(e.receipt->>'action' ORDER BY e.receipt->>'action') AS actions,
      count(DISTINCT e.xmin::text)::int AS transactions
     FROM billing.checkout c JOIN billing.checkout_event e ON e.checkout_id=c.id
     WHERE c.id=$1 AND e.status='applied' GROUP BY c.id`,
    [small.id],
  )
  assert.deepEqual(receipts.rows, [
    {
      net: 500,
      tax: 95,
      gross: 595,
      refunded_gross: 595,
      refund_cents: 0,
      actions: ['pay', 'refund'],
      transactions: 1,
    },
  ])
  assert.equal((await view()).availableCents, back.availableCents)

  // ---------- Only the daily check: no message, nobody came back ----------
  const third = await order(1000)
  assert.ok(third.ok)
  sim.pay(third.url.split('/').at(-1)!)
  await sql(t, 'SELECT 1')
  const { payments } = await import('@crawlfoundry/database')
  await payments.scheduleChecks(worker.db)
  await until(view, (v) => v.availableCents === start.availableCents + 7500)
  const { rows: open } = await sql(
    t,
    "SELECT outcome FROM billing.payment_delivery WHERE outcome IN ('failed','quarantined')",
  )
  assert.deepEqual(open, [])

  // ---------- Limits ----------
  await assert.rejects(order(1234))
  await expectProblem(await owner.call('payments/page/1', undefined, t.fixture.foreignOrg), 403)
  const ownerBoard = await fetch(root + 'operator/payments', {
    headers: { cookie: await login(t, 'owner') },
  })
  await expectProblem(ownerBoard, 403)
  assert.ok(payment)
})
await test('our own sale through Stripe: the promised total, a bank debit, a signed message and a refund', async () => {
  const sim = stripeSimulator()
  await using t = await local({ worker: false, payments: { providers: sim.providers() } })
  await prepare(t)
  const now = Date.now()
  await sql(
    t,
    `INSERT INTO billing.seller_profile SELECT gen_random_uuid(),1,true,'Test Verkauf','Testweg 1','10115','Berlin','DE','rechnung@seller.example',NULL,'12/345/67890',NULL,'regular',19,'RE',${now},operator_id FROM app.installation`,
  )
  await sql(
    t,
    `INSERT INTO billing.invoice_profile SELECT '${t.fixture.org}',1,'business','DE','Studio Nord GmbH','Allee 1','20095','Hamburg',NULL,NULL,NULL,NULL,'buch@nord.example',NULL,'de',${now},operator_id FROM app.installation`,
  )
  const owner = await account(t)
  const cookie = await login(t, 'editor')
  const root = t.origin + '/api/v1/'
  const { identity } = Dashboard.parse(
    await ok(await fetch(root + 'dashboard', { headers: { cookie } })),
  )
  const operator = (path = '', body?: unknown) =>
    fetch(root + 'operator/payments' + path, {
      headers: {
        cookie,
        origin: t.origin,
        'content-type': 'application/json',
        'X-Crawl-Session': identity.session,
      },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    })
  const id = randomUUID()
  const saved = PaymentAccountResult.parse(
    await ok(
      await operator('/account', {
        id,
        provider: 'stripe',
        mode: 'test',
        version: 0,
        enable: true,
        key: sim.key,
        hookSecret: sim.hookSecret,
      }),
    ),
  )
  assert.deepEqual([saved.result, saved.board.accounts[0]?.seller], ['ok', 'operator'])
  assert.equal(saved.board.accounts[0]?.enabled, false)
  const enabled = PaymentAccountResult.parse(
    await ok(
      await operator('/command', { action: 'enable', id, version: saved.board.accounts[0].version }),
    ),
  )
  assert.equal(enabled.result, 'ok')
  assert.equal(enabled.board.accounts[0]?.enabled, true)
  const view = async () => PaymentView.parse(await ok(await owner.call('payments/page/1')))
  const start = await view()
  const quote = start.quotes.find((q) => q.netCents === 5000)
  assert.equal(quote?.grossCents, 5950)
  const order = async (grossCents: number) =>
    StartedPayment.parse(
      await ok(
        await owner.call('payments', {
          requestId: randomUUID(),
          accountId: id,
          netCents: 5000,
          grossCents,
          business: true,
          locale: 'de',
        }),
      ),
    )
  assert.deepEqual(await order(5000), { ok: false, reason: 'price_changed' })
  const made = await order(5950)
  assert.ok(made.ok)
  const session = made.url.split('/').at(-1)!
  const send = ({ body, headers }: ReturnType<typeof sim.message>) =>
    fetch(t.origin + '/api/payments/' + saved.board.accounts[0]!.hook, { method: 'POST', headers, body })
  // The debit is announced, the money is not there yet.
  sim.pay(session, { way: 'processing' })
  assert.equal(
    (await send(sim.message(sim.hookSecret, 'checkout.session.completed', { id: session }))).status,
    204,
  )
  await delay(500)
  assert.equal((await view()).availableCents, start.availableCents)
  const payment = sim.pay(session)
  const arrived = sim.message(sim.hookSecret, 'checkout.session.async_payment_succeeded', {
    id: session,
  })
  for (let i = 0; i < 2; i++) assert.equal((await send(arrived)).status, 204)
  const [item] = (await until(view, (v) => v.availableCents === start.availableCents + 5000)).items
  assert.deepEqual([item?.taxCents, item?.grossCents, item?.seller], [950, 5950, 'operator'])

  assert.equal(
    RefundAnswer.parse(
      await ok(
        await owner.call(`payments/${made.id}/refund`, { version: item!.version, netCents: 1000 }),
      ),
    ).result,
    'ok',
  )
  const [asked] = PaymentBoard.parse(await ok(await operator())).refunds
  await ok(
    await operator('/command', {
      action: 'decideRefund',
      id: made.id,
      version: asked!.version,
      approve: true,
      note: 'Nicht benötigt',
    }),
  )
  await until(view, (v) => v.items[0]?.refundedNetCents === 1000 && v.items[0].pendingCents === 0)
  assert.equal((await view()).availableCents, start.availableCents + 4000)
  assert.equal(sim.refunds.size, 1)
  assert.equal(PaymentBoard.parse(await ok(await operator())).reviews.length, 0)

  // Weeks later the bank sends the refund back: the customer has the balance again.
  const [refund] = sim.refunds.keys()
  sim.refundTo(refund!, 'failed')
  assert.equal(
    (await send(sim.message(sim.hookSecret, 'refund.failed', { id: refund!, payment_intent: payment })))
      .status,
    204,
  )
  const again = await until(view, (v) => v.items[0]?.refundedNetCents === 0)
  assert.equal(again.availableCents, start.availableCents + 5000)

  // This time the operator sends the money and books the bank reference once.
  const byBank = async (reference: string) => {
    const [wish] = PaymentBoard.parse(await ok(await operator())).refunds
    const answer = await operator('/command', {
      action: 'refundByTransfer',
      id: made.id,
      version: wish!.version,
      reference,
      note: 'Karte abgelaufen',
    })
    return PaymentAccountResult.parse(await ok(answer)).result
  }
  const request = async () => {
    const [shown] = (await view()).items
    assert.equal(
      RefundAnswer.parse(
        await ok(
          await owner.call(`payments/${made.id}/refund`, { version: shown!.version, netCents: 1000 }),
        ),
      ).result,
      'ok',
    )
  }
  await request()
  assert.equal(await byBank('Ref 4711'), 'ok')
  await request()
  assert.equal(await byBank('REF  4711'), 'bank_used')
  const end = await view()
  assert.deepEqual(
    [end.availableCents, end.items[0]?.refundedNetCents, end.items[0]?.pendingCents],
    [start.availableCents + 3000, 1000, 1000],
  )
  assert.equal(sim.refunds.size, 1)
  assert.equal(PaymentBoard.parse(await ok(await operator())).reviews.length, 0)
})
async function sql(t: Site, query: string, values: string[] = []) {
  const client = new Client({ connectionString: t.urls.migrate })
  await client.connect()
  try {
    return await client.query(query, values)
  } finally {
    await client.end()
  }
}
