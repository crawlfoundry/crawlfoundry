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
      for (const { detail } of rows) if (detail.channel === 'market') detail.simulated = false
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
