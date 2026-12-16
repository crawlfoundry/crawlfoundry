import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { QuoteItem } from '@crawlfoundry/contracts/keyword-orders'

await test('a pending lookup is never a new unit or an undated cache hit', () => {
  const target = { id: randomUUID(), version: 0 }
  const pending = { ...target, pending: true, unit: null, measuredAt: null }
  const measuredAt = Date.now() - 86400000
  for (const item of [
    pending,
    { ...pending, measuredAt },
    { ...target, unit: null, measuredAt },
    { ...target, unit: target.id, measuredAt: null },
    { ...target, unit: randomUUID(), measuredAt },
  ]) {
    assert.deepEqual(QuoteItem.parse(item), item)
  }
  for (const item of [
    { ...pending, pending: false },
    { ...pending, unit: target.id },
    { ...pending, unit: randomUUID(), measuredAt },
    { ...pending, orderId: randomUUID() },
    { ...target, unit: null, measuredAt: null },
  ]) {
    assert.equal(QuoteItem.safeParse(item).success, false)
  }
})
