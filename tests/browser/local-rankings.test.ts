// The list of keywords and the map of one of them, from stored measurements only.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import type { Locator, Page } from 'playwright'
import { Stored, type AreaMeasurement } from '@crawlfoundry/contracts/documents'
import { areaFixture } from '../area-fixture.ts'
import { day, localRecords } from '../local-fixture.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { daySteps, periodPicker } from './period.ts'
import { product } from './product.ts'
import { switchLanguage, switchTheme } from './language.ts'

const keyword = (page: Page, phrase: string) =>
  page.locator('.lr-keywords').getByRole('button', { name: phrase, exact: true })

const parts = (page: Page) => ({
  rows: page.locator('.lr-keywords tbody tr'),
  row: (phrase: string) => page.locator('.lr-keywords tbody tr').filter({ hasText: phrase }),
  // Average, points on page one, points in the first three.
  figures: page.locator('.lr-kpis .lr-value > strong'),
  pins: page.locator('.lr-map .lr-pin'),
  pin: (name: RegExp | string) =>
    page.locator('.lr-map').getByRole('button', { name, exact: typeof name === 'string' }),
  side: page.locator('.lr-side'),
  strip: page.getByRole('group', { name: 'Messungen' }).getByRole('button'),
  // The planned one has no figure yet.
  dates: page.locator('.lr-strip small').filter({ hasText: /\d/ }),
  open: async (phrase: string) => {
    await keyword(page, phrase).click()
    await page.locator('.lr-detail').waitFor()
  },
})
// Waits until exactly this many are there.
async function exactly(items: Locator, count: number) {
  await items.nth(count - 1).waitFor()
  for (let turn = 0; turn < 100 && (await items.count()) !== count; turn++)
    await items.page().waitForTimeout(50)
  assert.equal(await items.count(), count)
}
const address = (site: { origin: string; fixture: { a: string } }) =>
  site.origin + '/#/gebiet?site=' + site.fixture.a

await test('an imported measurement shows its keywords, every point and only what can be compared', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, visible, dialog, click, accept, screens } = p
  await using records = await localRecords(site)
  const { rows, row, figures, pins, pin, side, strip, dates, open } = parts(page)
  const now = Date.now() - 60000
  const requests: string[] = []
  page.on('request', (r) => {
    if (/\/keywords\//.test(r.url())) requests.push(r.url())
  })
  await page.goto(address(site))
  await visible('Wo findet man dich vor Ort?')

  const earlier = areaFixture(now - 12 * day)
  earlier.points.reverse()
  const differentDevice = areaFixture(now - 3 * day)
  differentDevice.market.device = 'desktop'
  differentDevice.points = differentDevice.points.slice(0, 3)
  // One point with rank 4, then without an answer, then with rank 1.
  const spots = areaFixture().points
  const single = (ago: number, from: number): AreaMeasurement => ({
    ...areaFixture(now - ago * day),
    phrase: 'Stauden',
    points: [{ ...spots[0]!, urls: spots[from]!.urls }],
  })
  for (const body of [earlier, differentDevice, single(5, 3), single(4, 8), single(2, 0)])
    await records.keep(body)
  await page.goto(page.url())
  await page.getByRole('heading', { name: 'Lokale Rankings' }).waitFor()
  await rows.nth(1).waitFor()
  assert.equal(await rows.count(), 2)
  // A measurement without an answer is a gap in the line and never a position.
  await row('Stauden').getByRole('img', { name: 'Verlauf: Stauden: 4,0 → – → 1,0' }).waitFor()
  await row('Stauden').getByText('1/1').first().waitFor()
  await row('Gärtnerei').getByText('6/8').waitFor()
  await row('Gärtnerei').getByText('3/8').waitFor()
  await row('Gärtnerei').getByText('4,5').waitFor()
  await screens('local-list')

  await click('Mehr')
  await page.getByRole('menuitem', { name: 'Messung importieren' }).click()
  const input = dialog.getByLabel('Daten einfügen oder Datei auswählen')
  await input.fill('{"kind":"localPack"}')
  await accept('Import prüfen')
  await dialog.getByRole('alert').waitFor()
  await dialog.getByLabel('JSON-Datei').setInputFiles({
    name: 'area.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(areaFixture(now))),
  })
  await accept('Import prüfen')
  await dialog.getByText('Dieser Stand wird bei garten.example gespeichert.', { exact: false }).waitFor()
  await accept('Messstand speichern')
  await dialog.waitFor({ state: 'hidden' })

  // The new measurement opens on the map.
  const values = () => figures.allTextContents()
  await exactly(pins, 10)
  assert.deepEqual(await values(), ['4,5', '6', '3'])
  assert.equal(await pins.filter({ hasText: '–' }).count(), 2)
  const middle = pin('Mitte: Platz 1')
  assert.equal(await middle.textContent(), '1')
  await side.getByText('1 von 2').waitFor()
  assert.equal(await side.locator('tbody tr').count(), 9)
  // Against the earlier date the points find each other by their place, not by their order.
  await click('Veränderung')
  const same = pin(/^Mitte: Platz 1 · 0 · am .+: Platz 1$/)
  assert.equal(await same.textContent(), '0')
  await click('Platz')
  await middle.waitFor()
  await exactly(dates, 2)
  const newest = new URL(page.url()).pathname
  const shown = (n: number) => page.locator('.lr-strip > :nth-child(' + n + ')[aria-pressed=true]')
  await strip.first().click()
  await shown(1).waitFor()
  assert.notEqual(new URL(page.url()).pathname, newest)
  await middle.waitFor()
  await strip.nth(1).click()
  await shown(2).waitFor()
  assert.equal(new URL(page.url()).pathname, newest)

  // A point without an answer explains itself, by keyboard as well.
  const missing = pin(/^Südost, .+: Hier kam kein Ergebnis zurück/)
  assert.equal(await missing.textContent(), '–')
  await missing.press('Enter')
  await side.getByText('Hier kam kein Ergebnis zurück. Der Punkt wurde nicht berechnet.').waitFor()
  await click('Alle Messpunkte')
  await pin(/^Ost, .+: Platz 3$/).click()
  const own = side.locator('li[data-own=true]')
  await own.getByText('shop.garten.example').waitFor()
  await own.getByText('/blumen/').waitFor()
  assert.equal(await own.locator('.lr-move').textContent(), '0')
  await click('Alle Messpunkte')
  await screens('local-detail')
  // On a phone the table keeps readable columns.
  await page.setViewportSize({ width: 375, height: 900 })
  const widths = await side
    .locator('th')
    .evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().width))
  assert.ok(widths.filter((width) => width > 45).length >= 3, widths.join())
  await page.setViewportSize({ width: 1440, height: 940 })

  // Only the points close to the middle, on the map and in the figures.
  const band = side.getByRole('combobox', { name: 'Bereich' })
  await band.selectOption('inner')
  assert.deepEqual(await values(), ['3,4', '5', '3'])
  assert.equal(await side.locator('tbody tr').count(), 5)
  await band.selectOption('all')

  // Somebody else on the same map, from the stored results.
  await side.getByRole('button', { name: 'Wettbewerber' }).click()
  await side.getByRole('button', { name: 'beet.example', exact: true }).click()
  assert.equal(
    await pin(/^Nord, .+: 2:1 · garten\.example: Platz 2 · beet\.example: Platz 1$/).textContent(),
    '2:1',
  )
  await page.locator('.lr-map-top').getByRole('button', { name: 'beet.example' }).click()
  assert.equal(await pins.filter({ hasText: /^1$/ }).count(), 7)
  await click('Vergleich beenden')
  await middle.waitFor()

  await page.getByRole('button', { name: 'Desktop' }).click()
  await exactly(pins, 3)
  await page.getByRole('button', { name: 'Mobil' }).click()
  await exactly(pins, 10)
  await click('Nächster Suchbegriff')
  await exactly(pins, 1)
  assert.deepEqual(await values(), ['1,0', '1', '1'])
  await click('Alle Suchbegriffe')
  await rows.nth(1).waitFor()

  // The period sits in the page head with the six steps of every page.
  assert.deepEqual(await periodPicker(page).options(), daySteps)
  await periodPicker(page).choose(90)
  await page.locator('.lr-course').getByText('2,3').first().waitFor()
  await open('Gärtnerei')
  await page.reload()
  await middle.waitFor()
  assert.deepEqual(await values(), ['4,5', '6', '3'])

  await switchTheme(page, 'dark')
  await switchLanguage(page, 'EN')
  await visible('Next step')
  await screens('local-detail-dark')
  await page.route(
    '**/documents/areaMeasurement/*',
    async (route) => {
      const response = await route.fetch()
      const doc = Stored.parse(await response.json())
      await route.fulfill({ response, json: { ...doc, workspaceId: site.fixture.b } })
    },
    { times: 1 },
  )
  await page.goto(page.url())
  await page.locator('.lr-page [role="alert"]').waitFor()
  assert.equal(await pins.count(), 0)
  assert.deepEqual(requests, [])
  p.clean()
})

await test('any two measurements compare point by point and leave as a file', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click } = p
  await using records = await localRecords(site)
  const { figures, pins, side, dates, open } = parts(page)
  const failed: number[] = []
  page.on('response', (response) => {
    if (response.status() >= 500) failed.push(response.status())
  })
  const now = Date.now() - 60000
  const [first, second, third] = [20, 10, 1].map((ago) => areaFixture(now - ago * day))
  assert.ok(first && second && third)
  const listed = (...names: string[]) => names.map((name) => 'https://' + name)
  first.points[0]!.urls = listed('beet.example/', 'other.example/a', 'shop.garten.example/blumen/')
  // Two places forward at the first point, two back at the second, one new and one lost.
  const middle = second.points[0]!.urls!
  ;[middle[0], middle[2]] = [middle[2]!, middle[0]!]
  ;[second.points[5]!.urls, second.points[6]!.urls] = [second.points[6]!.urls, second.points[5]!.urls]
  third.points[0]!.urls = listed(
    ...['shop.garten.example/blumen/', 'other.example/a', 'third.example/b'],
  )
  third.points[1]!.urls = listed(
    ...['other.example/x', 'beet.example/', 'third.example/c', 'shop.garten.example/blumen/'],
  )
  for (const body of [first, second, third]) await records.keep(body)

  await page.goto(address(site))
  await open('Gärtnerei')
  await pins.nth(9).waitFor()
  assert.deepEqual(await figures.allTextContents(), ['4,8', '6', '2'])
  await click('Veränderung')
  const texts = () => pins.allTextContents()
  assert.deepEqual((await texts()).slice(0, 3), ['+2', '−2', '0'])
  assert.deepEqual((await texts()).slice(5, 7), ['Neu', 'Raus'])
  assert.deepEqual((await texts()).slice(8), ['–', '–'])
  await page.getByRole('combobox', { name: 'Vergleichen mit' }).selectOption({ index: 1 })
  assert.deepEqual((await texts()).slice(5, 7), ['0', ''])
  assert.deepEqual((await texts()).slice(8), ['–', '–'])
  await accessibility(page)
  await page.getByRole('combobox', { name: 'Vergleichen mit' }).selectOption({ index: 0 })
  await click('Platz')

  // The same as a table, sorted by the change since the last date.
  const moved = side.getByRole('columnheader', { name: /^seit / }).getByRole('button')
  await moved.click()
  await side.locator('tbody tr').first().getByText('Neu').waitFor()
  await moved.click()
  await side.locator('tbody tr').first().getByText('Raus').waitFor()
  await verifyLayout(page, 'local table')
  await side.getByRole('button', { name: 'Wettbewerber' }).click()
  await side.getByRole('button', { name: 'third.example', exact: true }).click()
  await page.locator('.lr-map-top').getByRole('button', { name: 'third.example' }).waitFor()
  assert.equal(await pins.filter({ hasText: /:3$/ }).count(), 2)
  await click('Vergleich beenden')
  await exactly(dates, 3)
  await page.setViewportSize({ width: 375, height: 900 })
  await verifyLayout(page, 'local detail on a phone')
  await page.setViewportSize({ width: 1440, height: 940 })

  const file = page.waitForEvent('download')
  await click('Mehr')
  await page.getByRole('menuitem', { name: 'Als CSV herunterladen' }).click()
  const csv = await readFile(await (await file).path(), 'utf8')
  assert.ok(csv.startsWith('\uFEFF'))
  assert.ok(csv.includes('"location","phrase","domain"'))
  assert.ok(csv.includes('"https://shop.garten.example/blumen/"'))
  const lines = csv.trim().split(/\r?\n/)
  assert.equal(lines.length, 11)
  // Nothing was checked at the ninth point, so it has neither a position nor an address.
  assert.ok(lines[9]?.includes(',"0",,'), lines[9])

  // One measurement goes to the bin, the others stay.
  await click('Mehr')
  await page.getByRole('menuitem', { name: 'Diese Messung löschen' }).click()
  // Reopen while the list still points to the deleted measurement.
  const release = Promise.withResolvers<void>()
  await page.route('**/api/v1/dashboard', async (route) => {
    await release.promise
    await route.continue()
  })
  try {
    await page.getByRole('dialog').locator('.btn.danger, .btn.primary').click()
    await page.locator('.lr-keywords').waitFor()
    await keyword(page, 'Gärtnerei').click()
  } finally {
    release.resolve()
  }
  await page.locator('.lr-detail').waitFor()
  await exactly(dates, 2)
  assert.equal(await page.getByRole('dialog').count(), 0)
  assert.deepEqual(failed, [])
  p.clean()
})

await test('people without the right to measure see results and no way to buy', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page } = p
  await using records = await localRecords(site)
  await records.keep(areaFixture(Date.now() - day))
  await records.grid({ location: 'Mitte', center: { lat: 52.51, lon: 13.4 }, radiusM: 1000 })
  const viewer = await page.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'reader' },
  })
  assert.equal(viewer.status(), 200)
  const priced: string[] = []
  page.on('request', (request) => {
    if (/preview-area|area-now|area-schedules/.test(request.url())) priced.push(request.url())
  })
  const { open, pins, rows } = parts(page)
  await page.goto(address(site))
  await rows.first().waitFor()
  assert.equal(await page.locator('.lr-page .btn.primary').count(), 0)
  assert.equal(await page.locator('.lr-place-add, .lr-place-foot .btn').count(), 0)
  assert.equal(await page.getByRole('checkbox').count(), 0)
  await verifyLayout(page, 'local list of a reader')
  await open('Gärtnerei')
  await pins.nth(9).waitFor()
  assert.equal(await page.locator('.lr-detail .btn.primary, .lr-planned').count(), 0)
  await accessibility(page)
  assert.deepEqual(priced, [])
  p.clean()
})

await test('filter and sort include the forty-first measured keyword', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page } = p
  await using records = await localRecords(site)
  const first = areaFixture(Date.now() - 60000)
  for (let i = 0; i < 40; i++) await records.keep({ ...first, phrase: 'Baum ' + i })
  const point = first.points.find((p) => p.urls !== null)!
  await records.keep({
    ...first,
    phrase: 'Zeder',
    points: [{ ...point, urls: ['https://rival.example/'] }],
  })
  await page.goto(address(site))
  const table = page.locator('.lr-keywords')
  await table.locator('tbody tr').nth(39).waitFor()
  const sort = table.locator('th.col-phrase button')
  await sort.click()
  await sort.click()
  assert.match(await table.locator('tbody tr').first().innerText(), /Zeder/)
  await page
    .locator('.lr-tools')
    .getByRole('button', { name: /Nirgends dabei/ })
    .click()
  await exactly(parts(page).rows, 1)
  await parts(page).row('Zeder').waitFor()
  p.clean()
})
