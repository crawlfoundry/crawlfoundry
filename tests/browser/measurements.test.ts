import assert from 'node:assert/strict'
import { test } from 'node:test'
import { product } from './product.ts'

await test('unconnected reports match the labelled reference and never ingest visitor or Search Console files', async () => {
  await using p = await product()
  const { site, page, click, screens, visible } = p
  const saved: string[] = []
  page.on('request', (req) => {
    if (req.url().endsWith('/documents/save')) saved.push(req.url())
  })
  await page.goto(site.origin + '/#/uebersicht?tab=google&site=' + site.fixture.a)
  await visible('Beispieldaten · alpenrad.de')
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
  const download = page.waitForEvent('download')
  await click('Exportieren')
  assert.match((await download).suggestedFilename(), /^example-search-console.*\.csv$/)
  await click('Besucher')
  await visible('Beispieldaten · alpenrad.de')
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
  await visible('Zum Site Audit')
  await screens('website-overview')
  assert.equal(saved.length, 0)
  p.clean()
})
