// A place from the first letter of its name to its first measurement, and what happens to it later.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Locator, Page } from 'playwright'
import {
  AreaChangeInput,
  AreaQuote,
  placeAttribution,
  type AreaScheduleCommand,
} from '@crawlfoundry/contracts/documents'
import { samplePolar } from '../../tools/sample-payments.ts'
import { exampleRates } from '../keyword-orders.ts'
import { day, localRecords } from '../local-fixture.ts'
import { accessibility, verifyLayout, windowFits } from './checks.ts'
import { product } from './product.ts'
import { theme } from './ranking-fixture.ts'

// The window shows a step as a whole at every size, in both themes.
async function fits(page: Page, dialog: Locator, step: string) {
  for (const [width, height] of [
    [1440, 900],
    [1280, 720],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height })
    await verifyLayout(page, `${step} ${width}`)
    const over = await dialog.evaluate((box) =>
      [box, ...box.querySelectorAll('.step-stage, section:not([inert])')].flatMap((part) =>
        part.scrollHeight > part.clientHeight + 1 || part.scrollWidth > part.clientWidth + 1
          ? [`${part.className}: ${part.scrollHeight} in ${part.clientHeight}`]
          : [],
      ),
    )
    assert.deepEqual(over, [], `${step} at ${width}×${height}`)
  }
  await accessibility(page)
  await theme(page, true)
  await accessibility(page)
  await theme(page, false)
  await page.setViewportSize({ width: 1440, height: 900 })
}
const selfhost = () =>
  exampleRates({ channel: 'selfhost', serp10: '0.0006', validUntil: Date.now() + 14 * day })

await test('a place is found despite a typo and measured after one confirmed price', async () => {
  await using p = await product({ keywordRates: selfhost() }, undefined, undefined, { open: false })
  const { page, site, click, accept, dialog, visible } = p
  await using records = await localRecords(site)
  for (const [i, phrase] of ['rosen kaufen', 'gartenerde', 'heckenpflanzen'].entries())
    await records.keyword(phrase, { tracked: true, volume: 900 - i * 100 })
  await records.keyword('blumenzwiebeln', { list: 'Frühjahr', volume: 720 })
  const previews: string[] = []
  // Parsing refuses a grid whose middle nobody confirmed.
  const commands: AreaScheduleCommand[] = []
  const documents = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/documents/'
  let expire = false
  await page.route(documents + 'preview-area-schedule', async (route) => {
    const response = await route.fetch()
    const quote = AreaQuote.parse(await response.json())
    assert.ok(quote.offerId)
    if (!expire) previews.push(quote.offerId)
    // One preview expires in transit, without advancing the shared test server's clock.
    await route.fulfill({ response, json: expire ? { ...quote, validUntil: 1 } : quote })
    expire = false
  })
  page.on('request', (request) => {
    if (request.url() !== documents + 'change-area-schedule') return
    commands.push(AreaChangeInput.parse(request.postDataJSON()))
  })
  await page.goto(site.origin + '/#/gebiet?site=' + site.fixture.a)
  await click('Standort anlegen')
  const next = dialog.getByRole('button', { name: 'Weiter' })
  const place = dialog.getByRole('combobox', { name: 'Ort, Postleitzahl oder Adresse' })
  assert.ok(await next.isDisabled())
  // Where the names come from, with the terms they are used under.
  await dialog.locator(`a[href="${placeAttribution.url}"]`).getByText('GeoNames').waitFor()
  assert.ok(await dialog.locator(`a[href="${placeAttribution.license}"]`).isVisible())
  await fits(page, dialog, 'empty window')

  await place.fill('Xqzwkplvb')
  await dialog.getByText('„Xqzwkplvb“ ist kein bekannter Ort').waitFor()
  await dialog.getByText('Prüfe die Schreibweise oder gib die Postleitzahl ein.').waitFor()
  await place.fill('Metmann')
  await dialog.getByText('Meintest du diesen?').waitFor()
  const found = dialog.getByRole('option', { name: /^Mettmann/ }).first()
  await found.waitFor()
  assert.ok(await next.isDisabled())
  await verifyLayout(page, 'suggestions')
  await accessibility(page)
  await found.click()
  // The place and its points are on the map before anything else is asked.
  const map = dialog.locator('.lr-map:visible')
  const status = dialog.getByRole('status').filter({ hasText: 'Mettmann' })
  await status.waitFor()
  assert.equal(await map.locator('.lr-pin').count(), 9 + 1)
  await fits(page, dialog, 'place')
  // The middle moves by keyboard and comes back.
  await map.locator('.lr-middle').press('ArrowRight')
  await status.getByText(/ neben Mettmann$/).waitFor()
  await status.getByRole('button', { name: 'Zurück zur Mitte' }).click()
  await status.getByText('Mettmann', { exact: true }).waitFor()

  // The technical part takes the place of the search and is optional.
  await accept('Ändern')
  await dialog.getByRole('group', { name: 'Messpunkte' }).getByRole('button', { name: '25' }).click()
  await dialog.getByRole('group', { name: 'Umkreis' }).getByRole('button', { name: '5 km' }).click()
  await fits(page, dialog, 'settings')
  await accept('Fertig')
  await dialog.getByText('25 Punkte im Umkreis von 5 km', { exact: false }).first().waitFor()
  await next.click()

  // Keywords from what is known already, typed ones and none that cannot be measured.
  const word = dialog.getByRole('textbox', { name: 'Suchbegriff' })
  await word.fill('heck')
  await dialog.getByRole('button', { name: /^rosen kaufen/ }).waitFor({ state: 'detached' })
  await dialog.getByRole('button', { name: /^heckenpflanzen/ }).click()
  assert.equal(await word.inputValue(), '')
  await dialog.getByRole('button', { name: 'Listen' }).click()
  await dialog.getByRole('button', { name: /^blumenzwiebeln/ }).click()
  await dialog.getByRole('button', { name: 'Domain-Übersicht' }).click()
  await dialog.getByText('Noch keine Begriffe in der Domain-Übersicht').waitFor()
  await word.fill('site:example.org')
  await word.press('Enter')
  await dialog.getByText(/enthält einen Suchbefehl/).waitFor()
  await word.fill('gärtnerei')
  await word.press('Enter')
  await dialog.getByText('3 von 20').waitFor()
  await dialog.getByRole('button', { name: 'blumenzwiebeln entfernen' }).click()
  await dialog.getByText('2 von 20').waitFor()
  await fits(page, dialog, 'keywords')
  assert.equal(previews.length, 0)
  expire = true
  await next.click()

  // An expired price can only be renewed, not confirmed.
  await dialog.getByText('Der Preis ist abgelaufen').waitFor()
  const finish = dialog.locator('.btn.primary')
  assert.ok(await finish.isDisabled())
  await accept('Erneuern')
  // 50 points at 0.0006 USD. A simulated own account knows no rate, so dollars stay, rounded up.
  await dialog.getByText(/^50 Abfragen für höchstens 0,03\sUSD$/).waitFor()
  await fits(page, dialog, 'price')
  await accept('Einmal')
  // A simulated price never says that a provider charges for it.
  await dialog.getByText(/Ergebnisse und Kosten sind simuliert/).waitFor()
  assert.equal(await dialog.getByText(/Dein Anbieter berechnet/).count(), 0)
  await dialog.getByRole('button', { name: /^Jetzt messen · höchstens 0,03\sUSD$/ }).waitFor()
  await accept('Monatlich')
  await dialog.getByText(/^12 Messungen, zusammen höchstens 0,36\sUSD\./).waitFor()
  await accept('Wöchentlich')
  await dialog.getByText(/^12 Messungen, zusammen höchstens 0,36\sUSD\./).waitFor()
  assert.equal(commands.length, 0)
  await dialog.getByRole('button', { name: /^Jetzt messen · höchstens 0,36\sUSD$/ }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(
    commands.map(({ action }) => action),
    ['save', 'activate'],
  )
  const [saved, started] = commands
  assert.ok(saved?.action === 'save' && started?.action === 'activate')
  assert.ok(saved.config.grid !== 'point')
  assert.deepEqual(
    [saved.cadence, saved.maximumRuns, saved.config.location, saved.config.grid, saved.config.radiusM],
    ['weekly', 12, 'Mettmann', '5x5', 5000],
  )
  assert.deepEqual(saved.config.keywords, ['heckenpflanzen', 'gärtnerei'])
  assert.deepEqual([started.offerId, started.firstAt], [previews.at(-1), null])

  // The page shows the new place with its keywords, waiting for the first result.
  const card = page.locator('.lr-place').filter({ hasText: 'Mettmann' })
  await card.waitFor()
  await page.locator('.lr-tools').getByText('Messung startet').waitFor()
  assert.equal(await page.getByRole('button', { name: 'Alle messen' }).count(), 0)
  await page.locator('.lr-keywords').getByText('heckenpflanzen').first().waitFor()

  // Paused in one step, resumed only after another price.
  const act = async (name: string) => {
    await card.getByRole('button', { name: 'Aktionen für Mettmann' }).click()
    await page.getByRole('menuitem', { name }).click()
  }
  const { admin } = records
  await admin.query("UPDATE jobs.area_schedule SET next_at=$1 WHERE state='active'", [Date.now() + day])
  await page.reload()
  await act('Zeitplan pausieren')
  await card.getByText('Zeitplan pausiert').waitFor()
  await act('Fortsetzen')
  const resume = dialog.getByRole('button', { name: /^Fortsetzen · höchstens 0,36\sUSD$/ })
  await resume.waitFor()
  await accessibility(page)
  await resume.click()
  await dialog.waitFor({ state: 'hidden' })
  const resumed = commands.at(-1)
  assert.ok(resumed?.action === 'resume' && resumed.confirmed)
  assert.equal(resumed.offerId, previews.at(-1))
  assert.notEqual(resumed.offerId, started.offerId)
  await card.getByText(/^Nächste Messung /).waitFor()

  // The second place of the same name is noticed before it costs anything.
  await click('Standort hinzufügen')
  await place.fill('Mettmann')
  await dialog
    .getByRole('option', { name: /^Mettmann/ })
    .first()
    .click()
  await dialog.getByText('Mettmann ist schon angelegt.').waitFor()
  await accept('Schließen')
  await dialog.getByRole('button', { name: 'Verwerfen' }).click()
  await dialog.waitFor({ state: 'hidden' })

  await act('Entfernen')
  await dialog.getByText('Mettmann entfernen?').waitFor()
  await accept('Entfernen')
  await visible('Wo findet man dich vor Ort?')
  p.clean()
})

await test('without a price a place is kept, changed and removed, and never bought', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { page, site, click, accept, dialog, visible } = p
  const failed: number[] = []
  page.on('response', (response) => {
    if (response.status() >= 500) failed.push(response.status())
  })
  const commands: AreaScheduleCommand[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/documents/change-area-schedule'))
      commands.push(AreaChangeInput.parse(request.postDataJSON()))
  })
  await page.goto(site.origin + '/#/gebiet?site=' + site.fixture.a)
  await click('Standort anlegen')
  const next = dialog.getByRole('button', { name: 'Weiter' })
  // Coordinates are a place as well.
  await dialog.getByRole('combobox').first().fill('52.498, 13.403')
  await dialog.getByRole('option').first().click()
  await next.click()
  const word = dialog.getByRole('textbox', { name: 'Suchbegriff' })
  await word.fill('blumen')
  await word.press('Enter')
  // What still stands in the field comes along.
  await word.fill('gärtnerei')
  await next.click()
  await dialog.getByText('Gerade kein Preis verfügbar').waitFor()
  await dialog.getByText('Speichern geht trotzdem. Messen kannst du später.').waitFor()
  await verifyLayout(page, 'no price')
  await accept('Speichern')
  await dialog.waitFor({ state: 'hidden' })
  const [saved] = commands
  assert.ok(saved?.action === 'save' && saved.config.grid !== 'point')
  assert.deepEqual(saved.config.keywords, ['blumen', 'gärtnerei'])
  assert.deepEqual(
    [saved.config.center.lat.toFixed(3), saved.config.center.lon.toFixed(3)],
    ['52.498', '13.403'],
  )
  const card = page.locator('.lr-place').first()
  await card.getByText('Noch nicht gestartet').waitFor()
  await page.locator('.lr-tools').getByText('Gerade kein Preis verfügbar').waitFor()

  await card.getByRole('button', { name: / bearbeiten$/ }).click()
  await accept('Ändern')
  await dialog.getByRole('group', { name: 'Messpunkte' }).getByRole('button', { name: '49' }).click()
  await dialog.getByRole('group', { name: 'Umkreis' }).getByRole('button', { name: '10 km' }).click()
  await accept('Fertig')
  await dialog.getByText('49 Punkte im Umkreis von 10 km', { exact: false }).first().waitFor()
  await next.click()
  await next.click()
  await accept('Speichern')
  await dialog.waitFor({ state: 'hidden' })
  const changed = commands.at(-1)
  assert.ok(changed?.action === 'save' && changed.config.grid !== 'point')
  assert.deepEqual([changed.config.grid, changed.config.radiusM], ['7x7', 10_000])
  assert.equal(await page.locator('.lr-place').count(), 1)
  await page.locator('.lr-mini > *').nth(48).waitFor()

  await card.getByRole('button', { name: /^Aktionen für / }).click()
  await page.getByRole('menuitem', { name: 'Entfernen' }).click()
  await accept('Entfernen')
  await visible('Wo findet man dich vor Ort?')
  assert.deepEqual(
    commands.map(({ action }) => action),
    ['save', 'save', 'delete'],
  )
  assert.deepEqual(failed, [])
  p.clean()
})

await test('a top-up keeps the location draft and never starts a measurement', async () => {
  const sample = samplePolar()
  await using p = await product({ keywordRates: selfhost() }, undefined, undefined, {
    payments: sample.payments,
    open: false,
  })
  const { page, context, site, click, accept, dialog } = p
  await sample.enable(site)
  let short = true
  let payments = 0
  let changes = 0
  page.on('request', (request) => {
    if (request.method() !== 'POST') return
    if (request.url().endsWith('/payments')) payments++
    if (request.url().endsWith('/documents/change-area-schedule')) changes++
  })
  await page.route('**/documents/preview-area-schedule', async (route) => {
    const response = await route.fetch()
    const quote = AreaQuote.parse(await response.json())
    assert.ok(quote.priced)
    await route.fulfill({ response, json: short ? { ...quote, reason: 'balance' } : quote })
  })
  await page.goto(site.origin + '/#/gebiet?site=' + site.fixture.a)
  await click('Standort anlegen')
  await dialog.getByRole('combobox').first().fill('52.498, 13.403')
  await dialog.getByRole('option').first().click()
  await accept('Weiter')
  const word = dialog.getByRole('textbox', { name: 'Suchbegriff' })
  await word.fill('gärtnerei')
  await word.press('Enter')
  await accept('Weiter')
  const original = page.url()
  const top = dialog.getByRole('button', { name: 'Guthaben aufladen' })
  await top.waitFor()
  const frame = await dialog.boundingBox()
  await top.press('Enter')
  await dialog.locator('.dialog-page h2:focus').waitFor()
  assert.deepEqual(await dialog.boundingBox(), frame)
  await page.keyboard.press('Escape')
  assert.ok(await top.evaluate((node) => document.activeElement === node))
  await top.click()
  await dialog.getByRole('textbox', { name: /Wunschbetrag in Euro/ }).fill('17')
  await windowFits(page, 'top-up amount')
  await accept('Betrag prüfen')
  await dialog
    .getByText(/^17,00\s*€$/)
    .first()
    .waitFor()
  await windowFits(page, 'top-up review')
  assert.equal(payments, 0)
  const opened = context.waitForEvent('page')
  await accept('Weiter zu Polar')
  const provider = await opened
  await provider.getByText('Bezahlung nachstellen').click()
  await provider.getByText('Guthaben aufgeladen', { exact: true }).waitFor()
  await provider.close()
  await page.bringToFront()
  await dialog.getByText('Guthaben aufgeladen', { exact: true }).waitFor()
  short = false
  await accept('Fertig')
  await top.waitFor({ state: 'detached' })
  await dialog.locator('.lr-sum').getByText('gärtnerei', { exact: true }).waitFor()
  assert.equal(page.url(), original)
  assert.equal(payments, 1)
  assert.equal(changes, 0)
  p.clean()
})
