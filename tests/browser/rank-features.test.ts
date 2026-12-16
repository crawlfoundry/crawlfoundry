import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MutationResult } from '@crawlfoundry/contracts/keywords'
import { ok } from '../features.ts'
import { exampleRates, orderFixture } from '../keyword-orders.ts'
import { savedResults } from '../keyword-results.ts'
import { featureResults } from '../rank-features-supplier.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'

await test('manual features, ranking counts and exact historical evidence retain their sources and dates', async () => {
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
    if (request.method() === 'POST' && /\/keywords\/(quotes|orders)/.test(request.url()))
      paid.push(request.url())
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
    .getByText('Vorhanden, Zuordnung offen')
    .waitFor()
  // Wait for the new result, then check the receipt survived the revision refresh.
  const receipt = page.getByText('Messung gespeichert', { exact: true })
  await receipt.waitFor()
  await page.goto(site.origin + '/#/keyword' + base + '&term=' + second.id)
  await page.getByText('https://other.example/10', { exact: true }).waitFor()
  assert.equal(await receipt.count(), 0)
  await page.goBack()
  await page.getByText('https://other.example/', { exact: true }).waitFor()
  assert.equal(await receipt.count(), 0)
  await page.goto(site.origin + '/#/rankings' + base)
  const summary = page.locator('.rn-panel summary').filter({ hasText: 'SERP-Merkmale' })
  await summary.click()
  const ai = page.getByRole('group', { name: 'KI-Übersicht', exact: true })
  await ai.getByRole('button', { name: 'Unbekannt · 1' }).waitFor()
  await ai.getByRole('button', { name: 'Eigene Domain · 1' }).click()
  await verifyLayout(page, 'feature counts')
  await ai.getByRole('button', { name: /Suchergebnisse für Tulpen/ }).click()
  await dialog.getByText('Aktuelles Thema · Gartenpflege').waitFor()
  const stamp = new Intl.DateTimeFormat('de', { dateStyle: 'medium', timeStyle: 'short' }).format(
    metricsAt,
  )
  await dialog.getByText('Kennzahlen vom ' + stamp).waitFor()
  await dialog.getByText(/Suchvolumen · 850 · Kosten pro Klick · 1,25/).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('combobox', { name: 'Geprüfte Tiefe' }).selectOption('100')
  await summary.filter({ hasText: '1 von 2' }).waitFor()
  if (!(await ai.isVisible())) await summary.click()
  const other = page.getByRole('group', { name: 'Hervorgehobenes Snippet', exact: true })
  await other.getByRole('button', { name: 'Nur andere Domains · 1' }).click()
  await other.getByRole('button', { name: /Gespeicherte Suchergebnisse · Rosen/ }).click()
  const features = dialog.getByRole('group', labels)
  await features.getByText('Eigene Domain', { exact: true }).waitFor()
  await features.getByText('Nur andere Domains', { exact: true }).waitFor()
  await features.getByText('Vorhanden, Zuordnung offen').waitFor()
  await dialog.getByText('https://other.example/100', { exact: true }).waitFor()
  assert.doesNotMatch(await dialog.innerText(), /secret|private|raw-secret/)
  await verifyLayout(page, 'historical features')
  await accessibility(page)
  await page.keyboard.press('Escape')
  assert.deepEqual(paid, [])
  p.clean()
})
