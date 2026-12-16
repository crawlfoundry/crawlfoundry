import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Index, Stored } from '@crawlfoundry/contracts/documents'
import { MarketSelection } from '@crawlfoundry/contracts/market-library'
import { MarketOrder, MarketQuote } from '@crawlfoundry/contracts/market-orders'
import { policy } from '@crawlfoundry/core'
import { marketEntry } from '@crawlfoundry/core/market-library'
import { purchaseMarket, simulatedMarket, supplierScope } from '@crawlfoundry/core/market-supplier'
import { marketOrders, openDatabase } from '@crawlfoundry/database'
import { local } from '../../tools/local.ts'
import { featureClient, ok } from '../features.ts'
import { expectProblem } from '../client.ts'

const today = new Date().toISOString().slice(0, 10)
const selection = MarketSelection.parse({
  domain: 'shop.example',
  kind: 'domainSnapshot',
  from: '2025-11-01',
  to: today,
  page: 1,
  market: { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null },
})
const quotePath = 'documents/quote-market',
  buy = 'documents/buy-market'
const consent = ({ id, priceVersion, maximumCents }: MarketQuote) => ({
  id,
  priceVersion,
  maximumCents,
  confirmed: true,
})

await test('each module is quoted, consented, published, reused and erased on its own', async () => {
  await using site = await local({ worker: false, marketPurchases: { manual: true } })
  const config = site.marketSupplier
  assert.ok(config)
  await using resources = new AsyncDisposableStack()
  const { call } = await featureClient(site, 'owner')
  const offer = async (extra: Record<string, unknown> = {}) =>
    MarketQuote.parse(await ok(await call(quotePath, { selection, refresh: false, ...extra })))
  const order = async (q: MarketQuote) => MarketOrder.parse(await ok(await call(buy, consent(q))))
  const pages = { type: 'pages' as const }

  await expectProblem(
    await call(quotePath, { selection, refresh: false, report: { type: 'anchors' } }),
    400,
  )
  const module = await offer({ report: pages, rows: 1 })
  assert.deepEqual([module.report, module.rows, module.documentId], [pages, 1, null])
  assert.ok(module.maximumCents > 0)
  const queued = await order(module)
  assert.deepEqual([queued.state, queued.report], ['queued', pages])
  assert.equal((await offer({ report: pages })).pending, true)
  // The standard snapshot and other modules keep their own consent.
  const standard = await offer()
  assert.deepEqual([standard.pending, standard.report], [false, undefined])
  assert.equal((await offer({ report: { type: 'rivals' } })).pending, false)

  // Worker steps with the confirmed plan, including the module and quantity.
  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  resources.defer(() => worker.close())
  const claim = await marketOrders.claim(worker, module.id, supplierScope(config))
  assert.ok(claim)
  assert.deepEqual([claim.plan.report, claim.plan.rows], [pages, 1])
  const authorize = () => marketOrders.authorizeDispatch(worker, module.id, claim.generation)
  const result = await purchaseMarket(
    config,
    module.id,
    claim.plan,
    false,
    authorize,
    simulatedMarket(config),
  )
  assert.ok(result.state === 'complete' && result.body.kind === 'domainReport')
  const { organizationId, workspaceId, customerId, grantId, keepCopy, validUntil } = config
  const grant = { organizationId, workspaceId, customerId, grantId, keepCopy, expiresAt: validUntil }
  const { item } = marketEntry(grant, result.body, 'purchase')
  const proof = {
    chargedCents: result.chargedCents,
    documentId: item.id,
    token: item.token,
    body: item.body,
  }
  assert.ok(await marketOrders.finish(worker, module.id, claim.generation, 'complete', proof))

  const done = await order(module)
  assert.deepEqual([done.state, done.documentId, done.report], ['complete', item.id, pages])
  const stored = Stored.parse(await ok(await call('documents/domainReport/' + item.id)))
  assert.equal(stored.reportType, 'pages')
  assert.ok(stored.body.kind === 'domainReport' && stored.body.delivery === 'purchase')
  const browse = { kind: 'domainReport', domain: selection.domain, page: 1 }
  const listed = Index.parse(
    await ok(await call('documents/browse', { ...browse, reportType: 'pages' })),
  )
  assert.deepEqual(
    listed.items.map((row) => [row.id, row.reportType]),
    [[item.id, 'pages']],
  )
  assert.equal(
    Index.parse(await ok(await call('documents/browse', { ...browse, reportType: 'rivals' }))).total,
    0,
  )

  // A matching module is offered free. Other modules and the standard snapshot are not.
  const reused = await offer({ report: pages, rows: 1 })
  assert.deepEqual([reused.documentId, reused.maximumCents], [item.id, 0])
  assert.equal((await offer({ report: { type: 'rivals' } })).documentId, null)
  assert.equal((await offer()).documentId, null)

  // No save can create or replace a purchased module.
  const draft = { id: item.id, version: null, title: 'Copy', body: stored.body, maximumCents: 0 }
  await expectProblem(await call('documents/save', draft), 403)

  const removed = { id: item.id, kind: 'domainReport', version: stored.version, confirmed: true }
  await ok(await call('documents/remove', removed))
  assert.equal((await offer({ report: pages, rows: 1 })).documentId, null)
  // The receipt remains, without the erased document.
  const receipt = await order(module)
  assert.deepEqual(
    [receipt.state, receipt.documentId, receipt.chargedCents],
    ['complete', null, result.chargedCents],
  )
})
