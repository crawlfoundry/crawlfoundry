// The map of a business in Google Maps, from stored measurements only.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import type { MapsMeasurement } from '@crawlfoundry/contracts/documents'
import { localRecords } from '../local-fixture.ts'
import { mapsFixture, ownPlace } from '../maps-fixture.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'

await test('a finished Maps measurement shows its map, its points and every listing', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, dialog, click, accept, screens } = p
  await using records = await localRecords(site)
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
  await records.keepMaps([earlier, current])

  await page.goto(site.origin + '/#/gebiet?arSurface=maps&site=' + site.fixture.a)
  const row = page.locator('.lr-keywords tbody tr')
  await row.getByText('5/8').waitFor()
  await row.getByText('4,2').waitFor()
  await verifyLayout(page, 'maps list')
  await page.locator('.lr-keywords').getByRole('button', { name: 'Gärtnerei', exact: true }).click()
  const pins = page.locator('.lr-map .lr-pin')
  const pin = (name: RegExp) => page.locator('.lr-map').getByRole('button', { name })
  const side = page.locator('.lr-side')
  const figures = page.locator('.lr-kpis .lr-value > strong')
  await pins.nth(8).waitFor()
  assert.equal(await pins.count(), 9)
  assert.equal(await side.locator('tbody tr').count(), 9)
  // Average, found points, points in the first three. The failed point counts nowhere.
  assert.deepEqual(await figures.allTextContents(), ['4,2', '5', '4'])
  assert.equal(await page.locator('.lr-kpis em').getByText('von 8').count(), 2)
  await page.locator('.lr-kpis').getByText('1 Punkt ohne Ergebnis').waitFor()
  assert.deepEqual(await pins.allTextContents(), ['1', '2', '3', '3', '12', '', '', '', '–'])

  // The change against the earlier date. A failed point is a gap and never a loss.
  await click('Veränderung')
  await pin(/^Nordwest.*: Platz 1 · \+2 · am .+: Platz 3$/).waitFor()
  assert.deepEqual(await pins.allTextContents(), ['+2', '0', '0', '0', 'Neu', '', '', 'Raus', '–'])
  await click('Platz')

  // Every kind of point explains itself, by mouse and by keyboard.
  await pin(/^West.*: Platz 3$/).click()
  const hits = side.locator('.lr-hits li')
  await hits.nth(2).waitFor()
  assert.equal(await hits.count(), 3)
  const own = side.locator('.lr-hits li[data-own=true]')
  assert.match((await own.textContent()) ?? '', /^3Gärtnerei Beispiel4,7 ★ \(118\) · Gärtnerei/)
  await hits.getByText('Ohne Namen', { exact: true }).waitFor()
  await accessibility(page)
  await click('Alle Messpunkte')
  for (const [point, text] of [
    [/^Mitte: Platz 12$/, '2 von 20 Einträgen gespeichert'],
    [/^Ost.*: nicht dabei$/, '2 von 20 Einträgen gespeichert'],
    [/^Süd: nicht dabei$/, 'Google zeigt hier keine Einträge.'],
    [/^Südost.*: Hier kam kein/, 'Hier kam kein Ergebnis zurück. Der Punkt wurde nicht berechnet.'],
  ] as const) {
    await pin(point).press('Enter')
    await side.getByText(text, { exact: true }).waitFor()
    await click('Alle Messpunkte')
  }

  // Another business is judged from the stored listings only.
  await side.getByRole('button', { name: 'Wettbewerber' }).click()
  await side.getByRole('button', { name: 'Blumen Beet', exact: true }).click()
  await pin(/^Nordwest.*: 1:2 · garten\.example: Platz 1 · Blumen Beet: Platz 2$/).waitFor()
  await page.locator('.lr-map-top').getByRole('button', { name: 'Blumen Beet' }).click()
  assert.deepEqual(await pins.allTextContents(), ['2', '1', '1', '1', '1', '2', '2', '', '–'])
  await accessibility(page)
  await click('Vergleich beenden')
  await pin(/^Mitte: Platz 12$/).waitFor()

  const download = page.waitForEvent('download')
  await click('Mehr')
  await page.getByRole('menuitem', { name: 'Als CSV herunterladen' }).click()
  const file = await download
  assert.match(file.suggestedFilename(), /^google-maps-mitte-gärtnerei-gärtnerei-beispiel/)
  const csv = await readFile(await file.path(), 'utf8')
  // 17 stored listings, one row each for the empty and the failed point, and the head.
  assert.equal(csv.trim().split(/\r?\n/).length, 20)

  const dates = page.getByRole('group', { name: 'Messungen' }).getByRole('button')
  await dates.first().click()
  await pin(/^Nordwest.*: Platz 3$/).waitFor()
  await dates.nth(1).click()
  await pin(/^Nordwest.*: Platz 1$/).waitFor()
  await page.evaluate(() => scrollTo(0, 0))
  await screens('local-maps')
  await page.emulateMedia({ colorScheme: 'dark' })
  await screens('local-maps-dark')

  // The measured business is not saved here, as after its removal. The window says so and
  // buys nothing. A listing of this measurement takes its place for free.
  await click('Zeitplan anlegen')
  await dialog.getByText('„Gärtnerei Beispiel“ ist nicht mehr gespeichert.', { exact: false }).waitFor()
  const next = dialog.getByRole('button', { name: 'Weiter' })
  assert.ok(await next.isDisabled())
  await verifyLayout(page, 'missing business')
  await accessibility(page)
  await dialog.getByRole('radio', { name: /Gärtnerei Beispiel.*4,7/ }).click()
  await dialog.locator('.lr-chosen').getByText('Gärtnerei Beispiel').waitFor()
  assert.equal(await dialog.getByText('ist nicht mehr gespeichert').count(), 0)
  await next.click()
  await dialog.locator('bdi').getByText('Gärtnerei').waitFor()
  await next.click()
  const start = dialog.getByRole('region', { name: 'Starten' })
  await start.getByText('Musterstraße 1, 10115 Berlin').waitFor()
  await accept('Speichern')
  await dialog.waitFor({ state: 'hidden' })
  await page.locator('.lr-place').getByText('Noch nicht gestartet').waitFor()
  const { rows } = await records.admin.query<{ business: { cid: string }; location: string }>(
    `SELECT config->'business' AS business,config->>'location' AS location FROM jobs.area_schedule`,
  )
  assert.deepEqual([rows.length, rows[0]?.business.cid, rows[0]?.location], [1, ownPlace.cid, 'Berlin'])

  // Both kinds share the page. The address and the Back button keep the chosen one.
  await page.reload()
  await page.locator('.lr-place').first().waitFor()
  const tabs = page.getByRole('navigation', { name: 'Lokale Rankings' })
  const chosen = tabs.locator('[aria-current="page"]')
  await tabs.getByText('Organisch').click()
  await page.getByText('Wo findet man dich vor Ort?', { exact: true }).waitFor()
  await page.goBack()
  await chosen.getByText('Google Maps').waitFor()
  await page.locator('.lr-place').first().waitFor()
  assert.match(new URL(page.url()).pathname, /\/local\/maps/)
  p.clean()
})
