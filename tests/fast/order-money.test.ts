import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sumUsd } from '@crawlfoundry/contracts/order-money'

await test('invoice ceilings add whole dollars and sub-cent amounts without rounding', () => {
  assert.equal(sumUsd([]), '0')
  assert.equal(sumUsd(['2', '0.99', '0.01', '0.000000000000000001']), '3.000000000000000001')
  assert.equal(sumUsd(Array.from({ length: 100 }, () => '0.000000000000000001')), '0.0000000000000001')
  assert.equal(sumUsd(['9007199254740993', '0.0004', '0.0006']), '9007199254740993.001')
  assert.throws(() => sumUsd(['0.01', '0.0000000000000000001']))
})
