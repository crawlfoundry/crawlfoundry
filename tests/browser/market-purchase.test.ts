import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MarketOffers, QuoteMarket } from '@crawlfoundry/contracts/market-library'
import { MarketOrder, MarketQuote } from '@crawlfoundry/contracts/market-orders'
import { OrderQuery } from '@crawlfoundry/contracts/orders'
import { product } from './product.ts'
import { switchLanguage } from './language.ts'

await test('review one market module, recover a dropped receipt and reuse the result before paying for a refresh', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, dialog, click, accept } = p
  const region =
    '?site=' +
    site.fixture.a +
    '&term=shop.example&kwMarket=AT&kwLanguage=de&kwDevice=mobile&kwLocation=Wien&zeit=60'
  const base = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/documents/'
  let mode: 'short' | 'expired' | 'lost' | 'normal' = 'short'
  let quote: MarketQuote | undefined
  const receipts: MarketOrder[] = []
  const submitted: string[] = []
  const checked: string[] = []
  const refreshes: boolean[] = []
  await page.route(base + 'quote-market', async (route) => {
    refreshes.push(QuoteMarket.parse(route.request().postDataJSON()).refresh)
    const response = await route.fetch({ maxRedirects: 0 })
    quote = MarketQuote.parse(await response.json())
    assert.equal(quote.simulated, true)
    if (mode === 'short') quote.availableCents = 1
    if (mode === 'expired') quote.expiresAt = Date.now() + 100
    if (mode === 'lost') quote.expiresAt = Date.now() + 2500
    await route.fulfill({ response, json: quote })
  })
  await page.route(base + 'buy-market', async (route) => {
    assert.ok(quote)
    const { id, priceVersion, maximumCents } = quote
    assert.deepEqual(route.request().postDataJSON(), { id, priceVersion, maximumCents, confirmed: true })
    submitted.push(id)
    if (mode === 'lost' || submitted.length === 2) return route.abort('connectionfailed')
    const response = await route.fetch({ maxRedirects: 0 })
    const order = MarketOrder.parse(await response.json())
    assert.equal(order.id, id)
    receipts.push(order)
    // Drop the reply only after the server has committed the first order.
    if (receipts.length === 1) return route.abort('connectionfailed')
    return route.fulfill({ response })
  })
  await page.route(site.origin + '/api/v1/dashboard/orders', async (route) => {
    const request = OrderQuery.parse(route.request().postDataJSON())
    if (request.receipt) {
      assert.equal(request.workspaceId, site.fixture.a)
      assert.ok(quote)
      assert.equal(request.kind, quote.kind)
      assert.equal(request.receipt, quote.id)
      checked.push(request.receipt)
    }
    return route.fallback()
  })

  await page.goto(site.origin + '/#/domains' + region)
  await click('Domain-Daten abrufen')
  const buy = dialog.getByRole('button', { name: /Testabruf für maximal 0,17\s*€ bestätigen/ })
  await accept('Preis prüfen')
  await dialog.getByText(/überschreitet das verfügbare Guthaben/).waitFor()
  assert.equal(await buy.count(), 0)
  mode = 'expired'
  await accept('Preis prüfen')
  await dialog.getByText(/Angebot ist abgelaufen/).waitFor()
  assert.equal(await buy.count(), 0)
  mode = 'lost'
  await accept('Preis prüfen')
  await buy.click()
  await dialog.getByText(/Für diese ID liegt noch keine Bestätigung vor/).waitFor()
  await accept('Zurück zur Auswahl')
  assert.deepEqual(submitted, [quote?.id])
  assert.ok(quote)
  assert.ok(checked.includes(quote.id))
  mode = 'normal'
  await accept('Preis prüfen')
  await buy.waitFor()
  await dialog.getByText('1 Modul · Domain-Daten').waitFor()
  await dialog.getByText(/10,00\s*€/).waitFor()
  await dialog.getByText(/Zeilen für shop\.example/).waitFor()
  await p.screens('market-purchase')
  assert.equal(receipts.length, 0)

  // Verify the exact missing ID before refreshing the dashboard.
  const resume = Promise.withResolvers<void>()
  const dashboard = site.origin + '/api/v1/dashboard'
  // The library may not show the original order as its latest entry.
  await page.route(base + 'market-offers', async (route) => {
    const response = await route.fetch({ maxRedirects: 0 })
    const offers = MarketOffers.parse(await response.json())
    delete offers.order
    await route.fulfill({ response, json: offers })
  })
  await page.route(dashboard, async (route) => {
    await resume.promise
    await route.fallback()
  })
  try {
    await buy.click()
    const replay = dialog.getByRole('button', { name: /Dieselbe Bestätigung erneut senden/ })
    await replay.waitFor()
    assert.ok(quote)
    assert.ok(checked.includes(quote.id))
    assert.equal(submitted.length, 2)
    resume.resolve()
    await replay.click()
    await dialog.getByText('Auftrags-ID').click()
    assert.ok(receipts[0])
    await dialog.getByText(receipts[0].id, { exact: true }).waitFor()
    assert.deepEqual(submitted.slice(1), [quote.id, quote.id])
    assert.equal(receipts[0].id, quote.id)
  } finally {
    resume.resolve()
    await page.unroute(dashboard)
    await page.unroute(base + 'market-offers')
  }
  // The accepted result remains accessible when the operator disables new purchases.
  await page.route(base + 'market-offers', async (route) => {
    const response = await route.fetch({ maxRedirects: 0 })
    const offers = MarketOffers.parse(await response.json())
    delete offers.purchase
    await route.fulfill({ response, json: offers })
  })
  await page.reload()
  await click('Domain-Daten abrufen')
  await dialog.getByRole('button', { name: 'Ergebnis öffnen' }).waitFor()
  assert.equal(await dialog.getByRole('button', { name: 'Preis prüfen' }).count(), 0)
  await page.unroute(base + 'market-offers')
  await accept('Ergebnis öffnen')
  await page.waitForURL(/marketDoc=/)
  await p.visible('Dieser Messstand wurde bereits bestellt. Das Öffnen kostet nichts.')
  assert.equal(
    await page
      .getByText(/Der Import ist kostenlos|ohne Zusatzkosten für diese Website gespeichert/)
      .count(),
    0,
  )
  await click('Domain-Daten abrufen')
  await accept('Preis prüfen')
  await dialog.getByText(/Das Öffnen kostet 0 €/).waitFor()
  assert.equal(await buy.count(), 0)
  // A refresh on the same day returns the copy bought today (ADR 0011).
  await accept('Preis für Aktualisierung prüfen')
  await dialog.getByText(/Das Öffnen kostet 0 €/).waitFor()
  assert.equal(await buy.count(), 0)
  assert.deepEqual(refreshes, [false, false, false, false, false, true])
  assert.equal(receipts.length, 1)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await switchLanguage(page, 'EN')
  await page.locator('html[lang=en]').waitFor()
  await page.goto(site.origin + '/#/backlinks' + region)
  await click('Get link data')
  await accept('Check price')
  await dialog.getByText('1 module · Link data').waitFor()
  await accept('Confirm test request for up to €0.09')
  await accept('Open result')
  // The saved analysis has its readable address (ADR 0010).
  await page.waitForURL(/\/backlinks\/analyses\/\d+/)
  await p.visible('This snapshot was already ordered. You can open it at no extra cost.')
  assert.deepEqual(
    receipts.map(({ kind }) => kind),
    ['domainSnapshot', 'marketLinks'],
  )
  p.clean()
})
