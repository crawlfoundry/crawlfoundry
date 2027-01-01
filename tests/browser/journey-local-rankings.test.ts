import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { areaFixture } from '../area-fixture.ts'
import { localRecords } from '../local-fixture.ts'
import { watchJourney, windowFits } from './checks.ts'
import { product } from './product.ts'

await test('local rankings: correct the import, inspect the map and send only keywords missing everywhere', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { page, site, click, accept, dialog, visible } = p
  const clean = watchJourney(page.context())
  await using records = await localRecords(site)
  const measurement = areaFixture(Date.now() - 60000)
  const phrase = 'Winterblumen'
  await records.keep({
    ...measurement,
    phrase,
    points: measurement.points.map((point) => ({ ...point, urls: ['https://beet.example/'] })),
  })
  await page.goto(site.origin + '/#/gebiet?site=' + site.fixture.a)
  const keyword = (name: string) => page.getByRole('button', { name, exact: true })
  await keyword(phrase).waitFor()
  await click('Mehr')
  await page.getByRole('menuitem', { name: 'Messung importieren' }).click()
  const input = dialog.getByLabel('Daten einfügen oder Datei auswählen')
  await input.fill(JSON.stringify({ ...measurement, domain: 'fremd.example' }))
  await accept('Import prüfen')
  await dialog
    .getByRole('alert')
    .getByText(/Die Messung muss zu garten\.example gehören/)
    .waitFor()
  await windowFits(page, 'wrong website')
  await input.fill(JSON.stringify(measurement))
  await accept('Import prüfen')
  await dialog.getByText(/10 Punkte geplant/).waitFor()
  await windowFits(page, 'verified measurement')
  await accept('Messstand speichern')
  await dialog.waitFor({ state: 'hidden' })
  await keyword('Mitte: Platz 1').waitFor()
  await page.reload()
  await keyword('Mitte: Platz 1').click()
  await visible('shop.garten.example')
  await visible('/blumen/')
  await click('Alle Suchbegriffe')
  const included = keyword(phrase)
  const other = keyword(measurement.phrase)
  await included.waitFor()
  await other.waitFor()
  await page.getByRole('button', { name: /Nirgends dabei\s*1/ }).click()
  await other.waitFor({ state: 'hidden' })
  await included.waitFor()
  const file = page.waitForEvent('download')
  await click('Mehr')
  await page.getByRole('menuitem', { name: 'Als CSV herunterladen' }).click()
  const csv = await readFile(await (await file).path(), 'utf8')
  const lines = csv.trim().split(/\r?\n/).slice(1)
  assert.equal(lines.length, measurement.points.length)
  assert.ok(lines.every((line) => line.includes(phrase)))
  assert.ok(!csv.includes(measurement.phrase))
  clean()
  p.clean()
})
