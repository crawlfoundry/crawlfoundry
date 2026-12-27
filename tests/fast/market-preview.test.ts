import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { QuoteMarket, type MarketPlan } from '@crawlfoundry/contracts/market-library'
import { MarketQuote } from '@crawlfoundry/contracts/market-orders'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'
import type { Scope } from '@crawlfoundry/database'
import { marketOffer, previewMarket } from '../../packages/core/src/market-orders.ts'
import { freshTerms } from '../../packages/core/src/market-plan.ts'

const config = productionSupplier.parse({
  provider: 'dataforseo',
  organizationId: randomUUID(),
  workspaceId: randomUUID(),
  customerId: randomUUID(),
  grantId: randomUUID(),
  keepCopy: true,
  validUntil: Date.now() + 3600000,
  priceVersion: 1,
  dailyBudgetCents: 500,
  eurPerUsd: '0.95',
  login: 'test@example.org',
  password: 'simulation-only',
  marketLinks: { rows: 50 },
})
const scope: Scope = {
  actor: 'owner',
  binding: 'session',
  stamp: 'a'.repeat(64),
  site: config.workspaceId,
  org: config.organizationId,
  customer: config.customerId,
  writable: true,
  revision: 1,
  domain: 'shop.example',
  organization: 'Shop',
}
const day = new Date().toISOString().slice(0, 10)
const input = QuoteMarket.parse({
  selection: {
    kind: 'marketLinks',
    domain: scope.domain,
    from: day,
    to: day,
    page: 1,
    market: { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null },
  },
  refresh: true,
})
function offer(plan: MarketPlan) {
  return MarketQuote.parse({
    id: randomUUID(),
    host: plan.host,
    kind: plan.selection.kind,
    domain: plan.selection.domain,
    rows: plan.rows,
    simulated: plan.simulated,
    priceVersion: plan.priceVersion,
    maximumCents: plan.maximumCents,
    expiresAt: plan.validUntil,
    availableCents: 100,
    pending: false,
    documentId: null,
    report: plan.report,
  })
}

await test('the original ceiling binds the complete offer even within the same three cents', () => {
  const preview = previewMarket(scope, input, config)
  assert.ok(preview)
  const { rows, previewId } = preview
  assert.equal(preview.maximumCents, 3)
  const request = QuoteMarket.parse({ ...input, rows, previewId })
  const plan = freshTerms(request, config)
  const q = offer(plan)
  assert.equal(marketOffer(scope, plan, q, previewId).matchesPreview, true)
  assert.equal(marketOffer(scope, plan, q, previewId).pricing?.externalUsd, '0.0258')
  assert.equal('matchesPreview' in marketOffer(scope, plan, q), false)
  for (const mismatch of [
    { simulated: true },
    { priceVersion: 2 },
    { domain: 'other.example' },
    { report: { type: 'linkDays' } },
  ])
    assert.throws(
      () => marketOffer(scope, plan, MarketQuote.parse({ ...q, ...mismatch }), previewId),
      /conflict/,
    )
  assert.equal(QuoteMarket.safeParse({ ...input, previewId: 'stale' }).success, false)
  assert.equal(
    marketOffer({ ...scope, site: WorkspaceId.parse(randomUUID()) }, plan, q, previewId).matchesPreview,
    false,
  )
  assert.ok(plan.pricing)
  for (const updated of [
    { ...plan, pricing: { ...plan.pricing, externalUsd: '0.0259' } },
    { ...plan, pricing: { ...plan.pricing, eurPerUsd: '0.94' } },
    { ...plan, pricing: undefined },
    { ...plan, simulated: true, pricing: undefined },
    { ...plan, priceVersion: 2 },
    { ...plan, dailyBudgetCents: 499 },
    { ...plan, grantId: randomUUID() },
    { ...plan, refresh: false },
    freshTerms({ ...request, rows: 49 }, config),
  ]) {
    const changed = marketOffer(scope, updated, offer(updated), previewId)
    assert.equal(changed.maximumCents, 3)
    assert.equal(changed.matchesPreview, false)
  }
})
