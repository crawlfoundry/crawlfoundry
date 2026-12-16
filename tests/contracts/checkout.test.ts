import assert from 'node:assert/strict'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { receivePayment } from '@crawlfoundry/core'
import { test } from 'node:test'
import { BillingProfile } from '@crawlfoundry/contracts/checkout'
import { local } from '../../tools/local.ts'
import { expectProblem } from '../client.ts'
import { account } from '../checkout.ts'
import { ok } from '../features.ts'

await test('sample checkout binds the payer and terms and posts only a confirmed purchase, refund or dispute', async () => {
  await using site = await local({ simulatePayments: true, worker: false })
  const { call, book, submit, action } = await account(site)
  const { org, foreignOrg } = site.fixture
  assert.deepEqual(BillingProfile.parse(await ok(await call('billing-profile'))), {
    organizationId: org,
    sampleCheckout: true,
  })
  await expectProblem(await call('checkouts/1', undefined, org, 'f'.repeat(64)), 403)
  const before = await book()
  const initial = before.reconciliation.balanceCents
  const pack = before.packs[0]
  assert.ok(pack)
  assert.equal(pack.grossCents, 1190)
  const cmd = { action: 'create', pack, confirmed: true, requestId: randomUUID() }
  await expectProblem(await call('checkouts', { ...cmd, confirmed: false }), 400)
  await expectProblem(await call('checkouts', { ...cmd, pack: { ...pack, taxVersion: 'changed' } }), 409)
  await expectProblem(await call('checkouts', cmd, foreignOrg), 403)
  const [first, duplicate] = await Promise.all([submit(cmd), submit(cmd)])
  assert.deepEqual(first, duplicate)
  await expectProblem(await call('checkouts', { ...cmd, pack: before.packs[1] }), 409)
  const { id } = first
  const created = await book()
  assert.equal(created.total, 1)
  assert.equal(created.items[0]?.paidAt, null)
  assert.equal(created.reconciliation.balanceCents, initial)
  const paid = await action(id, 'pay')
  assert.equal(paid.reconciliation.balanceCents, initial + 1000)
  assert.equal(paid.items[0]?.refundableCents, 1000)
  await expectProblem(await call('checkouts', { action: 'pay', id, confirmed: true, version: 0 }), 409)
  const hold = await action(id, 'requestRefund', 225)
  assert.equal(hold.items[0]?.pendingCents, 225)
  assert.equal(hold.reconciliation.availableCents, initial + 775)
  assert.equal(hold.reconciliation.blockedCents, 225)
  const release = await action(id, 'cancelRefund')
  assert.equal(release.reconciliation.blockedCents, 0)
  assert.equal(release.reconciliation.balanceCents, initial + 1000)
  await action(id, 'requestRefund', 215)
  const partial = await action(id, 'refund')
  assert.equal(partial.items[0]?.reversedCents, 215)
  assert.equal(partial.reconciliation.balanceCents, initial + 785)
  const dispute = await action(id, 'dispute')
  assert.equal(dispute.reconciliation.blockedCents, 785)
  assert.equal(dispute.reconciliation.availableCents, initial)
  const loss = await action(id, 'lose')
  assert.equal(loss.reconciliation.balanceCents, initial)
  const won = await action(id, 'win')
  assert.equal(won.reconciliation.balanceCents, initial + 785)
  assert.equal(won.items[0]?.refundableCents, 785)
  await action(id, 'requestRefund', 785)
  const all = await action(id, 'refund')
  assert.equal(all.reconciliation.balanceCents, initial)
  assert.equal(all.items[0]?.refundedGrossCents, 1190)
  assert.equal(all.items[0]?.reversedCents, 1000)
})

await test('checkout is disabled by default even for billing owners', async () => {
  await using site = await local({ worker: false })
  const { call } = await account(site)
  assert.deepEqual(BillingProfile.parse(await ok(await call('billing-profile'))), {
    organizationId: site.fixture.org,
    sampleCheckout: false,
  })
  await expectProblem(await call('checkouts/1'), 404)
  await expectProblem(
    await call('checkouts', { action: 'pay', id: randomUUID(), confirmed: true, version: 0 }),
    404,
  )
})

await test('receipt delivery verifies payer, terms and signature, applies refunds cumulatively and isolates conflicting replays', async () => {
  await using site = await local({ simulatePayments: true, worker: false })
  const { book, submit } = await account(site)
  const { call } = await account(site, 'reader')
  await expectProblem(await call('checkouts/1'), 403)
  const before = await book()
  const initial = before.reconciliation.balanceCents
  const pack = before.packs[2]
  assert.ok(pack)
  assert.equal(pack.grossCents, 5950)
  const cmd = { action: 'create', pack, confirmed: true, requestId: randomUUID() }
  await expectProblem(await call('checkouts', cmd), 403)
  const { id } = await submit(cmd)
  const created = (await book()).items[0]
  assert.ok(created)
  const payment = {
    provider: 'sample',
    mode: 'test',
    account: 'sample-eu',
    paymentId: randomUUID(),
    checkoutId: id,
    pack,
    occurredAt: created.createdAt,
    refundId: null,
    refundedGrossCents: 0,
    action: 'pay',
    eventId: randomUUID(),
    feeCents: 179,
  }
  const key = randomBytes(32)
  const sign = (payload: unknown, timestamp = Date.now()) => {
    const body = JSON.stringify(payload)
    return {
      timestamp,
      body,
      signature: createHmac('sha256', key)
        .update(String(timestamp) + '.' + body)
        .digest('hex'),
    }
  }
  const deliver = (payload: unknown) => receivePayment(site.db, key, sign(payload))
  await assert.rejects(receivePayment(site.db, randomBytes(32), sign(payment)), { code: 'forbidden' })
  await assert.rejects(receivePayment(site.db, key, sign(payment, Date.now() - 300001)), {
    code: 'forbidden',
  })
  await assert.rejects(deliver({ ...payment, account: 'unknown' }), { code: 'invalid_request' })
  await assert.rejects(deliver({ ...payment, mode: 'live' }), { code: 'invalid_request' })
  assert.equal(
    await deliver({ ...payment, pack: { ...pack, priceVersion: 2 }, eventId: randomUUID() }),
    'quarantined',
  )
  assert.equal(
    await deliver({ ...payment, occurredAt: created.createdAt - 1, eventId: randomUUID() }),
    'quarantined',
  )
  const refund = (refundedGrossCents: number) => ({
    ...payment,
    refundedGrossCents,
    feeCents: null,
    action: 'refund',
    eventId: randomUUID(),
  })
  const first = refund(2000)
  assert.equal(await deliver(first), 'waiting')
  const held = await book()
  assert.equal(held.items[0]?.waiting, 1)
  assert.equal(held.reconciliation.balanceCents, initial)
  assert.deepEqual(await Promise.all([deliver(payment), deliver(payment)]), ['applied', 'applied'])
  assert.equal(await deliver(first), 'applied')
  assert.equal(await deliver({ ...payment, eventId: randomUUID() }), 'ignored')
  assert.equal(await deliver({ ...payment, feeCents: 13 }), 'quarantined')
  const settled = await book()
  assert.equal(settled.items[0]?.waiting, 0)
  assert.equal(settled.items[0]?.review, true)
  assert.equal(settled.items[0]?.feeCents, 179)
  assert.equal(settled.items[0]?.reversedCents, 1681)
  assert.equal(settled.reconciliation.balanceCents, initial + 3319)
  assert.equal(await deliver(refund(2000)), 'ignored')
  assert.equal(await deliver(refund(3500)), 'applied')
  assert.equal(await deliver(refund(2500)), 'ignored')
  assert.equal(await deliver(refund(5951)), 'quarantined')
  const partial = await book()
  assert.equal(partial.items[0]?.reversedCents, 2941)
  assert.equal(partial.reconciliation.balanceCents, initial + 2059)
  assert.equal(await deliver(refund(5950)), 'applied')
  const final = await book()
  assert.equal(final.reconciliation.balanceCents, initial)
  assert.equal(final.reconciliation.matched, true)
  assert.equal(JSON.stringify(final).includes(payment.paymentId), false)
  assert.equal(JSON.stringify(final).includes(payment.eventId), false)
  const both = await Promise.all([
    submit({ ...cmd, requestId: randomUUID() }),
    submit({ ...cmd, requestId: randomUUID() }),
  ])
  const paymentId = randomUUID()
  const receipts = both.map(({ id: checkoutId }) => ({
    ...payment,
    eventId: randomUUID(),
    occurredAt: Date.now(),
    paymentId,
    checkoutId,
  }))
  const outcomes = await Promise.all(receipts.map(deliver))
  assert.deepEqual(outcomes.sort(), ['applied', 'quarantined'])
  const after = await book()
  assert.equal(after.reconciliation.balanceCents, initial + 5000)
  assert.equal(after.reconciliation.matched, true)
})
