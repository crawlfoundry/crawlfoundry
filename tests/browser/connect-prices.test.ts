// The price and the receipt of an installation that pays from its balance at Crawl Foundry.
// The server sends euros only (tests/db/connect-app-prices.test.ts), here is how they read.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Route } from 'playwright'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { KeywordOrders, KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import { MarketQuote } from '@crawlfoundry/contracts/market-orders'
import { OrderPage } from '@crawlfoundry/contracts/orders'
import type { z } from 'zod'
import { ok } from '../features.ts'
import { orderFixture } from '../keyword-orders.ts'
import { product } from './product.ts'
import { withComponent } from './component-page.ts'

const changed =
  <T>(schema: z.ZodType<T>, change: (value: T) => void) =>
  async (route: Route) => {
    if (route.request().url().endsWith('/keywords/orders') && route.request().method() !== 'GET')
      return route.fallback()
    const response = await route.fetch({ maxRedirects: 0 })
    const value = schema.parse(await response.json())
    change(value)
    await route.fulfill({ response, json: value })
  }

await test('a balance at Crawl Foundry reads in euros from the price to the receipt', async () => {
  await using p = await product(undefined, undefined, undefined, {
    open: false,
    marketPurchases: true,
    simulateKeywords: true,
  })
  const { site, page, dialog, click, accept } = p
  await using t = await orderFixture(undefined, site)
  await t.add(['gartenmöbel'])
  const selection = {
    ...{ kind: 'domainSnapshot', domain: 'shop.example', from: '2025-11-01', to: '2025-11-30' },
    market: { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null },
    page: 1,
  }
  const quote = await ok(await t.user.call('documents/quote-market', { refresh: false, selection }))
  const { id, maximumCents, priceVersion } = MarketQuote.parse(quote)

  const api = site.origin + '/api/v1/'
  const own = api + 'workspaces/' + site.fixture.a + '/keywords/'
  let revision = -1
  await page.route(
    api + 'dashboard',
    changed(Dashboard, ({ directory, sites }) => {
      revision = sites.find((item) => item.workspaceId === site.fixture.a)?.revision ?? -1
      if (directory) directory.linked = true
    }),
  )
  await page.route(
    own + 'orders',
    changed(KeywordOrders, (value) => {
      value.simulated = false
    }),
  )
  await page.route(
    own + 'quotes',
    changed(KeywordQuote, (value) => {
      Object.assign(value, { channel: 'connect', simulated: false })
    }),
  )
  await page.route(
    api + 'dashboard/orders',
    changed(OrderPage, ({ rows }) => {
      for (const { detail } of rows)
        if (detail.channel === 'market') {
          detail.simulated = false
          detail.payer = 'connect'
        }
    }),
  )

  await page.goto(site.origin + '/#/datenbank?site=' + site.fixture.a)
  await page.getByRole('checkbox', { name: 'Seite auswählen' }).check()
  await click('Daten abrufen')
  await accept('Preis prüfen')
  await dialog.getByRole('button', { name: /^Kostenpflichtig abrufen · höchstens 0,0\d\s*€$/ }).waitFor()
  const offer = await dialog.innerText()
  assert.match(offer, /Guthaben bei Crawl Foundry/)
  assert.doesNotMatch(offer, /USD|\$|separat|Geschenkguthaben/)
  // Finishing another order refreshes the same site while the offer is open.
  const before = revision
  assert.ok(before >= 0)
  const refreshed = page.waitForResponse(
    (r) => revision > before && r.url() === own + 'orders' && r.request().method() === 'GET',
  )
  await ok(
    await t.user.call('documents/buy-market', { id, maximumCents, priceVersion, confirmed: true }),
  )
  await refreshed
  assert.equal(await dialog.innerText(), offer)
  await p.screens('connect-price')
  await page.keyboard.press('Escape')

  await page.goto(site.origin + '/#/overview')
  await page.getByRole('link', { name: 'Alle Aufträge', exact: true }).first().click()
  await page
    .getByRole('main')
    .getByRole('button', { name: /^Domain-Daten/ })
    .click()
  await dialog.getByText('Auftragsbeleg · Domain-Daten').waitFor()
  const receipt = await dialog.innerText()
  assert.match(receipt, /Abrechnung\s+Connect/)
  assert.match(receipt, /0,17\s*€/)
  assert.doesNotMatch(receipt, /USD|\$|Direktabrechnung/)
  await p.screens('connect-receipt')
  p.clean()
})

// The current account deliberately differs from the quote and from the receipt.
await test('market purchase windows show just the payer of each offer', async () => {
  const component = `
    import {createRoot} from 'react-dom/client'
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query'
    import {PageContext} from './context.ts'
    import {translator} from './messages.ts'
    import {MarketPurchase, OrderSummary} from './market-purchase.tsx'
    import {SeriesReview} from './market-series-review.tsx'
    import {BuyTerms, reviewHint} from './domain-view-buy.tsx'
    import {reviewOffers} from './domain-view-purchase.ts'

    const now = Date.now()
    const market = {market:'DE',language:'de',device:'desktop',engine:'google',location:null}
    const selection = {domain:'shop.example',kind:'domainSnapshot',market}
    const site = {organization:'Team',organizationId:'team',workspaceId:'shop'}
    const data = {identity:{session:'test'},directory:{organizations:[{...site,role:'owner'}]}}
    function Windows({source}) {
      const simulated = source === 'test'
      const payer = simulated ? undefined : source
      const linked = source !== 'connect'
      const t = translator('de',linked || 'cloud')
      const pricing = source === 'supplier'
        ? {baseUsd:'0.1',rowUsd:'0.001',externalUsd:'0.2',eurPerUsd:'1'} : undefined
      const quote = {...selection,payer,simulated,pricing,rows:100,maximumCents:20,
        host:'data.example',expiresAt:now+60000,availableCents:200,documentId:null,pending:false}
      const review = (kind,report) => reviewOffers([{
        request:{selection:{...selection,kind},report},
        quote:{...quote,kind,report}
      }])
      const domain = review('domainSnapshot')
      const links = review('marketLinks')
      const competitors = review('domainSnapshot',{type:'rivals'})
      const missing = review('domainSnapshot',{type:'gap',rival:'other.example'})
      const plan = {...quote,selection,state:'quoted',cadence:'weekly',maximumRuns:2,
        firstAt:now+30000,slots:[now+30000,now+604830000],totalCents:40,
        totalExternalUsd:pricing?'0.4':null,validUntil:now+700000000}
      const order = {...quote,id:'receipt',state:'queued',chargedCents:null,
        acceptedAt:now,externalUsd:pricing?.externalUsd}
      return <PageContext.Provider value={{t,locale:'de',site,data,linked,generation:1}}>
        <div id={source}>
          <section data-view="single">
            <MarketPurchase selection={selection} purchase={{direct:!!pricing}} retryQuote={quote}/>
          </section>
          <section data-view="series"><SeriesReview plan={plan}/></section>
          <section data-view="domain" title={reviewHint(t,domain)}><BuyTerms review={domain}/></section>
          <section data-view="backlinks" title={reviewHint(t,links)}><BuyTerms review={links}/></section>
          <section data-view="competitors"><BuyTerms review={competitors}/></section>
          <section data-view="missing" title={reviewHint(t,missing)}><BuyTerms review={missing}/></section>
          <section data-view="receipt"><OrderSummary order={order} exact/></section>
        </div>
      </PageContext.Provider>
    }
    createRoot(document.body).render(<QueryClientProvider client={new QueryClient()}>
      {['wallet','connect','supplier','test'].map(source=><Windows key={source} source={source}/>)}
    </QueryClientProvider>)`
  await withComponent(component, async (page, mount) => {
    await mount()
    const direct = /direkt in Rechnung|Guthaben bleibt unverändert|Anbieter kann|separat ab|in USD/i
    const wallet = /Guthaben deiner Organisation/
    const connect = /Guthaben bei Crawl Foundry/
    for (const source of ['wallet', 'connect', 'supplier', 'test']) {
      const sections = page.locator('#' + source + ' section[data-view]')
      await sections.last().waitFor()
      assert.equal(await sections.count(), 7)
      for (const section of await sections.all()) {
        const view = await section.getAttribute('data-view')
        const text = await section.evaluate((node: Element) => {
          const titles = Array.from(node.querySelectorAll('[title]'), (e) => e.getAttribute('title'))
          const tips = Array.from(node.querySelectorAll('[aria-description]'), (e) =>
            e.getAttribute('aria-description'),
          )
          return [node.textContent, node.getAttribute('title'), ...titles, ...tips].join(' ')
        })
        const clue = source + ' ' + view + ' ' + text
        if (source === 'test') assert.match(text, /Testabruf|Testguthaben|simuliert/, clue)
        if (source === 'supplier') {
          assert.match(text, /USD|Anbieterzugang/, clue)
          assert.doesNotMatch(text, /aus dem Guthaben|vom Guthaben/, clue)
        } else assert.doesNotMatch(text, direct, clue)
        if (source === 'wallet') assert.match(text, /Guthaben deiner Organisation, höchstens/, clue)
        else assert.doesNotMatch(text, wallet, clue)
        if (source === 'connect') assert.match(text, connect, clue)
        else assert.doesNotMatch(text, connect, clue)
      }
    }
  })
})
