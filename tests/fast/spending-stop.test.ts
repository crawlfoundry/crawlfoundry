import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { AnalysisPrices } from '@crawlfoundry/contracts/competitors'
import { KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import type { QuoteMarket } from '@crawlfoundry/contracts/market-library'
import { MarketQuote, type ConfirmMarket, type MarketOrder } from '@crawlfoundry/contracts/market-orders'
import { AttentionRanking, type AttentionReport } from '@crawlfoundry/contracts/order-attention'
import { errorLabel, RequestError } from '../../apps/web/src/api-response.ts'
import { buyAnalysis } from '../../apps/web/src/competitors-purchase.ts'
import { buyMissing, measureMissing } from '../../apps/web/src/order-attention-buy.ts'

await test('AI limits explain the refusal only for an explicit server reason', () => {
  const day = new RequestError('limit_reached', 'day', { reason: 'ai_day' })
  const month = new RequestError('limit_reached', 'month', { reason: 'ai_month' })
  assert.equal(errorLabel(day), 'aiDayLimit')
  assert.equal(errorLabel(month), 'aiMonthLimit')
  assert.equal(errorLabel(new RequestError('limit_reached')), 'limit')
})

const workspaceId = WorkspaceId.parse(randomUUID())
const today = new Date().toISOString().slice(0, 10)
const market = {
  engine: 'google',
  market: 'DE',
  language: 'de',
  device: 'desktop',
  location: null,
} as const
const active = () => true

// Accepts the first order and refuses the second one with the given code.
function supplier(code: 'spending_limit' | 'limit_reached', availableCents = 100, refuseQuote = false) {
  const bought: string[] = []
  const quotes = new Map<string, MarketQuote>()
  return {
    bought,
    quoteMarket: (request: QuoteMarket) => {
      if (refuseQuote) return Promise.reject(new RequestError(code))
      const quote = MarketQuote.parse({
        id: randomUUID(),
        domain: request.selection.domain,
        kind: request.selection.kind,
        report: request.report,
        host: 'supplier.example',
        simulated: true,
        rows: 20,
        maximumCents: 3,
        priceVersion: 1,
        matchesPreview: true,
        expiresAt: Date.now() + 300000,
        availableCents,
        documentId: null,
        pending: false,
      })
      quotes.set(quote.id, quote)
      return Promise.resolve(quote)
    },
    buyMarket: (consent: ConfirmMarket): Promise<MarketOrder> => {
      bought.push(consent.id)
      if (bought.length > 1) return Promise.reject(new RequestError(code))
      const quote = quotes.get(consent.id)!
      return Promise.resolve({ ...quote, state: 'queued', chargedCents: null, acceptedAt: Date.now() })
    },
  }
}

await test('a purchase stops at the own allowance like at a budget, and says which one it was', async () => {
  const modules = ['history', 'pages', 'totals'] as const
  const prices = AnalysisPrices.parse({
    workspaceId,
    canBuy: true,
    canManage: true,
    items: modules.map((module, i) => ({
      domain: 'shop.example',
      module,
      maximumCents: 3,
      previewId: String(i).repeat(64),
    })),
  })
  const lines = modules.map((module) => ({ domain: 'shop.example', module }))
  const analysis = { workspaceId, prices, lines, market, from: today, to: today }
  const reports: AttentionReport[] = modules.map((module) => ({
    workspaceId,
    state: 'open',
    at: 1,
    maximumCents: 3,
    request: {
      selection: {
        kind: 'domainSnapshot',
        domain: 'shop.example',
        market,
        from: today,
        to: today,
        page: 1,
      },
      refresh: true,
      report: { type: module },
    },
  }))
  for (const code of ['spending_limit', 'limit_reached'] as const) {
    const own = code === 'spending_limit'
    const limit = own ? { limit: { workspaceId, refused: true } } : {}

    // The first order stays, the refused one is not repeated and the third never sent.
    const competitors = supplier(code)
    const result = await buyAnalysis(analysis, competitors, active)
    assert.deepEqual(result, {
      ordered: [{ ...lines[0], orderId: competitors.bought[0] }],
      blocked: own ? 'spending' : 'budget',
    })
    assert.equal(competitors.bought.length, 2)

    const missing = supplier(code)
    const steps: number[] = []
    assert.deepEqual(
      await buyMissing(
        reports,
        () => missing,
        active,
        (n) => steps.push(n),
      ),
      {
        ordered: 1,
        stop: 'budget',
        ...limit,
      },
    )
    assert.equal(missing.bought.length, 2)
    assert.deepEqual(steps, [1])

    // Already refused while asking for the price: nothing is bought.
    const early = supplier(code, 100, true)
    assert.deepEqual(await buyAnalysis(analysis, early, active), {
      ordered: [],
      blocked: own ? 'spending' : 'offers',
    })
    assert.deepEqual(
      await buyMissing(
        reports,
        () => early,
        active,
        () => assert.fail(),
      ),
      {
        ordered: 0,
        stop: 'budget',
        ...limit,
      },
    )
    assert.equal(early.bought.length, 0)

    let calls = 0
    const target = { id: randomUUID(), version: 1 }
    const request = { kind: 'serp', depth: 10, targets: [target], fresh: true }
    const item = AttentionRanking.parse({
      workspaceId,
      state: 'open',
      at: 1,
      request,
      phrases: ['rosen'],
    })
    const quote = KeywordQuote.parse({
      id: randomUUID(),
      workspaceId,
      organizationId: randomUUID(),
      kind: 'serp',
      depth: 10,
      channel: 'cloud',
      simulated: true,
      priceVersion: 1,
      maximumCents: 3,
      externalUsd: null,
      createdAt: Date.now(),
      expiresAt: Date.now() + 300000,
      fresh: true,
      items: [{ ...target, measuredAt: null, unit: target.id }],
    })
    const measured = await measureMissing(
      [1, 2].map(() => ({ item, quote, key: randomUUID() })),
      () => ({
        confirmKeywordOrder: () => {
          calls++
          return Promise.reject(new RequestError(code))
        },
      }),
      active,
    )
    assert.deepEqual(measured, { ordered: 0, stop: 'budget', ...limit })
    assert.equal(calls, 1)
  }

  // Too little left according to the offer: nothing is sent, and the notice gets
  // the price and the smallest rest to tell whose limit it is.
  const short = supplier('spending_limit', 2)
  assert.deepEqual(await buyAnalysis(analysis, short, active), {
    ordered: [],
    blocked: 'budget',
    short: { needed: 9, available: 2, limit: undefined },
  })
  assert.deepEqual(
    await buyMissing(
      reports,
      () => short,
      active,
      () => assert.fail(),
    ),
    {
      ordered: 0,
      stop: 'budget',
      limit: { workspaceId, needed: 3, available: 2, limit: undefined },
    },
  )
  assert.equal(short.bought.length, 0)
})
