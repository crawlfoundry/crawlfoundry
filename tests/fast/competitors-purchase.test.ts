import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { AnalysisPrices } from '@crawlfoundry/contracts/competitors'
import type { QuoteMarket } from '@crawlfoundry/contracts/market-library'
import {
  MarketQuote,
  OrderBundle,
  type ConfirmMarket,
  type MarketOrder,
} from '@crawlfoundry/contracts/market-orders'
import { RequestError } from '../../apps/web/src/api-response.ts'
import { acceptAnalysis, buyAnalysis } from '../../apps/web/src/competitors-purchase.ts'

function matrix(simulated = true) {
  const domain = 'shop.example'
  const workspaceId = randomUUID()
  const prices = AnalysisPrices.parse({
    workspaceId,
    canBuy: true,
    canManage: true,
    items: ['history', 'pages', 'gap'].map((module, i) => ({
      domain,
      module,
      ...(module === 'gap' && { rival: 'rival.example' }),
      maximumCents: 3,
      previewId: String(i).repeat(64),
    })),
  })
  const lines = prices.items.map(({ domain, module, rival }) => ({ domain, module, rival }))
  const today = new Date().toISOString().slice(0, 10)
  const selection = {
    workspaceId,
    prices,
    lines,
    from: today,
    to: today,
    market: {
      engine: 'google',
      market: 'DE',
      language: 'de',
      device: 'desktop',
      location: null,
    } as const,
  }
  const quotes = lines.map(({ domain, module, rival }) =>
    MarketQuote.parse({
      id: randomUUID(),
      domain,
      kind: 'domainSnapshot',
      report: { type: module, rival },
      host: 'supplier.example',
      simulated,
      rows: 20,
      maximumCents: 3,
      priceVersion: 4,
      matchesPreview: true,
      expiresAt: Date.now() + 300000,
      availableCents: 9,
      documentId: null,
      pending: false,
      ...(!simulated && {
        pricing: { baseUsd: '0.02', rowUsd: '0.0005', externalUsd: '0.03', eurPerUsd: '0.95' },
      }),
    }),
  )
  const requests: QuoteMarket[] = []
  const confirmations: ConfirmMarket[] = []
  const client = {
    quoteMarket: (request: QuoteMarket) => {
      requests.push(request)
      return Promise.resolve(quotes[requests.length - 1]!)
    },
    buyMarket: (consent: ConfirmMarket): Promise<MarketOrder> => {
      confirmations.push(consent)
      const quote = quotes.find((q) => q.id === consent.id)!
      return Promise.resolve({
        ...quote,
        state: 'queued',
        chargedCents: null,
        acceptedAt: Date.now(),
        externalUsd: quote.pricing?.externalUsd,
      })
    },
  }
  const submit = (active = () => true) => buyAnalysis(selection, client, active)
  const tracked = lines.map((line, i) => ({ ...line, orderId: quotes[i]!.id }))
  return { submit, selection, client, requests, quotes, confirmations, tracked }
}

await test('a local revocation stops the next part before sending it', async () => {
  const m = matrix()
  const result = await buyAnalysis(m.selection, m.client, () => true, {
    cents: 9,
    allowed: () => !m.confirmations.length,
  })
  assert.equal(m.confirmations.length, 1)
  assert.deepEqual(result, { ordered: m.tracked.slice(0, 1), declined: true })
})

await test('competitors refuse a changed or unverified cell before any reservation, even under ten cents', async () => {
  for (const change of [
    (q: MarketQuote) => q.maximumCents++,
    (q: MarketQuote) => q.maximumCents--,
    (q: MarketQuote) => (q.matchesPreview = false),
    (q: MarketQuote) => delete q.matchesPreview,
    (q: MarketQuote) => (q.domain = 'other.example'),
    (q: MarketQuote) => (q.report = { type: 'pages' }),
    (q: MarketQuote) => (q.report!.rival = 'other.example'),
    (q: MarketQuote) => (q.expiresAt = Date.now() - 1),
    (q: MarketQuote) => q.priceVersion++,
    (q: MarketQuote) => (q.simulated = false),
  ]) {
    const m = matrix()
    change(m.quotes[2]!)
    assert.equal((await m.submit()).blocked, 'changed')
    assert.equal(m.confirmations.length, 0)
  }
  const fx = matrix(false)
  fx.quotes[2]!.pricing!.eurPerUsd = '0.950000000000001'
  assert.equal((await fx.submit()).blocked, 'changed')
  assert.equal(fx.confirmations.length, 0)
})

await test('competitors reject unscoped, ambiguous or legacy prices and check the whole budget', async () => {
  for (const change of [
    (m: ReturnType<typeof matrix>) => (m.selection.workspaceId = randomUUID()),
    (m: ReturnType<typeof matrix>) => (m.selection.prices.canManage = false),
    (m: ReturnType<typeof matrix>) => delete m.selection.prices.items[0]!.previewId,
    (m: ReturnType<typeof matrix>) => m.selection.prices.items.push(m.selection.prices.items[0]!),
    (m: ReturnType<typeof matrix>) => m.selection.lines.push(m.selection.lines[0]!),
    (m: ReturnType<typeof matrix>) => (m.quotes[2]!.id = m.quotes[0]!.id),
  ]) {
    const m = matrix()
    change(m)
    assert.equal((await m.submit()).blocked, 'changed')
    assert.equal(m.confirmations.length, 0)
  }
  const m = matrix()
  m.quotes[2]!.availableCents = 8
  assert.equal((await m.submit()).blocked, 'budget')
  assert.equal(m.confirmations.length, 0)
  const full = matrix()
  full.client.quoteMarket = () => Promise.reject(new RequestError('quotes_open'))
  assert.equal((await full.submit()).blocked, 'offers')
  assert.equal(full.confirmations.length, 0)
})

await test('competitors confirm only exact invoice ceilings and count already available or pending parts as free', async () => {
  const m = matrix(false)
  Object.assign(m.quotes[0]!, { documentId: randomUUID(), maximumCents: 0, matchesPreview: undefined })
  Object.assign(m.quotes[1]!, { pending: true, maximumCents: 0, matchesPreview: undefined })
  const gap = m.quotes[2]!
  gap.availableCents = 3
  assert.deepEqual(await m.submit(), { ordered: m.tracked })
  const bundle = OrderBundle.parse(m.confirmations[0]?.bundle)
  assert.equal(bundle.kind, 'competitors')
  assert.deepEqual(m.confirmations, [
    { id: gap.id, maximumCents: 3, priceVersion: 4, confirmed: true, externalUsd: '0.03', bundle },
  ])
  assert.deepEqual(
    m.requests.map((r) => r.previewId),
    m.selection.prices.items.map((p) => p.previewId),
  )
  assert.ok(m.requests.every((r) => !r.refresh))
  assert.deepEqual(m.requests[2]!.report, { type: 'gap', rival: 'rival.example' })
})

await test('one click lists all its parts under one entry and the next click under another', async () => {
  const m = matrix()
  await m.submit()
  assert.equal(m.confirmations.length, 3)
  const [first, ...rest] = m.confirmations.map((c) => OrderBundle.parse(c.bundle))
  assert.equal(first?.kind, 'competitors')
  for (const bundle of rest) assert.deepEqual(bundle, first)
  const next = matrix()
  await next.submit()
  assert.notEqual(next.confirmations[0]?.bundle?.id, first?.id)
})

await test('competitors track accepted or uncertain parts without continuing after a lost reply, failed order or changed context', async () => {
  for (const blocked of ['unclear', 'stopped', 'changed', 'budget'] as const) {
    const m = matrix()
    const accept = m.client.buyMarket
    m.client.buyMarket = async (consent) => {
      const receipt = await accept(consent)
      if (m.confirmations.length === 2) {
        if (blocked === 'unclear') throw new RequestError('network')
        if (blocked === 'budget') throw new RequestError('limit_reached')
        if (blocked === 'stopped') return { ...receipt, state: 'failed', chargedCents: 0 }
      }
      return receipt
    }
    const result = await m.submit(() => blocked !== 'changed' || m.confirmations.length === 0)
    assert.equal(result.blocked, blocked)
    assert.equal(m.confirmations.length, blocked === 'changed' ? 1 : 2)
    assert.deepEqual(result.ordered, m.tracked.slice(0, blocked === 'unclear' ? 2 : 1))
  }
})

await test('renewal requires an explicit second step even for a quiet three-cent gap', async () => {
  const m = matrix()
  m.selection.prices.items[2]!.refresh = true
  const result = await buyAnalysis(m.selection, m.client, () => true, { cents: 9, allowed: () => true })
  assert.deepEqual(
    m.requests.map((r) => r.refresh),
    [false, false, true],
  )
  assert.equal(m.confirmations.length, 0)
  assert.ok(result.review)
  assert.equal(result.review.maximumCents, 9)
  await acceptAnalysis(m.selection.lines, result.review, m.client, () => true)
  assert.deepEqual(
    m.confirmations.map((c) => c.id),
    m.quotes.map((q) => q.id),
  )
  assert.equal(m.requests.length, 3)
})
