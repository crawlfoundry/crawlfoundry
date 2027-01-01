import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  MarketSeries,
  MarketSeriesCommand,
  QuoteMarketSeries,
} from '@crawlfoundry/contracts/market-series'
import { product } from './product.ts'

await test('domain schedules require separate consent, retain the cap and recover a lost change without replay', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, click, accept, dialog } = p
  const base = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/documents/'
  const changes: MarketSeriesCommand[] = []
  const previews: MarketSeries[] = []
  const purchases: string[] = []
  page.on('request', (request) => {
    if (request.url() === base + 'buy-market' || request.url().endsWith('/keywords/campaigns'))
      purchases.push(request.url())
  })
  await page.route(base + 'preview-market-series', async (route) => {
    const input = QuoteMarketSeries.parse(route.request().postDataJSON())
    assert.equal(input.selection.domain, 'shop.example')
    assert.equal(input.selection.market.market, 'AT')
    assert.equal(input.selection.kind, 'domainSnapshot')
    const response = await route.fetch({ maxRedirects: 0 })
    const quote = MarketSeries.parse(await response.json())
    assert.equal(quote.state, 'quoted')
    assert.equal(quote.simulated, true)
    previews.push(quote)
    if (previews.length === 1) quote.availableCents = 0
    await route.fulfill({ response, json: quote })
  })
  await page.route(base + 'change-market-series', async (route) => {
    const input = MarketSeriesCommand.parse(route.request().postDataJSON())
    changes.push(input)
    const response = await route.fetch({ maxRedirects: 0 })
    const result = MarketSeries.parse(await response.json())
    assert.equal(result.id, input.id)
    if (input.action === 'pause') return route.abort('connectionfailed')
    await route.fulfill({ response })
  })
  await page.goto(
    site.origin + '/#/domain?site=' + site.fixture.a + '&term=shop.example&kwMarket=AT&kwLanguage=de',
  )
  await click('Domain-Zeitpläne')
  await accept('Regelmäßige Domainanalyse planen')
  const rows = dialog.getByLabel('Max. Zeilen pro Abruf')
  await rows.fill('2001')
  assert.ok(await dialog.getByRole('button', { name: 'Termine und Preis prüfen' }).isDisabled())
  await rows.fill('40')
  await dialog.getByRole('combobox', { name: 'Max. Termine' }).selectOption('2')
  await dialog.getByLabel('Später starten').check()
  const day = 86400000
  const firstAt = Math.floor((Date.now() + day) / 60000) * 60000
  await dialog.getByLabel('Erster Termin (UTC)').fill(new Date(firstAt).toISOString().slice(0, 16))
  await accept('Termine und Preis prüfen')
  await dialog.getByText(/übersteigt das verbleibende Tages- oder Monatsbudget/).waitFor()
  const activate = dialog.getByRole('button', { name: 'Testzeitplan aktivieren' })
  assert.equal(await activate.count(), 0)
  await accept('Zurück')
  await accept('Termine und Preis prüfen')
  await dialog.getByText('Gesamtlimit für alle Termine', { exact: true }).waitFor()
  const quote = previews[1]
  assert.ok(quote)
  assert.deepEqual(quote.slots, [firstAt, firstAt + 7 * day])
  assert.equal(quote.rows, 40)
  assert.equal(quote.totalCents, 2 * quote.maximumCents)
  await p.screens('domain-schedule')
  await accept('Weiter')
  // A purchase opens half a second after its preview is visible.
  await dialog.getByRole('button', { name: 'Testzeitplan aktivieren', disabled: false }).waitFor()
  assert.equal(changes.length, 0)
  await activate.evaluate((button) => {
    if (button instanceof HTMLButtonElement) {
      button.click()
      button.click()
    }
  })
  await dialog.getByText('Aktiv', { exact: true }).waitFor()
  const consent = { id: quote.id, confirmed: true, totalCents: quote.totalCents, totalExternalUsd: null }
  assert.deepEqual(changes.slice(), [{ ...consent, action: 'start', version: quote.version }])
  await accept('Pausieren')
  await dialog.getByText(/Der Status ist unklar/).waitFor()
  await dialog.getByText('Pausiert', { exact: true }).waitFor()
  await page.reload()
  await click('Domain-Zeitpläne')
  await accept('Fortsetzen')
  await dialog.getByText('Gesamtlimit für alle Termine', { exact: true }).waitFor()
  assert.equal(changes.length, 2)
  await accept('Weiter')
  await accept('Fortsetzung bestätigen')
  await dialog.getByText('Aktiv', { exact: true }).waitFor()
  assert.deepEqual(changes[2], { ...consent, action: 'resume', version: changes[2]?.version })
  await accept('Zeitplan ändern')
  await dialog.getByRole('combobox', { name: 'Intervall' }).selectOption('monthly')
  await accept('Termine und Preis prüfen')
  await dialog.getByText('Gesamtlimit für alle Termine', { exact: true }).waitFor()
  assert.equal(previews[2]?.replace?.id, quote.id)
  assert.equal(previews[2]?.cadence, 'monthly')
  await accept('Zurück')
  await accept('Abbrechen')
  await accept('Beenden')
  await accept('Zeitplan endgültig beenden')
  await dialog.getByText('Beendet', { exact: true }).waitFor()
  assert.deepEqual(
    changes.map((c) => c.action),
    ['start', 'pause', 'resume', 'end'],
  )
  assert.deepEqual(purchases, [])
  p.clean()
})
