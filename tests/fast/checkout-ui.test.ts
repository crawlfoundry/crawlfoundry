import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Checkout } from '@crawlfoundry/contracts/checkout'
import { choices, refundAmount, samePack, status } from '../../apps/web/src/checkout-data.ts'

const receipt = Checkout.parse({
  id: randomUUID(),
  version: 1,
  createdAt: 1,
  expiresAt: 100,
  paidAt: null,
  feeCents: null,
  pack: {
    currency: 'EUR',
    priceVersion: 1,
    taxVersion: 'test',
    netCents: 1000,
    taxCents: 190,
    grossCents: 1190,
  },
  myPurchase: true,
  refundedGrossCents: 0,
  reversedCents: 0,
  refundableCents: 0,
  pendingCents: 0,
  blockedCents: 0,
  dispute: 'none',
  waiting: 0,
  review: false,
})
const paid = Checkout.parse({ ...receipt, paidAt: 10, refundableCents: 1000, myPurchase: false })

await test('checkout uses the exact quoted pack and the original purchaser until expiry', () => {
  const { pack } = receipt
  assert.ok(samePack(pack, { ...pack }))
  for (const change of [{ priceVersion: 2 }, { taxVersion: 'new' }, { taxCents: 200, grossCents: 1200 }])
    assert.ok(!samePack(pack, Checkout.parse({ ...receipt, pack: { ...pack, ...change } }).pack))
  assert.deepEqual(choices(receipt, false, 99), ['pay'])
  assert.deepEqual(choices({ ...receipt, myPurchase: false }, true, 99), [])
  assert.deepEqual(choices(receipt, true, 100), [])
  assert.equal(status(receipt, 100)[0], 'coExpired')
  assert.equal(status(paid, 100)[0], 'coPaid')
})

await test('only an owner may reverse purchases, including another member’s remaining funds', () => {
  const pending = Checkout.parse({ ...paid, refundableCents: 900, blockedCents: 100, pendingCents: 100 })
  const partial = Checkout.parse({
    ...paid,
    reversedCents: 100,
    refundedGrossCents: 119,
    refundableCents: 900,
  })
  const complete = Checkout.parse({
    ...paid,
    reversedCents: 1000,
    refundedGrossCents: 1190,
    refundableCents: 0,
  })
  for (const item of [paid, pending, partial, complete]) {
    assert.deepEqual(choices({ ...item, myPurchase: true }, false, 50), [])
    assert.deepEqual(choices({ ...item, review: true }, true, 50), [])
    assert.deepEqual(choices({ ...item, waiting: 1 }, true, 50), [])
  }
  assert.deepEqual(choices(paid, true, 50), ['requestRefund', 'dispute'])
  assert.deepEqual(choices(pending, true, 50), ['refund', 'cancelRefund'])
  assert.deepEqual(choices(partial, true, 50), ['requestRefund', 'dispute'])
  assert.deepEqual(choices(complete, true, 50), [])
  assert.equal(status(complete, 50)[0], 'coRefunded')
  assert.equal(status(partial, 50)[0], 'coPartial')
  assert.deepEqual(choices({ ...partial, dispute: 'open' }, true, 50), ['win', 'lose'])
  assert.deepEqual(choices({ ...partial, dispute: 'lost' }, true, 50), ['win'])
  assert.deepEqual(choices({ ...partial, dispute: 'won' }, true, 50), ['requestRefund'])
})

await test('net refund accepts exact EUR cents in either locale, without rounding or exceeding the remainder', () => {
  assert.equal(refundAmount('0,01', 1), 1)
  assert.equal(refundAmount('3.4', 340), 340)
  assert.equal(refundAmount(' 5,75 ', 575), 575)
  assert.equal(refundAmount('200', 20000), 20000)
  for (const raw of ['', '0', '-0,01', '00.009', '0,019', '1e-1', '1,4.0', '€2', '5,76'])
    assert.equal(refundAmount(raw, 575), null)
  assert.equal(refundAmount('0.01', 0), null)
  assert.equal(refundAmount('200.01', 99999), null)
})
