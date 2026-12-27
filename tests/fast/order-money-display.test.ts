import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  amount,
  centText,
  decimal,
  euro,
  parseEurCents,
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
    ['0.000000000000000001', '< 0,01 USD', '< 0.01 USD'],
    ['0.004', '< 0,01 USD', '< 0.01 USD'],
    ['0.005', '< 0,01 USD', '< 0.01 USD'],
    ['0.009', '< 0,01 USD', '< 0.01 USD'],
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
  assert.equal(unitPrice('0.0075', 'de', '€'), '0,0075 €')
  assert.equal(unitPrice('0.1', 'de'), '0,10 USD')
  assert.equal(unitPrice('2', 'en'), '2.00 USD')
  assert.equal(decimal('0.9187', 'de'), '0,9187')
  assert.equal(decimal('0.9', 'en'), '0.9')
  assert.equal(centText('48.139', 'de', 'down'), '48,13')
})

await test('a purchase preview rounds unit prices to four places, small ones to two digits', () => {
  for (const [value, de, en] of [
    ['0.002484', '0,0025 €', '€0.0025'],
    ['0.000828', '0,0008 €', '€0.0008'],
    ['0.0166', '0,0166 €', '€0.0166'],
    ['0.0005', '0,0005 €', '€0.0005'],
    ['0.000166', '0,00017 €', '€0.00017'],
    ['0.0000996', '0,0001 €', '€0.0001'],
    ['0', '0,00 €', '€0.00'],
    ['0.1', '0,10 €', '€0.10'],
    ['0.99996', '1,00 €', '€1.00'],
    ['2', '2,00 €', '€2.00'],
  ] as const) {
    assert.equal(shortPrice(value, 'de', 'EUR').replace(/\u00a0/g, ' '), de, value)
    assert.equal(shortPrice(value, 'en', 'EUR'), en, value)
  }
  assert.equal(shortPrice('0.0018', 'de', 'USD').replace(/\u00a0/g, ' '), '0,0018 USD')
})

await test('a unit price below one cent reads per 1,000 and never less than it is', () => {
  for (const [value, de, en] of [
    ['0.000094', '0,10 €', '€0.10'],
    ['0.00009', '0,09 €', '€0.09'],
    ['0.0075', '7,50 €', '€7.50'],
    ['0.0099999', '10,00 €', '€10.00'],
    ['0.0000000001', '0,01 €', '€0.01'],
    ['0.001', '1,00 €', '€1.00'],
  ] as const) {
    assert.equal(thousandPrice(value, 'de', 'EUR')?.replace(/\u00a0/g, ' '), de, value)
    assert.equal(thousandPrice(value, 'en', 'EUR'), en, value)
  }
  assert.equal(thousandPrice('0.000005', 'de', 'USD'), '0,01\u00a0USD')
  // From one cent on a price reads per unit, and what costs nothing has no price per 1,000.
  for (const value of ['0.01', '0.0331', '1', '12.5', '0', '0.00'])
    assert.equal(thousandPrice(value, 'de', 'EUR'), null)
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
