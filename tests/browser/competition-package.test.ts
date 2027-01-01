import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DomainSnapshot } from '@crawlfoundry/contracts/documents'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'
import { switchLanguage } from './language.ts'

await test('discover confirmed gaps, filter by intent and inspect the pages against a different reference', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, dialog, visible } = p
  const owner = await featureClient(site, 'owner')
  const id = crypto.randomUUID()
  const shop = { position: 1, url: 'https://shop.example/rosen' }
  const guide = { position: 2, url: 'https://guide.example/rat' }
  const body = DomainSnapshot.parse({
    kind: 'domainSnapshot',
    domain: 'garten.example',
    market: { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null },
    source: 'Testindex',
    origin: 'snapshot',
    date: new Date().toISOString().slice(0, 10),
    depth: 2,
    partial: true,
    total: 200,
    rows: [
      {
        phrase: 'Rosen pflegen',
        organic: [shop, guide],
        stats: {
          intent: 'informational',
          volume: 5,
          cpc: null,
          difficulty: null,
          competition: null,
          trend: [],
        },
      },
      {
        phrase: 'Rosen kaufen',
        organic: [
          { ...shop, url: 'https://shop.example/kauf' },
          { position: 2, url: 'https://other.example/kauf' },
        ],
      },
      { phrase: 'Offene Messung', organic: [shop] },
      {
        phrase: 'Rosen schneiden',
        organic: [shop, { position: 2, url: 'https://garten.example/schnitt' }],
      },
    ],
  })
  await ok(
    await owner.call('documents/save', { id, version: null, title: 'Testindex', body, maximumCents: 0 }),
  )
  const requests: string[] = []
  page.on('request', (req) => {
    if (/\/keywords\/|\/documents\/save/.test(req.url())) requests.push(req.url())
  })
  await page.goto(
    site.origin +
      '/#/domains?site=' +
      site.fixture.a +
      '&kwMarket=DE&kwLanguage=de&kwDevice=desktop&marketDoc=' +
      id,
  )
  await visible('Teilstichprobe')
  await page.getByRole('button', { name: /^shop\.example .*2 belegte Lücken/ }).click()
  await page.getByRole('button', { name: /^guide\.example Bei einem Keyword/ }).click()
  await click('Lücken · shop.example · 2')
  await dialog.getByText('Rosen kaufen', { exact: true }).waitFor()
  assert.equal(await dialog.getByText('Offene Messung').count(), 0)
  await dialog.getByRole('combobox', { name: 'Suchabsicht' }).selectOption('informational')
  assert.equal(await dialog.getByText('Rosen kaufen').count(), 0)
  for (const { url } of [shop, guide]) {
    const link = dialog.getByRole('link', { name: url, exact: true })
    assert.equal(await link.getAttribute('href'), url)
    assert.equal(await link.getAttribute('rel'), 'noopener noreferrer')
  }
  await page.keyboard.press('Escape')
  await page.getByRole('combobox', { name: 'Vergleichen mit' }).selectOption('2')
  await click('Lücken · shop.example · 2')
  await dialog.getByText('Rosen schneiden', { exact: true }).waitFor()
  assert.equal(await dialog.getByText('Rosen pflegen').count(), 0)
  await dialog.getByRole('combobox', { name: 'Treffer auswählen' }).selectOption('dmExclusive')
  await dialog.getByRole('link', { name: 'https://shop.example/kauf' }).waitFor()
  assert.equal(await dialog.getByText('Rosen schneiden').count(), 0)
  await page.keyboard.press('Escape')
  await click('Gemeinsame Keywords · shop.example · 1')
  await dialog.getByText('Rosen pflegen', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await switchLanguage(page, 'EN')
  await click('66.7% · Keywords with matches · shop.example · 4')
  await dialog.getByRole('combobox', { name: 'Select matches' }).selectOption('dmFound')
  await dialog.getByText('Offene Messung', { exact: true }).waitFor()
  await dialog
    .locator('.dm-market-hit')
    .filter({ hasText: /garten\.example · Unknown result/ })
    .waitFor()
  assert.deepEqual(requests, [])
  p.clean()
})
