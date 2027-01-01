// A website named www.shop.example: market data is offered, bought once and found under one
// target in both spellings, while the website keeps its name.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { BacklinkPrices, BacklinkView } from '@crawlfoundry/contracts/backlinks'
import {
  DomainModules,
  DomainStatus,
  RecentDomains,
  SurfaceOpened,
} from '@crawlfoundry/contracts/domain-profile'
import { MarketOffers } from '@crawlfoundry/contracts/market-library'
import { MarketOrder, MarketQuote } from '@crawlfoundry/contracts/market-orders'
import { policy } from '@crawlfoundry/core'
import { simulatedMarket } from '@crawlfoundry/core/market-supplier'
import { openDatabase } from '@crawlfoundry/database'
import { marketProcessor } from '@crawlfoundry/worker/market'
import { local } from '../../tools/local.ts'
import { featureClient, ok } from '../features.ts'
import { browse, buy, consent, quotePath, snapshotSelection } from './market-snapshot.ts'

const bare = 'shop.example'
const www = 'www.shop.example'

await test('a www website buys and reads its market data like any other', async () => {
  await using site = await local({ worker: false, marketPurchases: { manual: true } })
  const config = site.marketSupplier
  assert.ok(config)
  await using resources = new AsyncDisposableStack()
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  resources.defer(() => db.end())
  await db.query('UPDATE app.workspace SET domain=$2 WHERE id=$1', [site.fixture.a, www])
  const { call } = await featureClient(site, 'owner')
  const today = new Date().toISOString().slice(0, 10)
  const selection = snapshotSelection(today)
  const { market } = selection
  const status = async (domain: string, client = call) =>
    DomainStatus.parse(
      await ok(await client('domain-profile/status', { domain, group: 'keywords', market })),
    )
  const offer = async (domain: string, refresh = false) =>
    MarketQuote.parse(await ok(await call(quotePath, { selection: { ...selection, domain }, refresh })))

  const first = await status(www)
  assert.deepEqual([first.domain, first.canBuy, first.blocked], [bare, true, null])
  assert.ok(first.modules.find((m) => m.module === 'ranked')?.price)
  // A person without the right still learns that this is the reason.
  const reader = await featureClient(site, 'reader')
  const refused = await status(www, reader.call)
  assert.deepEqual([refused.canBuy, refused.blocked?.reason], [false, 'rights'])

  // One order: the other spelling meets the open purchase instead of buying again.
  const quote = await offer(www)
  assert.deepEqual([quote.domain, quote.maximumCents], [bare, 17])
  assert.equal(MarketOrder.parse(await ok(await call(buy, consent(quote)))).state, 'queued')
  for (const domain of [bare, www]) {
    const again = await offer(domain, true)
    assert.deepEqual([again.pending, again.maximumCents], [true, 0])
  }
  const keys = await db.query(
    'SELECT DISTINCT purchase_key FROM jobs.market_order WHERE workspace_id=$1',
    [site.fixture.a],
  )
  assert.equal(keys.rowCount, 1)

  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  resources.defer(() => worker.close())
  const stop = new AbortController()
  resources.defer(() => stop.abort())
  await marketProcessor(worker, stop.signal, {
    config,
    send: simulatedMarket(config, () => 'complete'),
  }).tick()

  // Both spellings find the one saved document.
  const found = await Promise.all(
    [bare, www].map(async (domain) => {
      const offers = MarketOffers.parse(await ok(await call(browse, { ...selection, domain })))
      const ranked = (await status(domain)).modules.find((m) => m.module === 'ranked')
      assert.equal(ranked?.state, 'ready')
      assert.equal(ranked.day, today)
      assert.equal(ranked.fresh, true)
      return [offers.order?.documentId, (await offer(domain)).documentId, ranked.day]
    }),
  )
  assert.ok(found[0]?.[0])
  assert.equal(found[0][0], found[0][1])
  assert.deepEqual(found[0], found[1])

  await ok(await call('domain-profile/opened', { domain: www, surface: 'domainOverview' }))
  const recent = RecentDomains.parse(await ok(await call('domain-profile/recent', { market })))
  assert.equal(recent.items[0]?.domain, bare)
  assert.equal(recent.items[0]?.day, found[0][2])
  assert.ok(recent.items[0]?.parts.some((part) => part.module === 'ranked' && part.fresh))
  const domains = [www, ...Array.from({ length: 19 }, (_, i) => `site${i}.example`)]
  const query = { domains, group: 'keywords', market, summaryOnly: true }
  const saved = DomainModules.parse(await ok(await call('domain-profile/modules', query)))
  assert.deepEqual(saved.documents, [])
  assert.ok(saved.items)
  assert.equal(saved.items.length, 20)
  assert.equal(saved.items[0]?.day, recent.items[0]?.day)
  assert.equal(saved.items[1]?.day, null)
  assert.equal(saved.items[1]?.visits, null)
  assert.equal(
    (await call('domain-profile/modules', { ...query, domains: [...domains, 'extra.example'] })).status,
    400,
  )
  assert.equal((await call('domain-profile/recent', { market, userId: 'other' })).status, 400)

  // The website recognizes its own link data and keeps its competitors.
  const view = BacklinkView.parse(await ok(await call('backlinks/view', { domain: www, span: 30 })))
  assert.deepEqual([view.domain, view.own, view.rivals[0]?.own], [bare, true, true])
  const prices = BacklinkPrices.parse(await ok(await call('backlinks/prices', { domain: www })))
  assert.deepEqual([prices.domain, prices.canBuy], [bare, true])
  assert.ok(prices.sources.length > 0)
  const opened = SurfaceOpened.parse(
    await ok(await call('domain-profile/opened', { domain: www, surface: 'backlinks' })),
  )
  assert.equal(opened.domain, bare)
  assert.ok((await status(bare)).opened.backlinks)

  const kept = await db.query('SELECT domain FROM app.workspace WHERE id=$1', [site.fixture.a])
  assert.deepEqual(kept.rows, [{ domain: www }])
})
