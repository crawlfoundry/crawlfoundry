import assert from 'node:assert/strict'
import { test } from 'node:test'
import { joinQuotes } from '../../apps/web/src/evaluation-quotes.ts'
import { EvaluationQuote } from '../../packages/contracts/src/evaluations.ts'

// One window can ask for two kinds of data with one price.
const [a, b] = ['a0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000002']
const offer = (id: string, change: object = {}) => ({
  ...{ id, maximumCents: 3, priceVersion: 1, expiresAt: 2000, usd: null, blocked: null },
  lines: [{ item: 'business_profile', fee: false, quantity: 6, unitPrice: '0.005', amount: '0.03' }],
  ...change,
})
const quote = (change: object = {}) =>
  EvaluationQuote.parse({
    ...{ kind: 'local.profiles', payer: 'wallet', availableCents: 100, running: 0 },
    ...{ reused: { count: 0, oldest: null }, offer: null },
    ...change,
  })

await test('two offers show one price and keep their names', () => {
  const joined = joinQuotes([
    quote({ offer: offer(a), reused: { count: 1, oldest: 500 }, running: 1 }),
    quote({
      ...{ kind: 'local.reviews', offer: offer(b, { maximumCents: 4, expiresAt: 1000 }) },
      ...{ availableCents: 90, reused: { count: 2, oldest: 300 } },
    }),
  ])
  assert.partialDeepStrictEqual(joined, {
    ...{ id: a + ',' + b, payer: 'wallet', availableCents: 90, running: 1 },
    reused: { count: 3, oldest: 300 },
    offer: { maximumCents: 7, expiresAt: 1000, blocked: null, usd: null },
  })
  assert.equal(joined.offer?.lines.length, 2)
  assert.deepEqual(
    joined.offers.map(({ kind, offer: { id } }) => [kind, id]),
    [
      ['local.profiles', a],
      ['local.reviews', b],
    ],
  )
})
await test('the money has to reach for all of them', () => {
  const both = (availableCents: number, payer: EvaluationQuote['payer'] = 'wallet') =>
    joinQuotes([
      quote({ availableCents, payer, offer: offer(a) }),
      quote({ availableCents, payer, offer: offer(b) }),
    ]).offer?.blocked
  assert.equal(both(6), null)
  assert.equal(both(5), 'balance')
  assert.equal(both(5, 'supplier'), 'limit')
  const blocked = [quote({ offer: offer(a) }), quote({ offer: offer(b, { blocked: 'limit' }) })]
  assert.equal(joinQuotes(blocked).offer?.blocked, 'limit')
})
await test('what is there already costs nothing', () => {
  const fresh = quote({ reused: { count: 4, oldest: 100 } })
  assert.equal(joinQuotes([fresh, fresh]).offer, null)
  const one = joinQuotes([fresh, quote({ offer: offer(b) })])
  assert.deepEqual([one.id, one.offer?.maximumCents, one.reused.count], [b, 3, 4])
})
