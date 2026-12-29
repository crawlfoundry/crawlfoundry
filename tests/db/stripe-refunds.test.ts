import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { StartPayment, type PaymentCommand } from '@crawlfoundry/contracts/payments'
import { dashboard } from '@crawlfoundry/core'
import { paymentService, runPayments, stripeSimulator } from '@crawlfoundry/core/payments'
import { payments } from '@crawlfoundry/database'
import { setup, type TestSystem } from '../setup.ts'

const hour = 3_600_000
type Choice = 'approve' | 'reject' | 'transfer'

// A shop that sells through Stripe. Stripe keeps its answers as documented, and the
// tests move the noted times back instead of waiting for a day.
async function shop(t: TestSystem) {
  const { org, owner, other } = t.fixture
  const now = Date.now()
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [other.subject])
  await t.admin.query(
    `INSERT INTO billing.seller_profile SELECT gen_random_uuid(),1,true,'Test Verkauf','Testweg 1','10115','Berlin','DE','rechnung@seller.example',NULL,'12/345/67890',NULL,'regular',19,'RE',${now},operator_id FROM app.installation`,
  )
  await t.admin.query(
    `INSERT INTO billing.invoice_profile SELECT '${org}',1,'business','DE','Studio Nord GmbH','Allee 1','20095','Hamburg',NULL,NULL,NULL,NULL,'buch@nord.example',NULL,'de',${now},operator_id FROM app.installation`,
  )
  const worker = await t.worker()
  const sim = stripeSimulator()
  const providers = sim.providers()
  const key = randomBytes(32)
  const service = paymentService(t.app, { origin: 'https://app.example', key, providers })
  const accountId = randomUUID()
  const saved = await service.save(other, {
    id: accountId,
    provider: 'stripe',
    mode: 'test',
    version: 0,
    enable: true,
    key: sim.key,
  })
  assert.equal(saved.result, 'ok')
  assert.equal(saved.board.accounts[0]?.enabled, false)
  const enabled = await service.command(other, {
    action: 'enable',
    id: accountId,
    version: saved.board.accounts[0].version,
  })
  assert.equal(enabled.result, 'ok')
  assert.equal(enabled.board.accounts[0]?.enabled, true)
  const info = (await dashboard(t.app, owner)).directory?.organizations.find(
    (o) => o.organizationId === org,
  )
  assert.ok(info)
  const buyer = { ...owner, expectedAccess: info.accessRevision }
  const dispatch = () => runPayments(worker, key, providers)
  // Every open message is due, except a refund that waits for its next reading.
  const pass = async () => {
    await t.admin.query('UPDATE billing.payment_delivery SET due_at=1 WHERE done_at IS NULL')
    await dispatch()
  }
  const check = async () => {
    await t.admin.query("DELETE FROM billing.payment_delivery WHERE kind='check'")
    await payments.scheduleChecks(worker)
    await pass()
  }
  const free = async () => (await service.view(buyer, org, 1)).availableCents
  async function buy() {
    const order = {
      requestId: randomUUID(),
      accountId,
      netCents: 2000,
      grossCents: 2380,
      business: true,
      locale: 'de',
    }
    const made = await service.start(buyer, org, StartPayment.parse(order))
    assert.ok(made.ok)
    const { id } = made
    const payment = sim.pay(made.url.split('/').at(-1)!)
    await check()
    const start = await free()
    const item = async () => (await service.view(buyer, org, 1)).items.find((i) => i.id === id)!
    const wish = async () => (await service.board(other)).refunds.find((r) => r.id === id)
    async function ask(netCents = 500) {
      const { version } = await item()
      assert.equal((await service.refund(buyer, org, id, { version, netCents })).result, 'ok')
    }
    let transfers = 0
    async function decide(choice: Choice, checked?: boolean, version?: number) {
      const basis = { id, version: version ?? (await item()).version, note: 'geprüft', checked }
      const command: PaymentCommand =
        choice === 'transfer'
          ? { ...basis, action: 'refundByTransfer', reference: `Ref ${id} ${++transfers}` }
          : { ...basis, action: 'decideRefund', approve: choice === 'approve' }
      return (await service.command(other, command)).result
    }
    type Order = {
      id: string
      request: string
      refund_state: string | null
      refund_seen: boolean
      done_at: string | null
      refund_round: number
      refund_sends: number
      refund_absent_at: string | null
      outcome: string | null
    }
    const latest = async () =>
      (
        await t.admin.query<Order>(
          `SELECT *,substr(delivery_key,8) AS request FROM billing.payment_delivery
           WHERE kind='refund' AND object=$1 ORDER BY received_at DESC,id LIMIT 1`,
          [id],
        )
      ).rows[0]!
    const age = async (hours: number) => {
      await t.admin.query(
        `UPDATE billing.payment_delivery SET refund_first_at=refund_first_at-$2::bigint,
         refund_last_at=refund_last_at-$2::bigint,refund_absent_at=refund_absent_at-$2::bigint
         WHERE kind='refund' AND object=$1`,
        [id, hours * hour],
      )
    }
    // An order without an answer, and two late readings that find nothing.
    async function nothingFound() {
      await age(25)
      await pass()
      assert.equal((await latest()).refund_state, 'sent')
      await age(2)
      await pass()
      assert.equal((await latest()).refund_state, 'absent')
    }
    const refunds = () => [...sim.refunds.values()].filter((r) => r.payment_intent === payment)
    const keys = async () => {
      const { request } = await latest()
      return sim.requests.flatMap((r) =>
        r.path === '/v1/refunds' && r.key?.startsWith(request) ? [r.key.slice(request.length)] : [],
      )
    }
    const booked = async () => {
      const { refundedNetCents, pendingCents } = await item()
      return [refundedNetCents, pendingCents, start - (await free())]
    }
    return {
      id,
      payment,
      item,
      wish,
      ask,
      decide,
      order: latest,
      age,
      nothingFound,
      refunds,
      keys,
      booked,
    }
  }
  const events = async (id: string) =>
    (
      await t.admin.query<{ event: string; actor: string; at: string }>(
        "SELECT event,actor,at FROM app.system_event WHERE target=$1 AND event='refund_checked'",
        [id],
      )
    ).rows
  return {
    [Symbol.asyncDispose]: () => worker.close(),
    ...{ sim, worker, service, accountId, buyer, other, buy, pass, dispatch, check, events },
  }
}

await test('refunds at Stripe', async (s) => {
  await using t = await setup()
  await using x = await shop(t)
  const { sim, pass, check } = x

  await s.test('a clear refusal returns at once, approving again starts one new round', async () => {
    const p = await x.buy()
    await p.ask()
    sim.refundFaults.push({ status: 402 })
    assert.equal(await p.decide('approve'), 'ok')
    await pass()
    assert.partialDeepStrictEqual(await p.wish(), { failed: true, proof: 'none', decideAt: null })
    // Stripe would repeat its refusal for a day. Nobody asks it again by itself.
    await pass()
    assert.deepEqual(await p.keys(), [''])
    // Two people approve at the same time: one round, one order.
    const { version } = await p.item()
    const answers = await Promise.all([
      p.decide('approve', undefined, version),
      p.decide('approve', undefined, version),
    ])
    assert.deepEqual(answers.sort(), ['conflict', 'ok'])
    await pass()
    await pass()
    assert.deepEqual(await p.keys(), ['', ':1'])
    assert.equal(p.refunds().length, 1)
    assert.deepEqual(await p.booked(), [500, 0, 500])
    assert.deepEqual(await x.events(p.id), [])
  })

  await s.test('an error after the refund was made books that refund and orders none', async () => {
    for (const fault of [{ status: 500, executed: true }, 'lost'] as const) {
      const p = await x.buy()
      await p.ask()
      sim.refundFaults.push(fault)
      assert.equal(await p.decide('approve'), 'ok')
      await pass()
      assert.partialDeepStrictEqual(await p.order(), { refund_state: 'sent', outcome: null })
      await pass()
      assert.deepEqual(await p.keys(), [''])
      assert.equal(p.refunds().length, 1)
      assert.deepEqual(await p.booked(), [500, 0, 500])
      assert.equal(await p.wish(), undefined)
      // The answered request does not stand in the way of the next one.
      await p.ask()
      assert.partialDeepStrictEqual(await p.wish(), { proof: 'none' })
      assert.equal(await p.decide('approve'), 'ok')
      await pass()
      assert.deepEqual(await p.booked(), [1000, 0, 1000])
    }
  })

  await s.test('without an answer nothing can be decided until a person has looked', async () => {
    const p = await x.buy()
    await p.ask()
    sim.refundFaults.push({ status: 500 })
    assert.equal(await p.decide('approve'), 'ok')
    await pass()
    // The first attempt is not worth a word yet.
    assert.equal(await p.wish(), undefined)
    await pass()
    assert.deepEqual(await p.keys(), ['', ''])
    const shown = await p.wish()
    assert.equal(shown?.proof, 'waiting')
    assert.equal(shown.paymentId, p.payment)
    const wait = shown.decideAt! - Date.now()
    assert.ok(wait > 47 * hour && wait < 49 * hour, String(wait))
    for (const choice of ['approve', 'reject', 'transfer'] as const)
      assert.equal(await p.decide(choice, true), 'unresolved')
    // Giving up after an hour would allow a second order.
    await t.admin.query("UPDATE billing.payment_delivery SET attempts=9 WHERE kind='refund'")
    await pass()
    assert.partialDeepStrictEqual(await p.order(), { refund_state: 'sent', outcome: null })

    // After a day the key is a new request at Stripe, so the worker only reads.
    const sent = (await p.keys()).length
    sim.forgetKeys()
    await p.age(23.5)
    await pass()
    assert.equal((await p.order()).refund_absent_at, null)
    await p.age(1)
    await pass()
    assert.notEqual((await p.order()).refund_absent_at, null)
    // A second look right after the first proves nothing.
    await pass()
    assert.equal((await p.order()).refund_state, 'sent')
    assert.equal(await p.decide('transfer', true), 'unresolved')
    await p.age(2)
    await pass()
    assert.partialDeepStrictEqual(await p.order(), { refund_state: 'absent', outcome: 'failed' })
    assert.partialDeepStrictEqual(await p.wish(), { failed: true, proof: 'confirm', decideAt: null })

    // Nothing starts by itself, and the server insists on the confirmation.
    await pass()
    await check()
    assert.equal((await p.keys()).length, sent)
    assert.equal(await p.decide('approve'), 'unconfirmed')
    assert.equal(await p.decide('transfer'), 'unconfirmed')
    assert.equal(await p.decide('transfer', false), 'unconfirmed')
    assert.deepEqual(await x.events(p.id), [])
    const before = Date.now()
    assert.equal(await p.decide('approve', true), 'ok')
    const [looked, ...more] = await x.events(p.id)
    assert.equal(more.length, 0)
    assert.equal(looked?.actor, x.other.subject)
    assert.ok(Math.abs(Number(looked.at) - before) < 60_000)
    await pass()
    assert.equal((await p.keys()).at(-1), ':1')
    assert.equal((await p.keys()).length, sent + 1)
    assert.equal(p.refunds().length, 1)
    assert.deepEqual(await p.booked(), [500, 0, 500])
  })

  await s.test('a bank transfer needs the same proof and is booked once', async () => {
    const p = await x.buy()
    await p.ask()
    sim.refundFaults.push({ status: 503 })
    assert.equal(await p.decide('approve'), 'ok')
    await pass()
    assert.equal(await p.decide('transfer', true), 'unresolved')
    assert.deepEqual(await p.booked(), [0, 500, 500])
    await p.nothingFound()
    assert.equal(await p.decide('transfer'), 'unconfirmed')
    assert.deepEqual(await p.booked(), [0, 500, 500])
    // The server reads first. Without an answer from Stripe nothing is booked.
    sim.faults.push(503)
    await assert.rejects(p.decide('transfer', true))
    assert.equal(await p.decide('transfer', true), 'ok')
    assert.equal((await x.events(p.id)).length, 1)
    assert.deepEqual(await p.booked(), [500, 0, 500])
    assert.equal(p.refunds().length, 0)
    // The proof is used up. The next request starts afresh.
    await p.ask()
    assert.partialDeepStrictEqual(await p.wish(), { proof: 'none', failed: false })
    assert.equal(await p.decide('reject'), 'ok')
  })

  await s.test('a refund that turns up late is booked and stops everything else', async () => {
    const marked = async (p: Awaited<ReturnType<typeof x.buy>>) =>
      sim.refund(p.payment, 595, { crawl_foundry_refund: (await p.order()).request })
    // Between the first and the second reading.
    const p = await x.buy()
    await p.ask()
    sim.refundFaults.push({ status: 500 })
    assert.equal(await p.decide('approve'), 'ok')
    await pass()
    await p.age(25)
    await pass()
    assert.notEqual((await p.order()).refund_absent_at, null)
    await marked(p)
    await p.age(2)
    await pass()
    assert.deepEqual(await p.booked(), [500, 0, 500])
    assert.deepEqual(await p.keys(), [''])
    assert.equal(await p.wish(), undefined)

    // After both readings, right before the operator books a transfer.
    const q = await x.buy()
    await q.ask()
    sim.refundFaults.push({ status: 500 })
    assert.equal(await q.decide('approve'), 'ok')
    await pass()
    await q.nothingFound()
    await marked(q)
    assert.equal(await q.decide('transfer', true), 'refund_found')
    assert.deepEqual(await q.booked(), [0, 500, 500])
    await pass()
    assert.deepEqual(await q.booked(), [500, 0, 500])
    assert.equal(q.refunds().length, 1)
    // And right before a new round.
    const r = await x.buy()
    await r.ask()
    sim.refundFaults.push({ status: 500 })
    assert.equal(await r.decide('approve'), 'ok')
    await pass()
    await r.nothingFound()
    await marked(r)
    assert.equal(await r.decide('approve', true), 'ok')
    await pass()
    assert.deepEqual(await r.keys(), [''])
    assert.equal(r.refunds().length, 1)
    assert.deepEqual(await r.booked(), [500, 0, 500])
  })

  await s.test('a crash after sending counts as unknown, an old worker sends nothing', async () => {
    const p = await x.buy()
    await p.ask()
    assert.equal(await p.decide('approve'), 'ok')
    const first = await payments.claim(x.worker)
    assert.ok(first?.refund)
    assert.equal(await payments.sendRefund(x.worker, first), 0)
    assert.partialDeepStrictEqual(await p.order(), { refund_state: 'sent', refund_sends: 1 })
    assert.equal(await p.decide('transfer', true), 'unresolved')
    await t.admin.query('UPDATE billing.payment_delivery SET due_at=1 WHERE id=$1', [first.id])
    const second = await payments.claim(x.worker)
    assert.equal(second?.id, first.id)
    assert.equal(await payments.sendRefund(x.worker, first), null)
    await payments.answerRefund(x.worker, first, 'refused')
    await payments.recordRefundAttempt(x.worker, first, 2, 'missing_refunds_write', true)
    await assert.rejects(payments.recordRefundAttempt(t.app, first, 2, 'created', true))
    assert.partialDeepStrictEqual(await p.order(), { refund_state: 'sent', outcome: null })
    await pass()
    assert.equal(p.refunds().length, 1)
    assert.deepEqual(await p.booked(), [500, 0, 500])
  })

  await s.test('a late acknowledgement stays with its approval during the next lookup', async () => {
    const p = await x.buy()
    await p.ask()
    assert.equal(await p.decide('approve'), 'ok')
    const first = await payments.claim(x.worker)
    assert.ok(first?.refund)
    assert.equal(await payments.sendRefund(x.worker, first), 0)
    await t.admin.query('UPDATE billing.payment_delivery SET due_at=1 WHERE id=$1', [first.id])
    const next = await payments.claim(x.worker)
    assert.ok(next && next.id === first.id && next.attempts === first.attempts + 1)
    await payments.recordRefundAttempt(x.worker, first, 2, 'created', true)
    assert.equal(await payments.sendRefund(x.worker, next), null)
    await payments.answerRefund(x.worker, next, 'refused')
    await p.age(25)
    await pass()
    await p.age(2)
    await pass()
    assert.partialDeepStrictEqual(await p.order(), { refund_seen: true, outcome: null })
    assert.partialDeepStrictEqual(await p.wish(), { proof: 'waiting', decideAt: null })
    assert.equal(await p.decide('approve', true), 'unresolved')
    assert.deepEqual(await p.keys(), [])
    sim.refund(p.payment, 595, { crawl_foundry_refund: first.refund.id })
    await pass()
    assert.deepEqual(await p.booked(), [500, 0, 500])
  })

  await s.test('a denied refund returns immediately and one new approval pays once', async () => {
    for (const [status, reason] of [
      [401, 'invalid_key'],
      [403, 'missing_refunds_write'],
    ] as const) {
      const p = await x.buy()
      await p.ask()
      sim.refundFaults.push({ status })
      assert.equal(await p.decide('approve'), 'ok')
      await pass()
      assert.partialDeepStrictEqual(await p.wish(), { reason, failed: true, proof: 'none' })
      const board = await x.service.board(x.other)
      assert.partialDeepStrictEqual(board.accounts[0], { testReason: reason, enabled: true })
      assert.deepEqual(await p.booked(), [0, 500, 500])
      assert.equal(p.refunds().length, 0)
      await pass()
      assert.deepEqual(await p.keys(), [''])
      assert.equal(await p.decide('approve'), 'ok')
      await x.dispatch()
      assert.equal(p.refunds().length, 1)
      await pass()
      assert.deepEqual(await p.keys(), ['', ':1'])
      assert.equal(p.refunds().length, 1)
      assert.deepEqual(await p.booked(), [500, 0, 500])
      assert.equal(await p.wish(), undefined)
      assert.equal((await x.service.board(x.other)).accounts[0]?.testReason, null)
    }
  })

  await s.test('an attempt Stripe never ran leaves the earlier one as it was', async () => {
    const p = await x.buy()
    await p.ask()
    sim.refundFaults.push({ status: 429 })
    assert.equal(await p.decide('approve'), 'ok')
    await pass()
    assert.partialDeepStrictEqual(await p.order(), {
      refund_state: null,
      refund_sends: 0,
      outcome: null,
    })
    sim.refundFaults.push({ status: 500 }, { status: 403 }, { status: 401 })
    await pass()
    await pass()
    assert.partialDeepStrictEqual(await p.wish(), { proof: 'waiting', reason: 'missing_refunds_write' })
    await pass()
    assert.partialDeepStrictEqual(await p.wish(), { proof: 'waiting', reason: 'invalid_key' })
    assert.partialDeepStrictEqual(await p.order(), { refund_state: 'sent', refund_sends: 1 })
    assert.equal(await p.decide('transfer', true), 'unresolved')
    sim.faults.push(401)
    await pass()
    assert.partialDeepStrictEqual(await p.order(), { refund_state: 'sent', refund_sends: 1 })
    assert.equal(await p.decide('approve'), 'unresolved')
    // The next attempt gets no answer again, so the old reason no longer holds.
    await pass()
    assert.partialDeepStrictEqual(await p.wish(), { proof: 'waiting', reason: null })
    sim.forgetKeys()
    await pass()
    assert.equal(p.refunds().length, 1)
  })

  await s.test('a refund made by hand at Stripe is booked before anyone decides again', async () => {
    const p = await x.buy()
    await p.ask()
    sim.refund(p.payment, 2380)
    sim.refundFaults.push({ status: 400 })
    assert.equal(await p.decide('approve'), 'ok')
    await pass()
    assert.deepEqual(await p.booked(), [2000, 0, 2000])
    assert.equal(await p.wish(), undefined)
    assert.equal(p.refunds().length, 1)
  })

  await s.test('a dispute in between does not open a second way to the same money', async () => {
    const p = await x.buy()
    await p.ask()
    sim.refundFaults.push({ status: 500 })
    assert.equal(await p.decide('approve'), 'ok')
    await pass()
    const bank = sim.dispute(p.payment)
    await check()
    assert.equal((await p.item()).pendingCents, 0)
    const sent = (await p.keys()).length
    await pass()
    // The request is gone, so nothing is ordered any more. Its answer is still looked for.
    assert.equal((await p.keys()).length, sent)
    assert.partialDeepStrictEqual(await p.order(), { refund_state: 'sent', outcome: null })
    const old = (await p.order()).id
    sim.dispute(p.payment, 'won', bank)
    await check()
    await p.ask()
    assert.partialDeepStrictEqual(await p.wish(), { proof: 'waiting', failed: false })
    assert.equal(await p.decide('approve', true), 'unresolved')
    await p.nothingFound()
    assert.partialDeepStrictEqual(await p.wish(), { proof: 'confirm' })
    assert.equal(await p.decide('approve'), 'unconfirmed')
    assert.equal(await p.decide('approve', true), 'ok')
    await pass()
    assert.notEqual((await p.order()).id, old)
    assert.equal(p.refunds().length, 1)
    assert.deepEqual(await p.booked(), [500, 0, 500])
  })

  await s.test('an earlier order that shows up last stops the one that follows it', async () => {
    const p = await x.buy()
    await p.ask()
    sim.refundFaults.push({ status: 500 })
    assert.equal(await p.decide('approve'), 'ok')
    await pass()
    const { request } = await p.order()
    const disputed = async () => {
      const bank = sim.dispute(p.payment)
      await check()
      sim.dispute(p.payment, 'won', bank)
      await check()
    }
    await disputed()
    await p.nothingFound()
    await p.ask(800)
    assert.equal(await p.decide('approve', true), 'ok')
    // The bank still works on the first one, so it cannot be booked yet.
    sim.refundStates.push('pending')
    const late = sim.refund(p.payment, 595, { crawl_foundry_refund: request })
    await pass()
    assert.deepEqual(await p.keys(), [])
    assert.partialDeepStrictEqual(await p.wish(), { proof: 'waiting', decideAt: null })
    for (const choice of ['approve', 'reject'] as const)
      assert.equal(await p.decide(choice, true), 'unresolved')
    assert.equal(await p.decide('transfer', true), 'refund_found')
    // Also not for a request after the next dispute.
    await disputed()
    await p.ask(800)
    assert.equal(await p.decide('approve', true), 'unresolved')

    sim.refundTo(late, 'succeeded')
    await check()
    assert.deepEqual(await p.booked(), [500, 300, 800])
    assert.partialDeepStrictEqual(await p.wish(), { netCents: 300, proof: 'none' })
    assert.equal(await p.decide('approve'), 'ok')
    await pass()
    assert.deepEqual(await p.booked(), [800, 0, 800])
    assert.equal(p.refunds().length, 2)
  })

  await s.test('a pending refund found in a new round still counts as open', async () => {
    const p = await x.buy()
    await p.ask()
    sim.refundFaults.push({ status: 500 })
    assert.equal(await p.decide('approve'), 'ok')
    await pass()
    await p.nothingFound()
    assert.equal(await p.decide('approve', true), 'ok')
    sim.refundStates.push('pending')
    const late = sim.refund(p.payment, 595, { crawl_foundry_refund: (await p.order()).request })
    await pass()
    assert.partialDeepStrictEqual(await p.order(), { refund_state: 'sent', refund_round: 1 })
    const bank = sim.dispute(p.payment)
    await check()
    sim.dispute(p.payment, 'won', bank)
    await check()
    await p.ask()
    assert.equal(await p.decide('approve', true), 'unresolved')
    // The bank refuses it for good. Only now the money may leave another way.
    sim.refundTo(late, 'failed')
    await check()
    assert.equal(await p.decide('approve'), 'ok')
    await pass()
    assert.deepEqual(await p.booked(), [500, 0, 500])
  })

  await s.test('only the operator learns what was ordered at Stripe', async () => {
    const p = await x.buy()
    await p.ask()
    for (const call of [
      () => t.app.read(x.buyer, (tx) => payments.orderedRefunds(tx, p.id)),
      () => t.app.write(x.buyer, (tx) => payments.recheck(tx, p.id)),
    ])
      await assert.rejects(call())
    assert.equal(await t.app.read(x.other, (tx) => payments.orderedRefunds(tx, p.id)), null)
    assert.equal((await x.service.board(x.other)).reviews.length, 0)
  })
})

await test('the key stays while an order at Stripe is open, also half a year after the purchase', async () => {
  await using t = await setup()
  await using x = await shop(t)
  const { sim, pass, check } = x
  const change = async (action: 'retire' | 'forget') => {
    const { accounts } = await x.service.board(x.other)
    const { version } = accounts.find((a) => a.id === x.accountId)!
    return (await x.service.command(x.other, { action, id: x.accountId, version })).result
  }
  const waiting = async () => {
    const p = await x.buy()
    await p.ask()
    sim.refundFaults.push({ status: 500 })
    assert.equal(await p.decide('approve'), 'ok')
    await pass()
    // The dispute takes the request back, so the purchase itself looks settled.
    const bank = sim.dispute(p.payment)
    await check()
    sim.dispute(p.payment, 'won', bank)
    await check()
    assert.equal((await p.item()).pendingCents, 0)
    return p
  }
  const paid = await waiting()
  const failed = await waiting()
  assert.equal(await change('retire'), 'ok')
  await t.admin.query(
    'UPDATE billing.checkout SET created_at=created_at-15638400000,expires_at=expires_at-15638400000,paid_at=paid_at-15638400000',
  )
  // Nobody knows what became of the orders.
  assert.equal(await change('forget'), 'in_use')
  // Both turn up and are still pending, so there is nothing to book.
  const found = []
  for (const p of [paid, failed]) {
    sim.refundStates.push('pending')
    found.push(sim.refund(p.payment, 595, { crawl_foundry_refund: (await p.order()).request }))
  }
  await pass()
  for (const p of [paid, failed])
    assert.partialDeepStrictEqual(await p.order(), {
      refund_state: 'sent',
      refund_seen: true,
      outcome: null,
      done_at: null,
    })
  assert.equal(await change('forget'), 'in_use')
  const swept = async () => {
    await t.admin.query(
      "UPDATE billing.payment_delivery SET done_at=1 WHERE kind='refund' AND done_at IS NOT NULL",
    )
    await payments.sweep(x.worker)
    const { rows } = await t.admin.query<{ object: string }>(
      "SELECT object FROM billing.payment_delivery WHERE kind='refund'",
    )
    return rows.map((r) => r.object).sort()
  }
  assert.deepEqual(await swept(), [paid.id, failed.id].sort())

  // The daily check still reads both purchases and learns the end of each.
  sim.refundTo(found[0]!, 'succeeded')
  await check()
  assert.deepEqual((await paid.booked()).slice(0, 2), [500, 0])
  assert.equal(await change('forget'), 'in_use')
  assert.deepEqual(await swept(), [failed.id])
  sim.refundTo(found[1]!, 'failed')
  await check()
  assert.deepEqual((await failed.booked()).slice(0, 2), [0, 0])
  assert.deepEqual(await swept(), [])
  assert.equal(await change('forget'), 'ok')
})
