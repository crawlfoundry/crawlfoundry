import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Stored } from '@crawlfoundry/contracts/documents'
import { areaFixture } from '../area-fixture.ts'
import { featureClient, ok } from '../features.ts'
import { daySteps, periodPicker } from './period.ts'
import { product } from './product.ts'

await test('local tracking imports evidence, shows every point and compares only matching dated locations', async () => {
  await using p = await product()
  const { site, page, visible, dialog, click, accept, screens } = p
  const owner = await featureClient(site, 'owner')
  const now = Date.now() - 60000
  const requests: string[] = []
  page.on('request', (r) => {
    if (/\/keywords\//.test(r.url())) requests.push(r.url())
  })
  const url = site.origin + '/#/gebiet?site=' + site.fixture.a
  await page.goto(url)
  await visible('Keine Gebietsmessung in diesem Zeitraum')
  const earlier = areaFixture(now - 12 * 86400000)
  earlier.points.reverse()
  const differentDevice = areaFixture(now - 3 * 86400000)
  differentDevice.market.device = 'desktop'
  differentDevice.points = differentDevice.points.slice(0, 3)
  const keyword = areaFixture(now - 2 * 86400000)
  keyword.phrase = 'Stauden'
  keyword.points = keyword.points.slice(0, 1)
  for (const body of [earlier, differentDevice, keyword]) {
    await ok(
      await owner.call('documents/save', {
        id: randomUUID(),
        version: null,
        maximumCents: 0,
        title: 'Mitte',
        body,
      }),
    )
  }
  await page.reload()
  await visible('1/1')
  await click('Gebietsmessung importieren')
  const input = dialog.getByLabel('Daten einfügen oder Datei auswählen')
  await input.fill('{"kind":"localPack"}')
  await accept('Import prüfen')
  await dialog.getByRole('alert').waitFor()
  const measurement = areaFixture(now)
  await dialog.getByLabel('JSON-Datei').setInputFiles({
    name: 'area.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(measurement)),
  })
  await accept('Import prüfen')
  await dialog.getByText('Dieser Stand wird bei garten.example gespeichert.', { exact: false }).waitFor()
  await accept('Messstand speichern')
  await dialog.waitFor({ state: 'hidden' })
  const values = () => page.locator('.ar-tracking .feature-values strong').allTextContents()
  const markers = page.locator('.ar-marker')
  await visible('8/10')
  assert.deepEqual(await values(), ['8/10', '3/8', '6/8'])
  assert.equal(await markers.count(), 10)
  assert.equal(await page.locator('.ar-marker.ar-missing').count(), 2)
  assert.equal(await page.locator('.ar-history tbody tr').count(), 2)
  await visible('Nur an beiden Terminen ausreichend geprüfte Standorte')
  await page.getByRole('button', { name: 'Messpunkt 9 · Messung fehlt' }).press('Enter')
  await page.locator('.ar-info strong').filter({ hasText: 'Messung fehlt' }).waitFor()
  await page.getByRole('button', { name: 'Messpunkt 3 · Platz 3' }).click()
  await page.locator('.ar-info summary').click()
  await page.locator('.ar-info .ar-hit').getByText('https://shop.garten.example/blumen/').waitFor()
  await page.locator('.ar-info summary').click()
  await page.setViewportSize({ width: 375, height: 900 })
  const grid = await page
    .locator('.ar-tracking .feature-values > div')
    .evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().top))
  assert.equal(new Set(grid).size, 1)
  const widths = await page
    .locator('.ar-domains th')
    .evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().width))
  assert.ok(widths.length === 4 && widths.every((n) => n > 45))
  await page.evaluate(() => window.scrollTo(0, 0))
  await screens('area-measurements')
  const control = (name: string) => page.getByRole('combobox', { name, exact: true })
  // The period sits in the page head with the six steps of every page.
  assert.deepEqual(await periodPicker(page).options(), daySteps)
  await control('Entfernung vom Mittelpunkt').selectOption('inner')
  assert.deepEqual(await values(), ['5/5', '3/5', '5/5'])
  assert.equal(await markers.count(), 5)
  const otherDate = page.locator('.ar-history tbody button')
  await otherDate.click()
  await page.getByRole('button', { name: 'Messpunkt 8 · Platz 3', pressed: true }).waitFor()
  assert.equal(await markers.count(), 5)
  await otherDate.click()
  await page.getByRole('button', { name: 'Messpunkt 3 · Platz 3', pressed: true }).waitFor()
  await control('Entfernung vom Mittelpunkt').selectOption('all')
  await click('beet.example auf der Karte anzeigen')
  assert.deepEqual(await values(), ['8/10', '7/8', '7/8'])
  await control('Gerät').selectOption('desktop')
  await visible('3/3')
  assert.equal(await markers.count(), 3)
  await control('Keyword').selectOption('Stauden')
  await visible('1/1')
  assert.equal(await markers.count(), 1)
  await control('Keyword').selectOption('Gärtnerei')
  await visible('8/10')
  await periodPicker(page).choose(7)
  await visible('Für einen Vergleich fehlt eine zweite passende Messung.')
  assert.equal(await page.locator('.ar-history tbody tr').count(), 1)
  await page.reload()
  await visible('8/10')
  assert.deepEqual(await values(), ['8/10', '3/8', '6/8'])
  await click('Dunkle Darstellung')
  await click('Sprache wechseln · EN')
  await visible('Domain comparison')
  await screens('area-measurements-dark')
  await page.route(
    '**/documents/areaMeasurement/*',
    async (route) => {
      const response = await route.fetch()
      const doc = Stored.parse(await response.json())
      await route.fulfill({ response, json: { ...doc, workspaceId: site.fixture.b } })
    },
    { times: 1 },
  )
  await page.reload()
  await page.locator('.ar-tracking [role="alert"]').waitFor()
  assert.equal(await markers.count(), 0)
  assert.deepEqual(requests, [])
  p.clean()
})
