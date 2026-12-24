import assert from 'node:assert/strict'
import { test } from 'node:test'
import { channelCents, purchaseCharge, purchaseOffer } from '@crawlfoundry/core/wallet-purchase'

const now = 1_800_000_000_000
const lines = [{ id: 'rows', quantity: 100, unitPrice: '0.0119' }]
const funds = { availableCents: 1500, giftCents: 500, paidCents: 1000, giftTodayCents: 100 }
const base = { priceVersion: 2, eurPerUsd: '1', lines, blocked: null, validUntil: now + 1e9, now }

await test('the markup applies to the whole purchase and rounds up once per order', () => {
  const cloud = purchaseOffer({ ...base, channel: 'cloud', payer: 'wallet', funds })
  assert.deepEqual([cloud.markupPercent, cloud.maximumCents, cloud.externalMaximumCents], [50, 179, 119])
  assert.deepEqual(cloud.funding, { giftCents: 100, paidCents: 79 })
  assert.equal(cloud.affordable, true)
  const connect = purchaseOffer({ ...base, channel: 'connect', payer: 'wallet', funds })
  assert.deepEqual([connect.markupPercent, connect.maximumCents], [40, 167])
  const own = purchaseOffer({ ...base, channel: 'selfhost', payer: 'operator', funds: null })
  assert.deepEqual([own.maximumCents, own.externalMaximumCents, own.affordable], [0, 119, true])
  assert.equal(channelCents('cloud', '0', '1'), 0)
})

await test('a low balance and a closed channel stay visible in the offer', () => {
  const low = { ...funds, availableCents: 178 }
  const offer = purchaseOffer({
    ...base,
    channel: 'cloud',
    payer: 'wallet',
    funds: low,
    blocked: 'closed',
  })
  assert.deepEqual([offer.affordable, offer.blocked, offer.maximumCents], [false, 'closed', 179])
  assert.equal(offer.expiresAt, now + 300_000)
  const ending = { ...base, validUntil: now + 1000 }
  assert.equal(
    purchaseOffer({ ...ending, channel: 'cloud', payer: 'wallet', funds }).expiresAt,
    now + 1000,
  )
  for (const wrong of [
    { ...base, channel: 'cloud', payer: 'operator', funds },
    { ...base, channel: 'selfhost', payer: 'wallet', funds },
    { ...base, channel: 'cloud', payer: 'wallet', funds, validUntil: now },
  ] as const)
    assert.throws(() => purchaseOffer(wrong), { code: 'unavailable' })
})

await test('the customer pays the receipt, never more than the confirmed maximum', () => {
  const offer = { channel: 'cloud' as const, eurPerUsd: '1', maximumCents: 179 as never }
  assert.deepEqual(purchaseCharge(offer, '0.5'), {
    chargedCents: 75,
    releasedCents: 104,
    supplierCents: 50,
    overrunCents: 0,
  })
  const over = purchaseCharge(offer, '2')
  assert.deepEqual([over.chargedCents, over.releasedCents, over.overrunCents], [179, 0, 121])
  assert.equal(purchaseCharge(offer, '0').chargedCents, 0)
})
