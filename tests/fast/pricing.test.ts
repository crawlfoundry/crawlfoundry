import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pricing } from '@crawlfoundry/core'

const { purchaseCost, quotePrice, settlePrice } = pricing
const row = { id: 'rows', quantity: 100, unitPrice: '0.0119' }
const basis: pricing.PriceInput = {
  channel: 'cloud',
  priceVersion: 4,
  currency: 'EUR',
  eurPerUnit: '1',
  lines: [row],
}
function confirmation(quote: pricing.PriceQuote): pricing.SettlementInput {
  return {
    confirmed: true,
    priceVersion: quote.basis.priceVersion,
    maximumCents: quote.maximumCents,
    capturedCents: 0,
    delivered: quote.basis.lines.map(({ id, quantity }) => ({ id, quantity })),
  }
}

await test('100 purchases at 1.19 cents round once per offer and retain the supplier cost on every channel', () => {
  for (const [channel, markup, cents] of [
    ['cloud', '0.595', 179],
    ['connect', '0.476', 167],
    ['selfhost', '0', 0],
  ] as const) {
    const quote = quotePrice({ ...basis, channel })
    assert.equal(quote.purchase.totalEur, '1.19')
    assert.equal(quote.markupEur, markup)
    assert.equal(quote.maximumCents, cents)
    const result = settlePrice(quote, confirmation(quote))
    assert.deepEqual(result.purchase, quote.purchase)
    assert.equal(result.captureCents, cents)
    assert.equal(result.releaseCents, 0)
    assert.equal(result.totalCents, cents)
  }
})

await test('four positions at 0.7 cents total three cents, even with separate deliveries and prior captures', () => {
  const lines = ['a', 'b', 'c', 'd'].map((id) => ({ id, unitPrice: '0.005', quantity: 1 }))
  const quote = quotePrice({ ...basis, channel: 'connect', lines })
  const agreed = confirmation(quote)
  assert.equal(quote.maximumCents, 3)
  for (const [n, expected] of [0, 1, 2, 3, 3].entries()) {
    const delivered = agreed.delivered.slice(0, n).reverse()
    const result = settlePrice(quote, { ...agreed, delivered, capturedCents: Math.max(0, n - 1) })
    assert.equal(result.totalCents, expected)
    assert.equal(result.releaseCents, 3 - expected)
    assert.equal(result.captureCents, n === 0 || n === 4 ? 0 : 1)
  }
})

await test('apply per-unit and one-off fees once, then exchange, mark up and discount before rounding', () => {
  const invoice = {
    currency: 'USD' as const,
    eurPerUnit: '0.8',
    lines: [
      { id: 'task', unitPrice: '0.25', unitFee: '0.01', quantity: 1 },
      { id: 'rows', unitPrice: '0.001', quantity: 30 },
      { id: 'fee', unitPrice: '0', unitFee: '0.01', quantity: 1 },
    ],
  }
  const purchase = purchaseCost(invoice)
  assert.deepEqual(purchase, {
    currency: 'USD',
    eurPerUnit: '0.8',
    subtotal: '0.28',
    fees: '0.02',
    total: '0.3',
    totalEur: '0.24',
  })
  const quote = quotePrice({
    ...basis,
    ...invoice,
    lines: invoice.lines.map((line) => (line.id === 'rows' ? { ...line, discountBps: 5000 } : line)),
  })
  assert.deepEqual(quote.purchase, purchase)
  assert.equal(quote.markupEur, '0.12')
  assert.equal(quote.discountEur, '0.018')
  assert.equal(quote.maximumCents, 35)
  assert.equal(pricing.quotedUnitPrice(quote, 'task'), '0.312')
  assert.equal(pricing.quotedUnitPrice(quote, 'rows'), '0.0006')
  const own = quotePrice({ ...quote.basis, channel: 'selfhost' })
  assert.equal(pricing.quotedUnitPrice(own, 'task'), '0.26')
  assert.equal(pricing.quotedUnitPrice(own, 'rows'), '0.001')
  const discounted = (discountBps: number) =>
    quotePrice({
      ...basis,
      lines: [{ ...row, quantity: 1, unitPrice: '0.008', discountBps }],
    })
  assert.equal(discounted(0).maximumCents, 2)
  assert.equal(discounted(2500).maximumCents, 1)
  assert.equal(discounted(10000).maximumCents, 0)
  assert.equal(discounted(10000).purchase.totalEur, '0.008')
})

await test('sub-cent differences survive the exchange rate and an exact cent boundary', () => {
  function amount(unitPrice: string, eurPerUnit: string) {
    return quotePrice({
      ...basis,
      currency: 'USD',
      eurPerUnit,
      lines: [{ ...row, quantity: 1, unitPrice }],
    })
  }
  assert.equal(amount('0.2', '0.1').maximumCents, 3)
  assert.equal(amount('0.099999999999999999', '1').maximumCents, 15)
  assert.equal(amount('0.100000000000000001', '1').maximumCents, 16)
  const tiny = amount('0.000000000000000001', '0.000000000000000001')
  assert.equal(tiny.purchase.totalEur, '0.' + '0'.repeat(35) + '1')
  assert.equal(pricing.quotedUnitPrice(tiny, 'rows'), '0.' + '0'.repeat(35) + '15')
  assert.equal(tiny.maximumCents, 1)
  assert.equal(amount('0', '1').maximumCents, 0)
})

await test('supplier invoices round once after conversion without a platform markup', () => {
  const { ceilingCents, usdCostCents } = pricing
  assert.equal(usdCostCents('0', '0.9'), 0)
  assert.equal(usdCostCents('0.015', '0.6'), 1)
  assert.equal(usdCostCents('0.2', '0.1'), 2)
  assert.equal(usdCostCents('0.200000000000000001', '0.1'), 3)
  assert.equal(usdCostCents('0.000000000000000001', '0.000000000000000001'), 1)
  assert.equal(ceilingCents('21474836.4700'), 2147483647)
  assert.throws(() => usdCostCents('21474836.4701', '1'), { code: 'limit_reached' })
  assert.throws(() => usdCostCents('1', '0'), { code: 'invalid_request' })
})

await test('settle only cumulative delivered quantities, never supplier drift or failed work', () => {
  const quote = quotePrice(basis)
  const agreed = confirmation(quote)
  const delivered = [{ id: row.id, quantity: 40 }]
  const partial = settlePrice(quote, { ...agreed, delivered, capturedCents: 36 })
  assert.equal(partial.purchase.totalEur, '0.476')
  assert.equal(partial.captureCents, 36)
  assert.equal(partial.totalCents, 72)
  assert.equal(partial.releaseCents, 107)
  assert.equal(settlePrice(quote, { ...agreed, delivered, capturedCents: 72 }).captureCents, 0)
  const invoice = purchaseCost({
    currency: 'USD',
    eurPerUnit: '1.10',
    lines: [{ ...row, unitPrice: '0.02' }],
  })
  assert.equal(invoice.totalEur, '2.2')
  assert.equal(settlePrice(quote, agreed).captureCents, 179)
  const failed = settlePrice(quote, { ...agreed, delivered: [] })
  assert.equal(failed.captureCents, 0)
  assert.equal(failed.releaseCents, 179)
})

await test('the accepted ceiling must match the persisted offer exactly, even after prior captures', () => {
  const quote = quotePrice(basis)
  const agreed = { ...confirmation(quote), capturedCents: 60 }
  const final = settlePrice(quote, agreed)
  assert.equal(final.totalCents, 179)
  assert.equal(final.captureCents, 119)
  assert.equal(final.releaseCents, 0)
  assert.throws(() => settlePrice(quote, { ...agreed, maximumCents: 150 }), { code: 'conflict' })
})

await test('reject malformed or ambiguous rates, money, channels and quantities before calculating', () => {
  function invalid(changes: object) {
    assert.throws(() => quotePrice({ ...basis, ...changes }), { code: 'invalid_request' })
  }
  for (const value of [
    '',
    '-1',
    '+0',
    '0,1',
    '00.1',
    '0.',
    '1e-3',
    ' 0',
    '0.0000000000000000001',
    1,
    NaN,
  ]) {
    invalid({ lines: [{ ...row, unitPrice: value }] })
    invalid({ currency: 'USD', eurPerUnit: value })
  }
  for (const patch of [
    { id: ' ' },
    { quantity: -1 },
    { quantity: 0 },
    { quantity: 0.5 },
    { quantity: 2 ** 53 },
    { discountBps: 10001 },
    { discountBps: -1 },
    { discountBps: 0.1 },
    { unitFee: '-1' },
    { unitPrice: '999999999999999999' },
    { markup: 0 },
  ])
    invalid({ lines: [{ ...row, ...patch }] })
  for (const change of [
    { priceVersion: 0 },
    { channel: 'local' },
    { currency: 'GBP' },
    { currency: 'USD', eurPerUnit: '0' },
    { eurPerUnit: '0.99' },
    { lines: [] },
    { lines: [row, { ...row, id: ' rows ' }] },
    { tax: '0.19' },
  ])
    invalid(change)
})

await test('require explicit consistent consent, a complete price snapshot and authorized delivery IDs', () => {
  const quote = quotePrice(basis)
  const agreed = confirmation(quote)
  const invalid: object[] = [
    { confirmed: false },
    { confirmed: undefined },
    { capturedCents: -1 },
    { maximumCents: 0.5 },
    { delivered: [...agreed.delivered, ...agreed.delivered] },
    { delivered: [{ id: row.id, quantity: 0.5 }] },
    { delivered: [{ id: row.id, quantity: 1, unitPrice: '0.2' }] },
  ]
  for (const change of invalid) {
    assert.throws(() => settlePrice(quote, { ...agreed, ...change }), { code: 'invalid_request' })
  }
  for (const change of [
    { priceVersion: 5 },
    { maximumCents: 180 },
    { capturedCents: 180 },
    { capturedCents: 1, delivered: [] },
    { delivered: [{ id: 'not-quoted', quantity: 1 }] },
    { delivered: [{ id: row.id, quantity: 101 }] },
  ]) {
    assert.throws(() => settlePrice(quote, { ...agreed, ...change }), { code: 'conflict' })
  }
  const edited = structuredClone(quote)
  edited.basis.lines = [{ ...row, unitPrice: '0.011899' }]
  assert.throws(() => settlePrice(edited, agreed), { code: 'conflict' })
})
