import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { MarketQuote, type ConfirmMarket, type MarketOrder } from '@crawlfoundry/contracts/market-orders'
import { blocks, regularBlocks } from '@crawlfoundry/contracts/domain-view'
import { RequestError } from '../../apps/web/src/api-response.ts'
import {
  buyReviewed as buyBundled,
  checkedOffer,
  domainRequest,
  newBundle,
  reviewOffers,
  type Offer,
} from '../../apps/web/src/domain-view-purchase.ts'

const bundle = newBundle('domain')
type Buy = Parameters<typeof buyBundled>
const buyReviewed = (review: Buy[0], active: Buy[1], buy: Buy[2]) =>
  buyBundled(review, active, buy, bundle)

const target = {
  domain: 'shop.example',
  market: { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null },
  today: new Date().toISOString().slice(0, 10),
} as const
const active = () => true
function offer(line: Parameters<typeof domainRequest>[1] = { module: 'history' }) {
  const request = domainRequest(target, line)
  return checkedOffer(
    request,
    MarketQuote.parse({
      id: randomUUID(),
      domain: target.domain,
      kind: request.selection.kind,
      host: 'supplier.example',
      simulated: false,
      rows: 12,
      maximumCents: 13,
      priceVersion: 4,
      expiresAt: Date.now() + 300000,
      availableCents: 100,
      pricing: { baseUsd: '0.12', rowUsd: '0.0012', externalUsd: '0.1344', eurPerUsd: '0.95' },
      documentId: null,
      pending: false,
      report: request.report,
    }),
  )
}
await test('ads and purchased losses need their own explicit selection', () => {
  const ordinary: readonly string[] = regularBlocks.flatMap((block) => [...blocks[block]])
  for (const module of [...blocks.ads, ...blocks.losses]) {
    assert.ok(!ordinary.includes(module))
    const { request, quote } = offer({ module })
    assert.equal(request.selection.kind, 'domainSnapshot')
    assert.deepEqual(quote.report, { type: module })
    assert.equal(quote.maximumCents, 13)
  }
})

const receipt = ({ quote }: Offer): MarketOrder => ({
  ...quote,
  state: 'queued',
  chargedCents: null,
  acceptedAt: Date.now(),
  externalUsd: quote.pricing?.externalUsd,
})
const noBuy = () => assert.fail('Unexpected purchase')

await test('price, quantity and selection stay bound to the reviewed domain offers', async () => {
  for (const change of [
    (q: MarketQuote) => q.maximumCents++,
    (q: MarketQuote) => q.rows++,
    (q: MarketQuote) => q.priceVersion++,
    (q: MarketQuote) => (q.pricing!.externalUsd = '0.1345'),
    (q: MarketQuote) => (q.pricing!.eurPerUsd = '1.00'),
    (q: MarketQuote) => (q.report = { type: 'pages' }),
    (q: MarketQuote) => (q.report!.rival = 'other.example'),
    (q: MarketQuote) => (q.id = randomUUID()),
  ]) {
    const item = offer({ module: 'gap', rival: 'rival.example' })
    const review = reviewOffers([item])
    change(item.quote)
    assert.equal(await buyReviewed(review, active, noBuy), 'changed')
  }
  const { request, quote } = offer({ module: 'rivals' })
  assert.throws(
    () => checkedOffer(request, { ...quote, report: { type: 'rivals', domains: ['other.example'] } }),
    RequestError,
  )
  assert.throws(() => checkedOffer(request, { ...quote, domain: 'other.example' }), RequestError)
  assert.throws(() => checkedOffer(request, { ...quote, report: { type: 'totals' } }), RequestError)
})

await test('expiry, exhausted budget or a cancelled review stops before any purchase', async () => {
  const first = offer()
  const next = offer({ module: 'ranked' })
  next.quote.expiresAt = Date.now() - 1
  assert.equal(await buyReviewed(reviewOffers([first, next]), active, noBuy), 'changed')
  assert.equal(await buyReviewed(reviewOffers([first]), () => false, noBuy), 'changed')
  const later = offer({ module: 'ranked' })
  later.quote.availableCents = 25
  assert.equal(await buyReviewed(reviewOffers([first, later]), active, noBuy), 'budget')
})

await test('one confirmation cannot mix balances or accept a receipt for another payer', async () => {
  const first = offer()
  const second = offer({ module: 'pages' })
  first.quote.pricing = second.quote.pricing = undefined
  first.quote.payer = 'wallet'
  second.quote.payer = 'connect'
  assert.equal(await buyReviewed(reviewOffers([first, second]), active, noBuy), 'changed')
  const result = await buyReviewed(reviewOffers([first]), active, () =>
    Promise.resolve({ ...receipt(first), payer: 'connect' }),
  )
  assert.equal(result, 'unclear')
})

await test('a simulated debit cannot be combined with a supplier invoice or accepted as its receipt', async () => {
  const direct = offer()
  const simulation = offer({ module: 'pages' })
  simulation.quote.simulated = true
  simulation.quote.pricing = undefined
  const testReview = reviewOffers([simulation])
  assert.equal(testReview.externalUsd, null)
  assert.equal(testReview.maximumCents, 13)
  assert.equal(await buyReviewed(reviewOffers([direct, simulation]), active, noBuy), 'changed')
  const result = await buyReviewed(reviewOffers([direct]), active, () =>
    Promise.resolve({ ...receipt(direct), simulated: true }),
  )
  assert.equal(result, 'unclear')
})

await test('only the confirmed IDs are sent, with exact USD totals and no new charge for reuse or pending work', async () => {
  const first = offer()
  const next = offer({ module: 'gap', rival: 'rival.example' })
  next.quote.pricing!.externalUsd = '0.100000000000000001'
  const reused = offer({ module: 'pages' })
  const pending = offer({ module: 'totals' })
  Object.assign(reused.quote, { documentId: randomUUID(), maximumCents: 0, pricing: undefined })
  Object.assign(pending.quote, { pending: true, maximumCents: 0, pricing: undefined })
  const review = reviewOffers([first, reused, pending, next])
  assert.equal(review.externalUsd, '0.234400000000000001')
  assert.equal(review.maximumCents, 26)
  const sent: ConfirmMarket[] = []
  assert.equal(
    await buyReviewed(review, active, (input) => {
      sent.push(input)
      return Promise.resolve(receipt(sent.length === 1 ? first : next))
    }),
    'done',
  )
  assert.deepEqual(
    sent,
    [first, next].map(({ quote }) => ({
      id: quote.id,
      maximumCents: quote.maximumCents,
      priceVersion: quote.priceVersion,
      externalUsd: quote.pricing?.externalUsd,
      confirmed: true,
      bundle,
    })),
  )
})

await test('a conflict or a change after the first order stops the remaining batch', async () => {
  for (const reason of ['conflict', 'limit_reached', 'changed'] as const) {
    const first = offer()
    const next = offer({ module: 'pages' })
    let sent = 0
    const result = await buyReviewed(reviewOffers([first, next]), active, () => {
      sent++
      if (reason !== 'changed') throw new RequestError(reason)
      next.quote.maximumCents++
      return Promise.resolve(receipt(first))
    })
    assert.equal(sent, 1)
    assert.equal(result, reason === 'limit_reached' ? 'budget' : 'changed')
  }
})

await test('a terminal or uncertain receipt never retries or sends the next order', async () => {
  for (const state of ['failed', 'cancelled', 'unresolved', 'network', 'wrong_id'] as const) {
    const first = offer()
    const review = reviewOffers([first, offer({ module: 'pages' })])
    let sent = 0
    const result = await buyReviewed(review, active, () => {
      sent++
      if (state === 'network') return Promise.reject(new RequestError('network'))
      if (state === 'wrong_id') return Promise.resolve({ ...receipt(first), id: randomUUID() })
      return Promise.resolve({ ...receipt(first), state })
    })
    assert.equal(sent, 1)
    assert.equal(result, state === 'failed' || state === 'cancelled' ? 'stopped' : 'unclear')
  }
})

await test('a first fetch of a folder takes over what is saved, only a renewal buys again', () => {
  const folder = { scope: 'folder', path: '/blog' } as const
  for (const [module, kind] of [
    ['targetKeywords', 'domainSnapshot'],
    ['targetPages', 'domainSnapshot'],
    ['targetReferrers', 'marketLinks'],
    ['targetLinks', 'marketLinks'],
  ] as const) {
    const request = domainRequest(target, { module, target: folder })
    assert.deepEqual(
      [request.selection.kind, request.refresh, request.report],
      [kind, false, { type: module, target: folder }],
    )
    assert.equal(domainRequest(target, { module, target: folder, renew: true }).refresh, true)
    const { quote } = offer({ module, target: folder })
    // An offer for another part of the domain is never shown or bought.
    const other = { type: module, target: { scope: 'folder', path: '/shop' } } as const
    assert.throws(() => checkedOffer(request, { ...quote, report: other }))
    assert.throws(() => checkedOffer(request, { ...quote, report: { type: module } }))
  }
  assert.equal(domainRequest(target, { module: 'history' }).refresh, true)
})
