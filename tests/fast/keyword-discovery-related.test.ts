import assert from 'node:assert/strict'
import { test } from 'node:test'
import { QuoteDiscovery } from '@crawlfoundry/contracts/keyword-discovery'
import { relatedPurchase, type EarlierOrder } from '../../packages/core/src/keyword-discovery-related.ts'
import { maximumUsd } from '../../packages/core/src/providers/dataforseo-discovery.ts'

const parsed = QuoteDiscovery.parse({ kind: 'related', modes: ['related', 'suggestions', 'ideas'] })
assert.ok(parsed.kind === 'related')
const all = parsed
const words = (n: number, from = 0) => Array.from({ length: n }, (_, i) => 'keyword ' + (from + i))
type Plan = ReturnType<typeof relatedPurchase>
const usd = (plan: Plan) => plan.requests.reduce((sum, r) => sum + Number(maximumUsd(r)), 0)
const order = (plan: Plan, state: EarlierOrder['state'], steps?: number[]): EarlierOrder => ({
  kind: 'related',
  state,
  accepted_at: 1000,
  plan: { requests: plan.requests },
  progress: steps ? { delivered: steps.length, steps } : {},
})

await test('one purchase expands 100 keywords and buys no more rows than the research can store', () => {
  const plan = relatedPurchase(all, words(100), [], 4800, 0)
  assert.equal(plan.subjects.length, 100)
  assert.equal(plan.omitted, null)
  const products = Map.groupBy(plan.requests, (r) => r.product)
  assert.deepEqual(
    [...products].map(([product, list]) => [product, list.length]),
    [
      ['relatedKeywords', 100],
      ['keywordSuggestions', 100],
      ['keywordIdeas', 5],
    ],
  )
  const rows = plan.requests.reduce((sum, r) => sum + r.limit, 0)
  assert.equal(rows, 205 * 23)
  assert.ok(rows <= 4800)
  // 205 requests at 0.012 USD and 4,715 rows at 0.00012 USD.
  assert.equal(usd(plan).toFixed(4), '3.0258')
  // Few keywords keep the usual hundred rows per request.
  const small = relatedPurchase(all, words(20), [], 4800, 0)
  assert.equal(small.requests.length, 41)
  assert.ok(small.requests.every((r) => r.limit === 100))
  assert.equal(usd(small).toFixed(3), '0.984')
})

await test('keywords beyond one purchase are named with their reason', () => {
  const plan = relatedPurchase(all, words(140), [], 5000, 0)
  assert.deepEqual(plan.subjects, words(100))
  assert.deepEqual(plan.omitted, { count: 40, phrases: words(40, 100), reason: 'purchase' })
  // An almost full research takes fewer keywords instead of rows it would drop.
  const full = relatedPurchase(all, words(100), [], 500, 0)
  assert.equal(full.omitted?.reason, 'run')
  assert.equal(full.subjects.length + (full.omitted?.count ?? 0), 100)
  assert.ok(full.subjects.length > 0)
  assert.ok(full.requests.reduce((sum, r) => sum + r.limit, 0) <= 500)
  const none = relatedPurchase(all, words(3), [], 0, 0)
  assert.deepEqual([none.requests, none.omitted?.count], [[], 3])
})

await test('the next purchase buys only what an earlier one did not deliver', () => {
  const first = relatedPurchase(all, words(140), [], 5000, 0)
  // Finished or still running: the same selection continues with the other 40.
  for (const state of ['completed', 'queued', 'running'] as const) {
    const next = relatedPurchase(all, words(140), [order(first, state)], 3000, 0)
    assert.deepEqual([next.subjects, next.reused, next.omitted], [words(40, 100), 100, null])
  }
  // An order that broke off after three answers repeats none of them.
  const partial = relatedPurchase(all, words(5), [], 5000, 0)
  for (const state of ['partial', 'unresolved', 'cancelled', 'failed'] as const) {
    const rest = relatedPurchase(all, words(5), [order(partial, state, [0, 1, 2])], 5000, 0)
    assert.equal(rest.requests.length, partial.requests.length - 3)
    assert.deepEqual(rest.requests, partial.requests.slice(3))
    assert.deepEqual([rest.subjects.length, rest.reused], [5, 0])
  }
  const done = relatedPurchase(all, words(5), [order(partial, 'completed')], 5000, 0)
  assert.deepEqual([done.requests, done.reused, done.omitted], [[], 5, null])
  // More rows than before and answers older than the reuse window are bought again.
  const more = relatedPurchase({ ...all, limit: 500 }, words(5), [order(partial, 'completed')], 5000, 0)
  assert.equal(more.requests.length, partial.requests.length)
  const old = relatedPurchase(all, words(5), [order(partial, 'completed')], 5000, 2000)
  assert.equal(old.requests.length, partial.requests.length)
})
