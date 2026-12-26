// What a supplier charges is shown to the operator of an own account only. Answers of
// assistants can have several payers in one purchase, so every line is judged on its own.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { VisibilityState, type VisibilityOffer } from '@crawlfoundry/contracts/visibility'
import { shownVisibility } from '@crawlfoundry/core'

const line = (payer: Partial<VisibilityOffer>) => ({
  ...{ provider: 'openai', label: 'ChatGPT', model: 'gpt-6-luna', profile: 'a'.repeat(64) },
  ...{ webSearch: true, paid: true, priceVersion: 1, outputTokens: 1024 },
  ...{ estimatedUsd: '0.01', maximumUsd: '0.03', eurPerUsd: '0.9', unitFeeUsd: '0.01' },
  ...payer,
})
const own = line({ payer: 'operator', maximumCents: 0, externalMaximumCents: 3 })
const linked = { ...own, via: 'connect' }
const wallet = line({ maximumCents: 4 })
const state = (offers: object[]) =>
  VisibilityState.parse({
    ...{ workspaceId: randomUUID(), prompt: null, version: 1, canManage: true, canBuy: true },
    ...{ offer: offers[0], offers, plan: null, plans: [], runs: [] },
    wallet: { availableCents: 100, priceVersion: 1, limitRemainingCents: null },
    quotas: { trackedPromptsUsed: 0, trackedPromptsLimit: 200, answersPerRunLimit: 3000 },
    quote: {
      approval: {
        ...{ request: randomUUID(), expiresAt: 1, externalMaximumCents: 6, signature: 'b'.repeat(64) },
      },
      ...{ quantity: 1, lines: offers, totalMaximumCents: 4, priceVersion: 1 },
      ...{ totalEstimatedUsd: '0.02', totalMaximumUsd: '0.06', eurPerUsd: '0.9' },
      ...{ availableCents: 100, limitRemainingCents: null, affordable: true },
    },
  })
const seen = (offers: object[]) => {
  const { offers: shown, quote } = VisibilityState.parse(shownVisibility(state(offers)))
  assert.deepEqual(quote?.lines, shown)
  const line = shown.map((offer) => [
    ...[offer.estimatedUsd, offer.maximumUsd, offer.eurPerUsd, offer.unitFeeUsd],
  ])
  return { line, total: [quote?.totalEstimatedUsd, quote?.totalMaximumUsd, quote?.eurPerUsd] }
}
const amounts = ['0.01', '0.03', '0.9', '0.01']
const nothing = [null, null, null, null]

await test('an own account shows its dollars, a balance never does', () => {
  assert.deepEqual(seen([own]), { line: [amounts], total: ['0.02', '0.06', '0.9'] })
  for (const paid of [linked, wallet])
    assert.deepEqual(seen([paid]), { line: [nothing], total: [null, null, null] })
})
await test('one line from a balance hides the total, which would give it away', () => {
  assert.deepEqual(seen([own, linked]), { line: [amounts, nothing], total: [null, null, null] })
})
await test('the euros stay as they were', () => {
  const before = state([linked, wallet])
  const after = shownVisibility(before)
  const cents = (value: typeof before) =>
    value.offers.map(({ maximumCents, externalMaximumCents }) => [maximumCents, externalMaximumCents])
  assert.deepEqual(cents(after), cents(before))
  assert.equal(after.quote?.totalMaximumCents, before.quote?.totalMaximumCents)
})
