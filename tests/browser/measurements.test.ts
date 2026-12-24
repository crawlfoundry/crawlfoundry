import assert from 'node:assert/strict'
import { test } from 'node:test'
import { product } from './product.ts'
import { connectedSources } from './connected-source.ts'

await test('connected reports show the stored report and never ingest visitor or Search Console files', async () => {
  await using p = await product()
  const { site, page, click, screens, visible } = p
  const saved: string[] = []
  page.on('request', (req) => {
    if (req.url().endsWith('/documents/save')) saved.push(req.url())
  })
  await connectedSources(page, site.fixture.a, 'garten.example')
  await page.goto(site.origin + '/#/uebersicht?tab=google&site=' + site.fixture.a)
  await visible('14.920')
  await visible('412.300')
  await visible('e-bike kaufen')
  assert.equal(await page.getByText(/daten importieren/i).count(), 0)
  await screens('search-console')
  await click('Seiten')
  await visible('/e-bikes/')
  await click('/e-bikes/')
  await page.getByRole('dialog').getByText('2.480').waitFor()
  await page.keyboard.press('Escape')
  await click('Besucher')
  await visible('21.480')
  await visible('58.920')
  await visible('2:14')
  await page.getByRole('img', { name: 'Besucher je Tag' }).waitFor()
  assert.equal(await page.getByText(/daten importieren/i).count(), 0)
  await screens('monitoring')
  await page
    .locator('.measure-grid')
    .getByRole('button', { name: /Seitenaufrufe/ })
    .click()
  await page.getByRole('img', { name: 'Seitenaufrufe je Tag' }).waitFor()
  await click('Überblick')
  // The stored reports become cards. An audit was never run, so it is the first open step.
  const board = page.locator('.ov-board')
  const figure = (name: string) =>
    board.getByRole('region', { name, exact: true }).locator('.ov-stat strong')
  await figure('Besucher').getByText('21.480', { exact: true }).waitFor()
  await figure('Google-Suche').getByText('14.920', { exact: true }).waitFor()
  const step = board.locator('.ov-setup li').first()
  await step.getByText('Site Audit', { exact: true }).waitFor()
  await step.getByRole('button', { name: 'Beispiel prüfen', exact: true }).waitFor()
  await screens('website-overview')
  assert.equal(saved.length, 0)
  p.clean()
})
