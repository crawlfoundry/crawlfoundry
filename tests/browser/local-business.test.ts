// Which business is meant: a link from Google Maps, a name that is looked up for money, or one
// that is saved already.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AreaChangeInput, LocalBusinessPage } from '@crawlfoundry/contracts/documents'
import type { AreaScheduleCommand } from '@crawlfoundry/contracts/documents'
import { exampleRates } from '../keyword-orders.ts'
import { localRecords } from '../local-fixture.ts'
import { ownPlace, rivalPlace } from '../maps-fixture.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'

const link =
  'https://www.google.com/maps/place/Example+Garden/@52.5,13.3,17z/data=!3m1!4b1!4m6!3m5!1s0x47a851c6540a7b8f:0x1f!8m2!3d52.51!4d13.4'
const field = 'Name, Adresse oder Link'

async function choosing(rates?: ReturnType<typeof exampleRates>) {
  await using handles = new AsyncDisposableStack()
  const p = handles.use(
    await product(rates && { keywordRates: rates }, undefined, undefined, { open: false }),
  )
  const records = handles.use(await localRecords(p.site))
  const sent: AreaScheduleCommand[] = []
  p.page.on('request', (request) => {
    if (request.url().endsWith('/documents/change-area-schedule'))
      sent.push(AreaChangeInput.parse(request.postDataJSON()))
  })
  await p.page.goto(p.site.origin + '/#/gebiet?arSurface=maps&site=' + p.site.fixture.a)
  await p.click('Unternehmen wählen')
  const kept = handles.move()
  return {
    ...{ ...p, records, sent },
    text: p.dialog.getByLabel(field),
    next: p.dialog.getByRole('button', { name: 'Weiter' }),
    saved: async () => {
      const { rows } = await records.admin.query<{ name: string; cid: string }>(
        'SELECT name,cid FROM data.local_business WHERE removed_at IS NULL ORDER BY created_at',
      )
      return rows.map(({ name, cid }) => [name, cid])
    },
    // Every size shows the window without scrolling in it.
    fits: async (step: string) => {
      for (const [width, height] of [
        [390, 844],
        [1280, 720],
        [1440, 900],
      ] as const) {
        await p.page.setViewportSize({ width, height })
        await verifyLayout(p.page, step + ' ' + width)
        const over = await p.dialog.evaluate((box) =>
          [box, ...box.querySelectorAll('.step-stage, section:not([inert])')].flatMap((part) =>
            part.scrollHeight > part.clientHeight + 1 || part.scrollWidth > part.clientWidth + 1
              ? [`${part.className}: ${part.scrollHeight} in ${part.clientHeight}`]
              : [],
          ),
        )
        assert.deepEqual(over, [], `${step} at ${width}×${height}`)
      }
      await accessibility(p.page)
    },
    [Symbol.asyncDispose]: () => kept.disposeAsync(),
  }
}
const selfhost = () =>
  exampleRates({ channel: 'selfhost', serp10: '0.0006', validUntil: Date.now() + 14 * 86400000 })

await test('a Google Maps link and one confirmed price start a measurement of that place', async () => {
  await using t = await choosing(selfhost())
  const { page, dialog, text, next, sent, fits, accept } = t
  assert.ok(await next.isDisabled())
  await fits('no business')
  // A link to any other page names no business.
  await text.fill('https://example.org/firma')
  await dialog.getByText('In diesem Link steckt kein einzelnes Unternehmen').waitFor()
  await fits('wrong link')
  await accept('Nach Namen suchen')
  assert.equal(await text.inputValue(), '')
  await text.fill(link)
  await dialog.locator('.lr-chosen').getByText('Example Garden').waitFor()
  assert.equal(await dialog.locator('.lr-map:visible .lr-pin').count(), 26)
  await fits('business')
  assert.deepEqual(await t.saved(), [])
  await next.click()
  // Going on makes it a business of this website, for free.
  await dialog.getByRole('textbox', { name: 'Suchbegriff' }).fill('gärtnerei')
  await next.click()
  await accept('Einmal')
  // 25 points at 0.0006 USD. The own account sees dollars to the last decimal.
  const start = dialog.getByRole('button', { name: /^Jetzt messen · höchstens 0,015\sUSD$/ })
  await start.waitFor()
  await dialog.getByRole('button', { name: /^25 Abfragen für höchstens 0,015\sUSD$/ }).click()
  await page
    .locator('.lr-price-details:visible')
    .getByText(
      'Jede Abfrage ist neu. Dein Anbieter berechnet angenommene Abfragen auch ohne Treffer oder Ergebnis.',
      { exact: true },
    )
    .waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor()
  assert.equal(sent.length, 0)
  await start.click()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(
    sent.map((command) => command.action),
    ['save', 'activate'],
  )
  const [saved] = sent
  assert.ok(saved?.action === 'save' && saved.config.grid !== 'point')
  assert.deepEqual(
    [saved.config.surface, saved.config.grid, saved.maximumRuns, saved.config.business?.cid],
    ['maps', '5x5', 1, '31'],
  )
  await page.locator('.lr-place').getByText('Example Garden').waitFor()
  assert.deepEqual(await t.saved(), [['Example Garden', '31']])
  // The address keeps the chosen kind of measurement, over a reload and the Back button.
  const path = () => new URL(page.url()).pathname
  const tabs = page.getByRole('navigation', { name: 'Lokale Rankings' })
  const chosen = tabs.locator('[aria-current="page"]')
  await page.reload()
  await chosen.getByText('Google Maps').waitFor()
  assert.match(path(), /\/local\/maps$/)
  await tabs.getByText('Organisch').click()
  await chosen.getByText('Organisch').waitFor()
  assert.match(path(), /\/local$/)
  await page.goBack()
  await chosen.getByText('Google Maps').waitFor()
  assert.match(path(), /\/local\/maps$/)
  // The saved business is offered as a place before anything is typed.
  await tabs.getByText('Organisch').click()
  await t.click('Standort anlegen')
  await dialog.getByRole('option', { name: /^Example Garden Aus dem Profil/ }).click()
  await dialog.locator('.lr-map-card').getByText('Example Garden').waitFor()
  await fits('place from the profile')
  t.clean()
})

await test('another business never keeps the position of the former one', async () => {
  await using t = await choosing()
  const { dialog, text, next, fits, accept } = t
  await text.fill(link)
  const pins = dialog.locator('.lr-map:visible .lr-pin')
  await pins.nth(25).waitFor()
  await accept('Anderes wählen')
  // This link has neither a name nor a position, so both are asked for.
  await text.fill('https://www.google.com/maps?cid=77')
  await dialog.getByText('Der Link nennt keine Lage. Such den Ort, um den gemessen wird.').waitFor()
  assert.equal(await pins.count(), 0)
  assert.ok(await next.isDisabled())
  await dialog.getByLabel('Name', { exact: true }).fill('Second Shop')
  assert.ok(await next.isDisabled())
  const place = dialog.getByRole('combobox', { name: 'Ort, Postleitzahl oder Adresse' })
  await place.fill('Mettmann')
  await dialog
    .getByRole('option', { name: /^Mettmann/ })
    .first()
    .click()
  await pins.nth(25).waitFor()
  await fits('business without a position')
  await next.click()
  await dialog.getByRole('textbox', { name: 'Suchbegriff' }).fill('gärtnerei')
  await next.click()
  await accept('Speichern')
  await dialog.waitFor({ state: 'hidden' })
  const [saved] = t.sent
  assert.ok(saved?.action === 'save' && saved.config.grid !== 'point')
  assert.deepEqual([saved.config.business?.name, saved.config.location], ['Second Shop', 'Mettmann'])
  assert.ok(Math.abs(saved.config.center.lat - 51.25) < 0.1)
  t.clean()
})

await test('a business is searched by name once, for the price on the button', async () => {
  await using t = await choosing(selfhost())
  const { page, dialog, text, next, sent, fits } = t
  await t.records.admin.query(
    `INSERT INTO data.market_place(code,country,name,kind,search,volume,results,edition)
     SELECT v.code,'DE',v.name,'City',data.place_fold(v.name),true,true,'2026-12-01'
     FROM (VALUES(1,'Berlin,Berlin,Germany'),(2,'Hamburg,Hamburg,Germany')) v(code,name)`,
  )
  // The stored list of towns, so the field asks nobody for it.
  await t.records.admin.query(
    `INSERT INTO data.market_place_load(country,service,state,requested_at,attempted_at,edition,places,loaded_at)
     SELECT 'DE',s,'ready',$1,$1,'2026-12-01',2,$1 FROM unnest(ARRAY['volume','results']) s`,
    [Date.now()],
  )
  // No worker runs here. The stored search is real, only its result is filled in.
  const found: (typeof ownPlace | typeof rivalPlace)[] = []
  await page.route('**/keywords/businesses', async (route) => {
    if (!found.length || route.request().method() !== 'GET') return route.continue()
    const response = await route.fetch()
    const body = LocalBusinessPage.parse(await response.json())
    const [latest, ...older] = body.searches
    assert.ok(latest)
    const ready = {
      ...latest,
      run: { ...latest.run, state: 'ready' as const, at: Date.now(), chargedCents: 0 },
      places: found,
    }
    const earlier = { ...ready, phrase: 'Alte Suche', places: [rivalPlace] }
    return route.fulfill({ response, json: { ...body, searches: [ready, earlier, ...older] } })
  })

  await text.fill('Gärtnerei Beispiel')
  // Without a town there is nothing to price.
  await dialog.getByText('Wähle zuerst den Ort').waitFor()
  const search = dialog.getByRole('button', { name: 'Suchen', exact: true })
  assert.ok(await search.isDisabled())
  await dialog.getByRole('combobox', { name: 'Stadt oder Region' }).fill('berl')
  await dialog.getByRole('option', { name: /^Berlin/ }).click()
  const price = dialog.getByRole('button', { name: /^höchstens 0,0006\sUSD$/ })
  await price.waitFor()
  // Another name is another order, so its price is asked for again.
  await text.fill('Gärtnerei Beispiel Berlin')
  await price.waitFor()
  await fits('name search')
  assert.equal(sent.length, 0)
  await search.click()
  await dialog.getByText('„Gärtnerei Beispiel Berlin“ in Berlin wird gesucht').waitFor()
  assert.deepEqual(
    sent.map((command) => command.action),
    ['save', 'activate'],
  )
  const [saved] = sent
  assert.ok(saved?.action === 'save' && saved.config.grid === 'point')
  assert.deepEqual(
    [saved.config.place, saved.config.keywords, saved.maximumRuns],
    [{ code: 1, name: 'Berlin' }, ['Gärtnerei Beispiel Berlin'], 1],
  )
  // While it runs the same search offers no second price, also after typing it again.
  assert.equal(await search.count(), 0)
  await text.fill('')
  await text.fill('Gärtnerei Beispiel Berlin')
  await dialog.getByText('„Gärtnerei Beispiel Berlin“ in Berlin wird gesucht').waitFor()
  assert.equal(await price.count(), 0)
  await fits('running search')

  // The result only proposes places. The chosen one is saved for free.
  found.push(rivalPlace, ownPlace)
  await dialog.getByText('Welches ist deins?').waitFor()
  await dialog.locator('.lr-map').getByRole('button', { name: 'Blumen Beet' }).waitFor()
  await fits('proposals')
  await text.fill('Alte Suche')
  await dialog.getByRole('radio', { name: /Blumen Beet/ }).waitFor()
  await dialog.getByRole('button', { name: 'Erneut suchen' }).waitFor()
  assert.match(await dialog.locator('.lr-shop-head').innerText(), /Stand/)
  assert.equal(sent.length, 2)
  await text.fill('Gärtnerei Beispiel Berlin')
  await dialog.getByRole('radio', { name: /Gärtnerei Beispiel/ }).click()
  await dialog.locator('.lr-chosen').getByText('Gärtnerei Beispiel').waitFor()
  assert.deepEqual(await t.saved(), [])
  await next.click()
  await dialog.getByRole('textbox', { name: 'Suchbegriff' }).waitFor()
  for (let turn = 0; turn < 100 && !(await t.saved()).length; turn++) await page.waitForTimeout(50)
  assert.deepEqual(await t.saved(), [[ownPlace.name, ownPlace.cid]])
  assert.equal(sent.length, 2)
  // A saved business that nothing measures is removed where it was chosen.
  await dialog.getByRole('button', { name: 'Zurück' }).click()
  await dialog.getByRole('button', { name: 'Gärtnerei Beispiel entfernen' }).click()
  await dialog.locator('.lr-chosen').waitFor({ state: 'detached' })
  assert.deepEqual(await t.saved(), [])
  assert.ok(await next.isDisabled())
  await page.unrouteAll({ behavior: 'wait' })
  t.clean()
})
