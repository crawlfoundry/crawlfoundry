import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MutationResult } from '@crawlfoundry/contracts/keywords'
import { ok } from '../features.ts'
import { exampleRates, orderFixture } from '../keyword-orders.ts'
import { savedResults } from '../keyword-results.ts'
import { featureResults } from '../rank-features-supplier.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'

await test('manual features and exact historical evidence retain their sources and dates', async () => {
  const rates = exampleRates()
  await using p = await product({ keywordRates: rates })
  const { page, site, click, accept, dialog } = p
  await using t = await orderFixture(rates, site)
  const second = await savedResults(t, featureResults)
  const metricsAt = Date.now() - 86400000 * 2
  const [id] = MutationResult.parse(
    await ok(
      await t.user.call('keywords/import', {
        market: 'DE',
        language: 'de',
        device: 'mobile',
        engine: 'google',
        location: null,
        source: 'manual',
        list: null,
        tracked: true,
        maximumCents: 0,
        entries: [
          {
            phrase: 'Tulpen',
            topic: 'Gartenpflege',
            metrics: {
              kind: 'metrics',
              source: 'manual',
              observedAt: metricsAt,
              costCents: 0,
              value: {
                volume: 850,
                trend: [],
                difficulty: null,
                cpc: { currency: 'EUR', minor: 125 },
                intent: null,
                competition: null,
              },
            },
          },
        ],
      }),
    ),
  ).ids
  assert.ok(id)
  const paid: string[] = []
  page.on('request', (request) => {
    // A price shown before the click asks for a quote, never for an order.
    if (request.method() === 'POST' && /\/keywords\/orders/.test(request.url())) paid.push(request.url())
  })
  const base = '?site=' + site.fixture.a
  await page.goto(site.origin + '/#/keyword' + base + '&term=' + id)
  await click('Eigene Messung eintragen')
  await accept('Suchergebnisse eintragen')
  await dialog.getByRole('textbox', { name: /Eine URL je Zeile/ }).fill('https://other.example/')
  await dialog.getByText('SERP-Merkmale', { exact: true }).click()
  await dialog.getByRole('combobox', { name: 'KI-Übersicht' }).selectOption('own')
  await dialog.getByRole('combobox', { name: 'Hervorgehobenes Snippet' }).selectOption('present')
  await page.setViewportSize({ width: 375, height: 900 })
  await verifyLayout(page, 'manual feature choices')
  await accept('Vorschau')
  const labels = { name: 'SERP-Merkmale', exact: true }
  await dialog.getByRole('group', labels).getByText('Eigene Domain', { exact: true }).waitFor()
  const saving = page.waitForResponse('**/keywords/readings')
  await accept('Speichern')
  const response = await saving
  assert.ok(response.ok(), await response.text())
  await dialog.waitFor({ state: 'hidden' })
  await page
    .locator('.kl-results')
    .getByRole('group', labels)
    .getByTitle('Hervorgehobenes Snippet: Vorhanden, Zuordnung offen')
    .waitFor()
  // Wait for the new result, then check the receipt survived the revision refresh.
  const receipt = page.getByText('Messung gespeichert', { exact: true })
  await receipt.waitFor()
  await page.goto(site.origin + '/#/keyword' + base + '&term=' + second.id)
  await page.getByText('other.example/10', { exact: true }).waitFor()
  assert.equal(await receipt.count(), 0)
  await page.goBack()
  await page.getByText('other.example', { exact: true }).first().waitFor()
  assert.equal(await receipt.count(), 0)
  await accessibility(page)
  assert.deepEqual(paid, [])
  p.clean()
})
