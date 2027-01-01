import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { MarketOffers } from '@crawlfoundry/contracts/market-library'
import { MarketOrder, MarketQuote } from '@crawlfoundry/contracts/market-orders'
import { product } from './product.ts'

await test('direct market prices show whole cents, exact unit prices, reserve a separate EUR budget and show billed failures', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, click, accept, dialog } = p
  const base = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/documents/'
  const host = 'private.example'
  const pricing = { baseUsd: '0.01', rowUsd: '0.000005', externalUsd: '0.0105', eurPerUsd: '0.9' }
  const quote = MarketQuote.parse({
    kind: 'domainSnapshot',
    domain: 'shop.example',
    simulated: false,
    host,
    pricing,
    id: randomUUID(),
    priceVersion: 1,
    rows: 100,
    expiresAt: Date.now() + 120000,
    documentId: null,
    pending: false,
    maximumCents: 1,
    availableCents: 200,
  })
  let unavailable = true
  let headers: Record<string, string> = {}
  let order: MarketOrder | undefined
  let purchases = 0
  await page.route(base + 'market-offers', async (route) => {
    const response = await route.fetch({ maxRedirects: 0 })
    const offers = MarketOffers.parse(await response.json())
    if (!offers.purchase) return route.fulfill({ response })
    headers = { 'X-Crawl-Release': response.headers()['x-crawl-release'] ?? '' }
    offers.purchase = {
      host,
      direct: true,
      simulated: false,
      ...(unavailable && { unavailable: 'device' as const }),
    }
    if (order) offers.order = order
    await route.fulfill({ response, json: offers })
  })
  await page.route(base + 'quote-market', (route) => route.fulfill({ headers, json: quote }))
  await page.route(base + 'buy-market', async (route) => {
    purchases++
    assert.deepEqual(route.request().postDataJSON(), {
      id: quote.id,
      priceVersion: 1,
      maximumCents: 1,
      externalUsd: pricing.externalUsd,
      confirmed: true,
    })
    order = MarketOrder.parse({
      id: quote.id,
      kind: quote.kind,
      domain: quote.domain,
      simulated: false,
      state: 'failed',
      maximumCents: 1,
      chargedCents: 1,
      externalUsd: pricing.externalUsd,
      actualUsd: '0.0101',
      budget: { maximumCents: 1, usedCents: 1, eurPerUsd: '0.9' },
      documentId: null,
      acceptedAt: Date.now(),
    })
    await route.fulfill({ headers, json: order })
  })
  const url =
    site.origin + '/#/domains?site=' + site.fixture.a + '&term=shop.example&kwMarket=DE&kwLanguage=de'
  await page.goto(url + '&kwDevice=mobile')
  await click('Domain-Daten abrufen')
  await dialog.getByText('Wähle Desktop als Gerät.').waitFor()
  assert.equal(await dialog.getByRole('button', { name: 'Preis prüfen' }).count(), 0)
  await page.keyboard.press('Escape')
  unavailable = false
  await page.goto(url + '&kwDevice=desktop')
  await click('Domain-Daten abrufen')
  await accept('Preis prüfen')
  // Euros only. The invoice in dollars with its rate stands in the tip of the price.
  const tip = dialog.locator('[aria-description*="1 USD = 0,9 EUR"]').first()
  assert.match((await tip.getAttribute('aria-description')) ?? '', /100\s×\s0,000005 USD/)
  assert.doesNotMatch(await dialog.innerText(), /\d\s?USD/)
  assert.doesNotMatch(await dialog.innerText(), /private\.example/)
  assert.equal(await tip.getAttribute('tabindex'), '0')
  await page.keyboard.press('Tab')
  await tip.focus()
  const original = dialog.getByRole('tooltip').filter({ hasText: '0,000005 USD' })
  await original.waitFor()
  await page.keyboard.press('Tab')
  await original.waitFor({ state: 'hidden' })
  assert.equal(purchases, 0)
  await dialog.getByRole('button', { name: /^Für maximal 0,01\s€ bestellen$/ }).click()
  await dialog.getByText(/Der Anbieter hat den Abruf berechnet/).waitFor()
  await tip.waitFor()
  await dialog.getByText('Für den Auftrag reserviert', { exact: true }).waitFor()
  await dialog.getByText('Budgetverbrauch', { exact: true }).waitFor()
  assert.equal(purchases, 1)
  p.clean()
})
