import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import type { MapsMeasurement } from '@crawlfoundry/contracts/documents'
import { mapsFixture } from '../maps-fixture.ts'
import { storeMaps } from '../maps-store.ts'
import { product } from './product.ts'

await test('a finished Maps measurement shows its map, its table and every listing', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, dialog, click, accept, screens } = p
  const now = Date.now() - 60000
  const current = mapsFixture(now)
  // Three points improved or were lost since, the others stayed.
  const before: Record<number, MapsMeasurement['points'][number]['result']> = {
    0: { checked: 20, rank: 3, places: [1, 2, 0] },
    4: { checked: 20, rank: null, places: [1, 2] },
    7: { checked: 3, rank: 3, places: [1, 3, 0] },
  }
  const earlier = mapsFixture(now - 12 * 86400000)
  earlier.points = earlier.points.map((point, i) => ({ ...point, result: before[i] ?? point.result }))
  await storeMaps(site.urls, site.fixture.a, [earlier, current])

  await page.goto(site.origin + '/#/gebiet?arSurface=maps&site=' + site.fixture.a)
  const marker = (name: string) => page.locator('.ar-canvas').getByRole('button', { name })
  const markers = page.locator('.ar-marker')
  await markers.nth(8).waitFor()
  // The history loads on its own, and the changes on the map need the earlier date.
  await page.locator('.ar-history tbody tr').nth(1).waitFor()
  assert.equal(await markers.count(), 9)
  assert.equal(await page.locator('.ar-point-table tbody tr').count(), 9)
  assert.equal(await page.locator('.ar-history tbody tr').count(), 2)
  const values = () => page.locator('.ar-totals .feature-values strong').allTextContents()
  assert.deepEqual(await values(), ['8/9', '4/8', '4/8'])
  await page.locator('.ar-totals').getByText('4,2 gefunden an 5 von 8 Punkten').waitFor()

  // The change against the earlier date. A failed point is a gap and never a loss.
  assert.deepEqual(await markers.allTextContents(), [
    '+2',
    '0',
    '0',
    '0',
    'Neu',
    '>20',
    '>2',
    'Raus',
    'Lücke',
  ])
  const tools = page.locator('.ar-tools')
  await tools.getByRole('button', { name: 'Position', exact: true }).click()
  assert.deepEqual(await markers.allTextContents(), ['1', '2', '3', '3', '12', '>20', '>2', '>0', '–'])

  // Every kind of point explains itself, by mouse and by keyboard.
  await marker('Messpunkt 4 · Platz 3').click()
  const rows = dialog.locator('.ar-listings tbody tr')
  await rows.nth(2).waitFor()
  assert.equal(await rows.count(), 3)
  assert.equal(await dialog.locator('.ar-match').textContent(), 'Gärtnerei Beispiel')
  await dialog.getByText('Ohne Namen', { exact: true }).waitFor()
  await dialog.getByText('118 Rezensionen', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  for (const [point, text] of [
    ['Messpunkt 5 · Platz 12', '2 von 20 Einträgen gespeichert'],
    ['Messpunkt 6 · Nicht unter 20 Einträgen', '2 von 20 Einträgen gespeichert'],
    ['Messpunkt 8 · Keine Einträge an diesem Punkt', 'Google Maps zeigt hier keine Einträge.'],
    ['Messpunkt 9 · Messung fehlt', 'Für diesen Punkt kam kein Ergebnis.'],
  ] as const) {
    await marker(point).press('Enter')
    await dialog.getByText(text, { exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
  }

  // Another business is judged from the stored listings only.
  await click('Blumen Beet auf der Karte anzeigen')
  await marker('Messpunkt 1 · Platz 2').waitFor()
  assert.deepEqual(await values(), ['8/9', '4/5', '2/3'])
  // Its table says how many of the delivered listings are known.
  await page.locator('.ar-point-table').getByText('2 von 20', { exact: true }).first().waitFor()
  await click('Gärtnerei Beispiel auf der Karte anzeigen')
  await marker('Messpunkt 1 · Platz 1').waitFor()

  const download = page.waitForEvent('download')
  await click('CSV exportieren')
  const file = await download
  assert.match(file.suggestedFilename(), /^google-maps-mitte-gärtnerei-gärtnerei-beispiel/)
  const csv = await readFile(await file.path(), 'utf8')
  // 17 stored listings, one row each for the empty and the failed point, and the head.
  assert.equal(csv.trim().split(/\r?\n/).length, 20)

  await click('Ältere Messung')
  await marker('Messpunkt 1 · Platz 3').waitFor()
  await click('Neuere Messung')
  await marker('Messpunkt 1 · Platz 1').waitFor()
  await page.evaluate(() => window.scrollTo(0, 0))
  await screens('maps-measurements')
  await page.emulateMedia({ colorScheme: 'dark' })
  await screens('maps-measurements-dark')

  // The measured business is not saved here, as after its removal. The plan says so and
  // buys nothing. The name of the area follows the business that is chosen instead.
  await click('Für Zeitplan übernehmen')
  await dialog.getByText('„Gärtnerei Beispiel“ ist nicht mehr gespeichert.', { exact: false }).waitFor()
  const area = dialog.getByLabel('Standort')
  assert.equal(await area.inputValue(), 'Mitte')
  await accept('Preisvorschau prüfen')
  await dialog.getByText('Wähle zuerst dein Unternehmen.').waitFor()
  const choose = async (name: RegExp) => {
    await dialog.getByRole('radio', { name }).check()
    await accept('Übernehmen')
    await area.waitFor()
  }
  await accept('Unternehmen wählen')
  await choose(/^Gärtnerei Beispiel.*118/)
  assert.equal(await dialog.getByText('ist nicht mehr gespeichert').count(), 0)
  assert.equal(await area.inputValue(), 'Berlin')
  // A name typed by hand stays.
  await area.fill('Eigener Name')
  await accept('Ändern')
  await choose(/^Blumen Beet/)
  assert.equal(await area.inputValue(), 'Eigener Name')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })

  // Both kinds share the page. The address and the Back button keep the chosen one.
  await page.reload()
  await markers.nth(8).waitFor()
  await page.getByRole('navigation', { name: 'Lokale Rankings' }).getByText('Organisch').click()
  await page.getByText('Keine Messung im Zeitraum', { exact: true }).waitFor()
  await page.goBack()
  await markers.nth(8).waitFor()
  p.clean()
})
