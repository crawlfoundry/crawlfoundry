import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  amount,
  centShares,
  centText,
  decimal,
  euro,
  euroOf,
  inEuro,
  lineAmounts,
  parseEurCents,
  perThousand,
  shareTexts,
  supplierAmount,
  shortPrice,
  thousandPrice,
  unitPrice,
  usd,
  usdCeiling,
} from '../../apps/web/src/order-money-data.ts'

await test('a typed amount becomes exact cents in either notation and never exceeds what is left', () => {
  for (const [text, maximum, cents] of [
    ['0,01', 1, 1],
    ['0,50', 50, 50],
    ['0.5', 99, 50],
    ['3.4', 340, 340],
    [' 5,75 ', 575, 575],
    ['200', 20000, 20000],
    ['0', 575, 0],
  ] as const)
    assert.equal(parseEurCents(text, maximum), cents, text)
  for (const text of [
    '',
    '-0,01',
    '00.009',
    '0,019',
    '1.001',
    '1.000,00',
    '1,000.00',
    '1e-1',
    '1,4.0',
    '€2',
    ',5',
    '5,76',
  ])
    assert.equal(parseEurCents(text, 575), null, text)
  assert.equal(parseEurCents('0.01', 0), null)
  assert.equal(parseEurCents('99999999999999999999', Number.MAX_SAFE_INTEGER), null)
})

// 36 places as in the monthly statement, one digit past the half cent.
const long = '0.01' + '4'.repeat(33) + '9'

await test('amounts show whole cents, rounded half up on the decimal text', () => {
  for (const [value, de, en] of [
    ['0', '0,00 USD', '0.00 USD'],
    ['0.000', '0,00 USD', '0.00 USD'],
    ['0.000000000000000001', 'unter 0,01 USD', 'less than 0.01 USD'],
    ['0.004', 'unter 0,01 USD', 'less than 0.01 USD'],
    ['0.005', 'unter 0,01 USD', 'less than 0.01 USD'],
    ['0.009', 'unter 0,01 USD', 'less than 0.01 USD'],
    ['0.01', '0,01 USD', '0.01 USD'],
    ['0.1', '0,10 USD', '0.10 USD'],
    ['0.1344', '0,13 USD', '0.13 USD'],
    ['0.588564', '0,59 USD', '0.59 USD'],
    ['0.995', '1,00 USD', '1.00 USD'],
    // Floating point would show 1.00 here.
    ['1.005', '1,01 USD', '1.01 USD'],
    ['1.00499999999999999', '1,00 USD', '1.00 USD'],
    ['2.847792', '2,85 USD', '2.85 USD'],
    ['999.995', '1.000,00 USD', '1,000.00 USD'],
    ['9007199254740993.001', '9.007.199.254.740.993,00 USD', '9,007,199,254,740,993.00 USD'],
    [long, '0,01 USD', '0.01 USD'],
  ] as const) {
    assert.equal(usd(value, 'de'), de, value)
    assert.equal(usd(value, 'en'), en, value)
    assert.equal(amount(value, 'de') + ' USD', de, value)
  }
})

await test('prices and maximums a person agrees to are never shown too low', () => {
  for (const [value, de, en] of [
    ['0', '0,00 USD', '0.00 USD'],
    ['0.000000000000000001', '0,01 USD', '0.01 USD'],
    ['0.004', '0,01 USD', '0.01 USD'],
    ['0.01', '0,01 USD', '0.01 USD'],
    ['0.010', '0,01 USD', '0.01 USD'],
    ['0.0101', '0,02 USD', '0.02 USD'],
    ['0.991', '1,00 USD', '1.00 USD'],
    ['1.005', '1,01 USD', '1.01 USD'],
    ['2.847792', '2,85 USD', '2.85 USD'],
    ['2.841', '2,85 USD', '2.85 USD'],
    ['9007199254740993.001', '9.007.199.254.740.993,01 USD', '9,007,199,254,740,993.01 USD'],
    [long, '0,02 USD', '0.02 USD'],
  ] as const) {
    assert.equal(usdCeiling(value, 'de'), de, value)
    assert.equal(usdCeiling(value, 'en'), en, value)
  }
})

await test('unit prices and exchange rates stay exact, what is left is cut', () => {
  assert.equal(unitPrice('0.0001', 'de'), '0,0001 USD')
  assert.equal(unitPrice('0.000005', 'en'), '0.000005 USD')
  assert.equal(unitPrice('0.1', 'de'), '0,10 USD')
  assert.equal(unitPrice('2', 'en'), '2.00 USD')
  assert.equal(decimal('0.9187', 'de'), '0,9187')
  assert.equal(decimal('0.9', 'en'), '0.9')
  assert.equal(centText('48.139', 'de', 'down'), '48,13')
})

await test('a price per unit has whole cents, one between two cents reads per 1,000', () => {
  for (const [value, de, en] of [
    ['0', '0,00 €', '€0.00'],
    ['0.1', '0,10 €', '€0.10'],
    ['0.0331', '0,04 €', '€0.04'],
    ['0.99996', '1,00 €', '€1.00'],
    ['8.9285', '8,93 €', '€8.93'],
    ['2', '2,00 €', '€2.00'],
  ] as const) {
    assert.equal(shortPrice(value, 'de').replace(/\u00a0/g, ' '), de, value)
    assert.equal(shortPrice(value, 'en'), en, value)
  }
  // Never less than it is.
  for (const [value, de, en] of [
    ['0.000094', '0,10 €', '€0.10'],
    ['0.00009', '0,09 €', '€0.09'],
    ['0.0075', '7,50 €', '€7.50'],
    ['0.0099999', '10,00 €', '€10.00'],
    ['0.0000000001', '0,01 €', '€0.01'],
    ['0.001', '1,00 €', '€1.00'],
    ['0.0331', '33,10 €', '€33.10'],
    ['1.2345', '1.234,50 €', '€1,234.50'],
  ] as const) {
    assert.equal(thousandPrice(value, 'de')?.replace(/\u00a0/g, ' '), de, value)
    assert.equal(thousandPrice(value, 'en'), en, value)
  }
  // Whole cents read per unit, and what costs nothing has no price per 1,000.
  for (const value of ['0.01', '0.0100', '1', '12.5', '0', '0.00'])
    assert.equal(thousandPrice(value, 'de'), undefined)
  assert.equal(perThousand('0.05', 'en'), '€50.00')
})

await test('euro amounts keep one sign, also for refunds below one euro', () => {
  for (const [cents, de, en] of [
    [0, '0,00 €', '€0.00'],
    [5, '0,05 €', '€0.05'],
    [2380, '23,80 €', '€23.80'],
    [-5, '-0,05 €', '-€0.05'],
    [-50, '-0,50 €', '-€0.50'],
    [-100, '-1,00 €', '-€1.00'],
    [-2380, '-23,80 €', '-€23.80'],
    [123456789, '1.234.567,89 €', '€1,234,567.89'],
    [Number.MIN_SAFE_INTEGER, '-90.071.992.547.409,91 €', '-€90,071,992,547,409.91'],
  ] as const) {
    assert.equal(euro(cents, 'de').replace(/\u00a0/g, ' '), de)
    assert.equal(euro(cents, 'en'), en)
  }
})

await test('dollars become euros on their digits', () => {
  assert.equal(inEuro('0.0552', '0.92'), '0.050784')
  assert.equal(inEuro('10', '0.9'), '9')
  assert.equal(inEuro('0.000000000000000001', '0.5'), '0.0000000000000000005')
  assert.equal(euroOf('4', '0.9', 'en'), '€3.60')
  assert.equal(euroOf('0.005', '0.92', 'de').replace(/\u00a0/g, ' '), 'unter 0,01 €')
  assert.equal(euroOf('0', '0.92', 'en'), '€0.00')
})

await test('supplier amounts prefer stored cents and distinguish costs from ceilings', () => {
  assert.equal(supplierAmount('1.01', 'en', '0.9', false, 81), '€0.81')
  assert.equal(supplierAmount('1.01', 'en', undefined, true, 85), '€0.85')
  assert.equal(supplierAmount('1.021', 'en', '0.5'), '€0.51')
  assert.equal(supplierAmount('1.021', 'en', '0.5', true), '€0.52')
  assert.equal(supplierAmount('1.03', 'en', '0.5'), '€0.52')
  assert.equal(supplierAmount('0.009', 'en', '0.9'), 'less than €0.01')
  assert.equal(supplierAmount('0.009', 'de', '0.9').replace(/\s/g, ' '), 'unter 0,01 €')
  assert.equal(supplierAmount('1.021', 'de', null), '1,02 USD')
  assert.equal(supplierAmount('1.021', 'en', undefined, true), '1.03 USD')
  assert.equal(supplierAmount('0.01', 'en', '0', false, 0), '0.01 USD')
})

await test('the parts of a price add up to its total', () => {
  const lines = [{ usd: '1' }, { eur: '2' }]
  assert.deepEqual(lineAmounts(lines, undefined, 'en'), ['1.00 USD', '€2.00'])
  assert.deepEqual(lineAmounts(lines, 250, 'en', '0.5'), ['€0.50', '€2.00'])
  // Two parts of 0.0052 dollars, at most one cent together: never 0.01 twice.
  assert.deepEqual(centShares(['0.0052', '0.0052'], 1), [1, 0])
  assert.deepEqual(shareTexts(['0.0052', '0.0052'], 1, 'en'), ['less than €0.01', 'less than €0.01'])
  assert.deepEqual(lineAmounts([{ usd: '0.009' }], undefined, 'en', '0.9'), ['less than €0.01'])
  assert.deepEqual(shareTexts(['0.0052'], 1, 'en'), ['€0.01'])
  assert.deepEqual(shareTexts(['0.2', '0.1', '0'], 28, 'en'), ['€0.19', '€0.09', '€0.00'])
  assert.deepEqual(shareTexts(['0.02', '0.011'], undefined, 'en', 'USD'), ['0.03 USD', '0.01 USD'])
  for (const total of [1, 7, 100, 12345]) {
    const shares = centShares(['0.012', '0.00012', '1.5', '0.33'], total)
    assert.equal(
      shares.reduce((sum, cents) => sum + cents, 0),
      total,
    )
  }
  assert.deepEqual(centShares(['0', '0'], 3), [0, 0])
})
