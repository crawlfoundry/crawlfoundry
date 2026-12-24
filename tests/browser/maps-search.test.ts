import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { AreaScheduleCommand, LocalBusinessPage } from '@crawlfoundry/contracts/documents'
import { exampleRates } from '../keyword-orders.ts'
import { ownPlace, rivalPlace } from '../maps-fixture.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'

// The stored list of towns, so the field asks nobody for it.
async function towns(url: string) {
  const db = new Client({ connectionString: url })
  await db.connect()
  try {
    await db.query(
      `INSERT INTO data.market_place(code,country,name,kind,search,volume,results,edition)
       SELECT v.code,'DE',v.name,'City',data.place_fold(v.name),true,true,'2026-12-01'
       FROM (VALUES(1,'Berlin,Berlin,Germany'),(2,'Hamburg,Hamburg,Germany')) v(code,name)`,
    )
    await db.query(
      `INSERT INTO data.market_place_load(country,service,state,requested_at,attempted_at,edition,places,loaded_at)
       SELECT 'DE',s,'ready',$1,$1,'2026-12-01',2,$1 FROM unnest(ARRAY['volume','results']) s`,
      [Date.now()],
    )
  } finally {
    await db.end()
  }
}

await test('a business is searched by name once, only after its price is confirmed', async () => {
  const rates = exampleRates({
    channel: 'selfhost',
    serp10: '0.0006',
    validUntil: Date.now() + 14 * 86400000,
  })
  await using p = await product({ keywordRates: rates }, undefined, undefined, { open: false })
  const { page, site, click, accept, dialog } = p
  await towns(site.urls.migrate)
  const sent: AreaScheduleCommand[] = []
  page.on('request', (request) => {
    if (!request.url().endsWith('/documents/change-area-schedule')) return
    sent.push(AreaScheduleCommand.parse(request.postDataJSON()))
  })
  // The headers of the page also authorize the final look at the stored result.
  const headers: Record<string, string> = {}
  page.on('request', (request) => {
    if (!request.url().endsWith('/keywords/businesses')) return
    for (const name of ['x-crawl-session', 'x-crawl-access'])
      headers[name] = request.headers()[name] ?? ''
  })
  // No worker runs here. The stored search is real, only its result is filled in.
  let finished = false
  await page.route('**/keywords/businesses', async (route) => {
    if (!finished || route.request().method() !== 'GET') return route.continue()
    const response = await route.fetch()
    const body = LocalBusinessPage.parse(await response.json())
    const [latest, ...older] = body.searches
    assert.ok(latest)
    const ready = {
      ...latest,
      run: { ...latest.run, state: 'ready' as const, at: Date.now(), chargedCents: 0 },
      places: [rivalPlace, ownPlace],
    }
    return route.fulfill({ response, json: { ...body, searches: [ready, ...older] } })
  })

  await page.goto(site.origin + '/#/gebiet?arSurface=maps&site=' + site.fixture.a)
  await click('Messung planen')
  await accept('Unternehmen wählen')
  await dialog.getByLabel('Link aus Google Maps oder Name').fill('Gärtnerei Beispiel')
  await accept('Nach Namen suchen (kostenpflichtig)')
  const name = dialog.getByLabel('Name des Unternehmens')
  assert.equal(await name.inputValue(), 'Gärtnerei Beispiel')
  // Without a town there is nothing to price.
  const price = dialog.getByRole('button', { name: 'Preisvorschau prüfen', exact: true })
  assert.ok(await price.isDisabled())
  await dialog.getByRole('combobox', { name: 'Stadt oder Region' }).fill('berl')
  await dialog.getByRole('option', { name: /^Berlin/ }).click()
  await price.click()
  const agree = dialog.getByLabel('Ich bestätige den Höchstbetrag für diese eine Suche.')
  const buy = dialog.getByRole('button', { name: /^Für höchstens .+ suchen$/ })
  await agree.waitFor()
  assert.ok(await buy.isDisabled())
  // Another name is another order, so the price and the consent are gone.
  await agree.check()
  await name.fill('Gärtnerei Beispiel Berlin')
  await agree.waitFor({ state: 'detached' })
  assert.equal(await buy.count(), 0)
  await price.click()
  await agree.waitFor()
  assert.ok(!(await agree.isChecked()))
  for (const width of [375, 1440]) {
    await page.setViewportSize({ width, height: 940 })
    await verifyLayout(page, 'maps-search ' + width)
  }
  await accessibility(page)
  assert.equal(sent.length, 0)

  await agree.check()
  await buy.click()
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

  // The same search again shows the running one instead of a second price.
  await dialog.getByLabel('Link aus Google Maps oder Name').fill('Gärtnerei Beispiel Berlin')
  await accept('Nach Namen suchen (kostenpflichtig)')
  await dialog.getByRole('combobox', { name: 'Stadt oder Region' }).fill('berl')
  await dialog.getByRole('option', { name: /^Berlin/ }).click()
  await dialog.getByText('„Gärtnerei Beispiel Berlin“ in Berlin wird gesucht').waitFor()
  assert.ok(await price.isDisabled())
  await accept('Zurück')

  // The result only proposes places. The chosen one is saved for free.
  finished = true
  await dialog.getByText('Gefunden für „Gärtnerei Beispiel Berlin“ in Berlin').waitFor()
  await accessibility(page)
  await dialog.getByRole('radio', { name: /^Gärtnerei Beispiel/ }).check()
  const found = dialog.getByRole('radio', { name: /^Gärtnerei Beispiel/ })
  await accept('Übernehmen')
  // The list already shows this name, so the choice counts once the list is gone.
  await found.waitFor({ state: 'detached' })
  await dialog.getByText('Gärtnerei Beispiel', { exact: true }).waitFor()
  const stored = await page.request.get(
    site.origin + '/api/v1/workspaces/' + site.fixture.a + '/keywords/businesses',
    { headers },
  )
  assert.equal(stored.status(), 200)
  const { items, searches } = LocalBusinessPage.parse(await stored.json())
  assert.deepEqual(
    items.map((item) => [item.name, item.cid]),
    [[ownPlace.name, ownPlace.cid]],
  )
  assert.equal(searches.length, 1)
  assert.equal(sent.length, 2)
  p.clean()
})
