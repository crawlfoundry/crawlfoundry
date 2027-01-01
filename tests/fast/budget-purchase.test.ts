import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { PurchaseLimit } from '@crawlfoundry/contracts/order-money'
import {
  amountOf,
  changesFor,
  fewerOf,
  fitting,
  limitOf,
  monthOf,
  typed,
  verdictOf,
  type BudgetItem,
} from '../../apps/web/src/budget-data.ts'

const target = randomUUID()
const limit = (remainingCents: number | null, neededCents?: number): PurchaseLimit => ({
  ...{ scope: 'workspace', period: 'monthly', remainingCents, canRaise: true },
  raise: neededCents
    ? {
        budgetKind: 'workspace',
        target,
        revision: 3,
        currentCents: 500,
        ceilingCents: null,
        neededCents,
      }
    : null,
})
const item = (values: Partial<BudgetItem> = {}): BudgetItem => ({
  ...{ kind: 'customer', target, maximumCents: 2500, ceilingCents: null, usedCents: 180 },
  ...{ reservedCents: 100, usageReason: null, setBy: 'admin', managers: null, canChange: true },
  ...values,
})

await test('a limit only stands in the way when the server says so or several offers exceed it together', () => {
  const fits = { maximumCents: 40, limit: limit(100), blocked: null }
  assert.equal(limitOf([]), undefined)
  assert.equal(limitOf([fits]), undefined)
  // The balance is what is missing here, not the limit.
  assert.equal(limitOf([{ ...fits, blocked: 'balance' }]), undefined)
  // Both are too small and the balance is even smaller: raising alone would not help.
  const low = { maximumCents: 120, limit: limit(100), blocked: 'limit' }
  assert.equal(limitOf([{ ...low, availableCents: 1 }]), undefined)
  assert.equal(limitOf([{ ...low, availableCents: 100 }])?.remainingCents, 100)
  // An old answer names no limit at all.
  assert.equal(limitOf([{ maximumCents: 40, blocked: 'limit' }]), undefined)
  assert.equal(limitOf([{ maximumCents: 0, limit: limit(0), blocked: null }]), undefined)
  const short = { maximumCents: 120, limit: limit(100, 520), blocked: 'limit' }
  assert.partialDeepStrictEqual(limitOf([short]), { unjudged: false, raise: { neededCents: 520 } })
  // Each fits alone. Raising has to cover all of them.
  assert.partialDeepStrictEqual(limitOf([fits, fits, fits]), {
    ...{ remainingCents: 100, unjudged: true, raise: null },
  })
  assert.equal(limitOf([short, fits])?.raise?.neededCents, 560)
  // What this person may not see is never taken for nothing left.
  const hidden = { ...fits, limit: limit(null) }
  assert.equal(limitOf([hidden, hidden]), undefined)
  assert.equal(limitOf([{ ...hidden, blocked: 'limit' }])?.remainingCents, null)
})

await test('a smaller purchase counts the fixed fees of its orders and never guesses', () => {
  assert.equal(fitting(limit(210), 240, 480), 105)
  assert.equal(fitting(limit(480), 240, 480), 0)
  assert.equal(fitting(limit(null), 240, 480), 0)
  assert.equal(fitting(undefined, 240, 480), 0)
  assert.equal(fitting(limit(0), 240, 480), 0)
  // Half of the price is a fee that stays.
  assert.equal(fitting(limit(75), 100, 100, 0.5), 50)
  assert.equal(fitting(limit(40), 100, 100, 0.5), 0)
  const quote = (count: number) => ({
    breakdown: { request: '0.015', lookup: '0.0075' },
    items: Array.from({ length: count }, () => ({ unit: 0 })),
  })
  assert.equal(fewerOf(limit(8), [quote(12)], 11), 8)
  assert.equal(fewerOf(limit(8), [{ ...quote(12), breakdown: undefined }], 11), 0)
  const two = fewerOf(limit(8), [quote(6), quote(6)], 12)
  assert.ok(two > 0 && 1.5 * 2 + two * 0.75 <= 8)
})

await test('a line says what its amount would do before anything is sent', () => {
  const place = { admin: false, month: monthOf('Europe/Berlin', 'de'), locale: 'de' as const }
  const say = (text: string, values: Partial<BudgetItem> = {}, more = {}) =>
    verdictOf(item(values), text, { ceiling: values.ceilingCents ?? null, ...place, ...more }).say[0]
  assert.equal(say('abc'), 'buInvalid')
  assert.equal(say('0,99'), 'buBelowHeld')
  assert.equal(say('1'), 'buAtOnce')
  assert.equal(say('40'), 'buPlanned')
  assert.equal(say('31', { ceilingCents: 3000 }), 'buAboveCeiling')
  assert.equal(say('', { ceilingCents: 3000 }), 'buAboveCeiling')
  assert.equal(say('30', { kind: 'workspace' }, { client: 2500 }), 'buAboveClient')
  assert.equal(say('', { kind: 'workspace' }), 'buAsClientTip')
  assert.equal(say(''), 'buLiftClient')
  // An unknown use of the month is never shown as zero.
  assert.equal(say('40', { usedCents: null, reservedCents: null }), 'buUnknown')
})

await test('a higher ceiling goes before the budget and a lower one after it', () => {
  const actions = (values: Partial<BudgetItem>, cents: number | null, ceiling: number | null) =>
    changesFor(item({ kind: 'workspace', ...values }), cents, ceiling).map(({ action }) => action)
  assert.deepEqual(actions({}, 2500, null), [])
  assert.deepEqual(actions({}, 3000, null), ['siteBudget'])
  assert.deepEqual(actions({ ceilingCents: 2500 }, 3000, 4000), ['budgetCeiling', 'siteBudget'])
  assert.deepEqual(actions({ ceilingCents: 2500 }, 1000, 2000), ['siteBudget', 'budgetCeiling'])
  assert.deepEqual(actions({ ceilingCents: 2500 }, null, null), ['budgetCeiling', 'siteBudget'])
})

await test('amounts and months follow the language and the time zone', () => {
  assert.deepEqual([typed(0, 'de'), typed(null, 'de'), amountOf('0'), amountOf('')], ['0', '', 0, null])
  assert.deepEqual(['25', '25,5', '25.50 €', '', '1.000', '-3'].map(amountOf), [
    ...[2500, 2550, 2550, null, undefined, undefined],
  ])
  assert.deepEqual(
    [typed(2500, 'de'), typed(2550, 'de'), typed(2550, 'en'), typed(null, 'de')],
    [...['25', '25,50', '25.50', '']],
  )
  // Already January in Auckland.
  const late = Date.UTC(2026, 11, 31, 12)
  assert.deepEqual(monthOf('Europe/Berlin', 'de', late), { name: 'Dezember', next: 'zum 1. Januar' })
  assert.deepEqual(monthOf('Pacific/Auckland', 'en', late), { name: 'January', next: 'February 1' })
})
