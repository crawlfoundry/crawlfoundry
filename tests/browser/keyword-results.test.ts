import assert from 'node:assert/strict'
import { test } from 'node:test'
import { KeywordResultsQuery } from '@crawlfoundry/contracts/keywords'
import { KeywordQuote, QuoteRequest } from '@crawlfoundry/contracts/keyword-orders'
import { keyword, keywordOrderService } from '@crawlfoundry/core'
import { processKeywordOrder } from '@crawlfoundry/core/worker'
import { ok } from '../features.ts'
import { exampleRates, orderFixture } from '../keyword-orders.ts'
import { savedResults } from '../keyword-results.ts'
import { clock, metrics } from '../keyword-supplier.ts'
import { product } from './product.ts'
import { accessibility, verifyLayout } from './checks.ts'

await test('saved quote and history open the same older results and Escape returns to the reviewed offer', async () => {
  const rates = exampleRates()
  await using p = await product({ keywordRates: rates })
  const { site, page, click, accept, dialog } = p
  await using t = await orderFixture(rates, site)
  const term = await savedResults(t)
  const base = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/keywords/'
  const reads: KeywordResultsQuery[] = []
  const orders: string[] = []
  page.on('request', (request) => {
    if (request.method() !== 'POST') return
    if (request.url() === base + 'results') reads.push(KeywordResultsQuery.parse(request.postDataJSON()))
    if (request.url() === base + 'orders') orders.push(request.url())
  })
  await page.goto(site.origin + '/#/keyword?site=' + site.fixture.a + '&term=' + term.id)
  await page.getByText('other.example/10', { exact: true }).waitFor()
  assert.equal(await page.locator('.kl-results tbody tr').count(), 10)
  await click('Daten abrufen')
  const kind = dialog.getByRole('combobox', { name: 'Daten abrufen' })
  await kind.selectOption('serp')
  await dialog.getByRole('combobox', { name: 'Geprüfte Tiefe' }).selectOption('100')
  const response = page.waitForResponse(
    (r) => r.url() === base + 'quotes' && QuoteRequest.parse(r.request().postDataJSON()).kind === 'serp',
  )
  await accept('Preis prüfen')
  const quote = KeywordQuote.parse(await (await response).json())
  assert.equal(quote.depth, 100)
  assert.equal(quote.maximumCents, 0)
  const link = dialog.getByRole('button', { name: /Gespeicherte Suchergebnisse · Rosen/ })
  await link.waitFor()
  assert.deepEqual(reads, [])
  await link.press('Enter')
  const results = page.getByRole('dialog', { name: 'Gespeicherte Suchergebnisse', exact: true })
  const last = results.getByText('other.example/100', { exact: true })
  // The window never scrolls: it shows the 100 results in pages.
  await results.getByText(/^1 bis \d+ von 100$/).waitFor()
  const toLast = async () => {
    const next = results.getByRole('button', { name: 'Nächste Seite' })
    while (await next.isEnabled()) await next.click()
    await last.waitFor()
  }
  await toLast()
  assert.deepEqual(reads, [
    { ...term, observedAt: quote.items[0]?.measuredAt, source: 'provider', minimumDepth: 100 },
  ])
  await page.setViewportSize({ width: 375, height: 900 })
  await verifyLayout(page, 'saved quote')
  await accessibility(page)
  await page.keyboard.press('Escape')
  await results.waitFor({ state: 'hidden' })
  await link.waitFor()
  assert.ok(
    await link.evaluate((button) => button === document.activeElement),
    'focused instead: ' + (await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 200))),
  )
  await accept('Zurück')
  await kind.selectOption('tracking')
  await accept('Preis prüfen')
  await dialog.getByRole('button', { name: 'Testabruf bestätigen' }).waitFor()
  assert.equal(await link.count(), 0)
  await page.keyboard.press('Escape')
  await click('Verwerfen')
  await dialog.waitFor({ state: 'hidden' })
  await page
    .getByRole('table', { name: 'Positionsverlauf' })
    .getByRole('button', { name: /Gespeicherte Suchergebnisse/ })
    .last()
    .click()
  await results.getByText(/^1 bis \d+ von 100$/).waitFor()
  await toLast()
  await page.keyboard.press('Escape')
  assert.deepEqual(reads, [reads[0], reads[0]])
  assert.deepEqual(orders, [])
  p.clean()
})

await test('the complete quoted metrics can be expanded after a more recent manual reading', async () => {
  const rates = exampleRates()
  await using p = await product({ keywordRates: rates })
  const { site, page } = p
  await using t = await orderFixture(rates, site)
  const [term] = await t.add(['Tulpen'])
  assert.ok(term)
  const quote = await t.offer([term])
  const { id, workspaceId, organizationId } = quote
  assert.equal((await t.order(quote)).status, 202)
  const worker = await t.worker()
  const at = clock(-86400000)
  assert.equal(
    await processKeywordOrder(
      worker,
      { v: 1, id, workspaceId, organizationId },
      {
        rates,
        simulate: (request) => Promise.resolve(metrics(request, { at })),
      },
    ),
    'completed',
  )
  await ok(
    await t.user.call('keywords/readings', {
      id: term.id,
      reading: {
        kind: 'metrics',
        source: 'manual',
        costCents: 0,
        observedAt: Date.now() - 1000,
        value: { volume: 7, trend: [], difficulty: null, cpc: null, intent: null, competition: null },
      },
    }),
  )
  const cached = await t.offer([{ ...term, version: 2 }])
  assert.equal(cached.maximumCents, 0)
  const detail = await keyword(
    keywordOrderService(site.db, rates).db,
    site.fixture.owner,
    workspaceId,
    term.id,
  )
  assert.equal(detail.entry.metrics?.source, 'manual')
  assert.equal(detail.metricsHistory[1]?.observedAt, cached.items[0]?.measuredAt)
  const hidden = keywordOrderService(site.db, { ...rates, channel: 'connect' })
  assert.deepEqual((await keyword(hidden.db, site.fixture.owner, workspaceId, term.id)).metricsHistory, [
    detail.entry.metrics,
  ])
  await page.goto(site.origin + '/#/keyword?site=' + workspaceId + '&term=' + term.id)
  // Every stored measurement opens as a dialog with all its values.
  const history = page.getByRole('table', { name: 'Archivierte Messungen' })
  const older = history.locator('button[aria-haspopup="dialog"]').last()
  await older.click()
  const saved = page.getByRole('dialog')
  for (const text of ['Datenabruf', '22', '40', 'Wissen', '73 / 100'])
    await saved.getByText(text, { exact: true }).first().waitFor()
  await saved.getByText(/1,75\sUSD/).waitFor()
  await saved.getByRole('table', { name: 'Monatswerte' }).getByText('2025-07', { exact: true }).waitFor()
  await saved.getByText('20', { exact: true }).first().waitFor()
  await page.setViewportSize({ width: 375, height: 900 })
  await accessibility(page)
  await page.keyboard.press('Escape')
  await saved.waitFor({ state: 'hidden' })
  await verifyLayout(page, 'saved metrics')
  p.clean()
})
