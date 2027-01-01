import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { test } from 'node:test'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { KeywordLists, KeywordMatches } from '@crawlfoundry/contracts/keywords'
import { featureClient, ok } from '../features.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { seedProfiles } from './domain-view-seed.ts'
import { product } from './product.ts'

const shots = '.agent-work/staging/kennzahl-keywords-design/bau/'
const rivals = ['gartenwelt.example', 'rosenhof.example', 'beetfreunde.example']
const market = { market: 'DE', language: 'de', device: 'desktop', engine: 'google', location: null }

await test('every figure of the domain overview opens one window that adds keywords to a list and takes it back', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true, open: false })
  const { site, page } = p
  await mkdir(shots, { recursive: true })
  const ws = site.fixture.a
  const owner = await featureClient(site, 'owner')
  const data = Dashboard.parse(await (await page.request.get(site.origin + '/api/v1/dashboard')).json())
  const own = data.sites.find((row) => row.workspaceId === ws)
  assert.ok(own)
  await seedProfiles(site.urls.migrate, ws, [
    {
      domain: own.domain,
      scale: 1,
      seed: 7,
      ages: { ranked: 1, totals: 1, history: 1, pages: 1, rivals: 1, gap: 1, linkTotals: 1 },
      rivals,
      brand: 'gartenglück',
      opened: ['domainOverview'],
    },
  ])
  // Showing and adding keywords never asks the supplier for anything.
  const paid: string[] = []
  page.on('request', (req) => {
    if (/\/documents\/(quote|buy)-market$|\/keyword-orders\//.test(req.url())) paid.push(req.url())
  })
  const lists = async () => KeywordLists.parse(await ok(await owner.call('keywords/lists'))).lists
  const listed = async (name: string) => (await lists()).find((l) => l.name === name)?.count
  const ids = async (phrases: string[]) =>
    KeywordMatches.parse(await ok(await owner.call('keywords/lookup', { ...market, phrases }))).ids
  const card = (title: string) =>
    page.locator('.dv-card').filter({ has: page.getByRole('heading', { name: title, exact: true }) })
  const dialog = page.getByRole('dialog')
  const rows = dialog.locator('.kw-rows tbody tr')
  const pick = (row: number) => rows.nth(row).getByRole('checkbox')
  const name = async (row: number) => (await rows.nth(row).locator('.dv-kw bdi').textContent()) ?? ''
  const note = dialog.locator('.kw-note')
  const choice = dialog.getByRole('group', { name: / hinzufügen zu$/ })
  const add = dialog.getByRole('button', { name: 'Zu Liste hinzufügen', exact: true })
  const scrolled = () => page.evaluate(() => scrollY)
  const theme = (dark: boolean) =>
    page.evaluate((d) => (document.documentElement.dataset.theme = d ? 'dark' : 'light'), dark)
  const open = async (query = '') => {
    await page.goto(site.origin + '/#/domain?site=' + ws + '&kwMarket=DE&kwLanguage=de&zeit=480' + query)
    await page.locator('.dv-body .dv-card').first().waitFor()
    await page.waitForLoadState('networkidle')
  }

  await open()
  // A figure below the fold opens its keywords. Closing leads back to the spot.
  const figure = card('Rankingverteilung').getByRole('button', { name: 'Position 4–10' })
  await figure.scrollIntoViewIfNeeded()
  await page.evaluate(() => scrollBy(0, 120))
  const spot = await scrolled()
  assert.ok(spot > 0)
  await figure.click()
  await dialog.getByRole('heading', { name: /^Position 4–10 · \d+$/ }).waitFor()
  assert.equal(await dialog.getByRole('button', { name: 'Zurück' }).count(), 0)
  await page.screenshot({ path: shots + '1-fenster-hell.png' })

  // A new list is created right above the bar.
  const picked = [await name(0), await name(1), await name(2)]
  for (const row of [0, 1, 2]) await pick(row).check()
  await dialog.getByText('3 ausgewählt', { exact: true }).first().waitFor()
  assert.deepEqual(await ids(picked), [null, null, null])
  await add.click()
  await choice.waitFor()
  await page.screenshot({ path: shots + '2-liste-waehlen-hell.png' })
  // Escape closes the choice first, the window stays.
  await page.keyboard.press('Escape')
  await choice.waitFor({ state: 'hidden' })
  assert.equal(await dialog.count(), 1)
  await add.click()
  await choice.getByRole('textbox', { name: 'Neue Liste' }).fill('Frühjahr')
  await page.keyboard.press('Enter')
  await note.getByText('3 Keywords zu „Frühjahr“ hinzugefügt', { exact: true }).waitFor()
  assert.equal(await listed('Frühjahr'), 3)
  assert.ok((await ids(picked)).every((id) => id !== null))
  assert.equal(await dialog.count(), 1, 'the window stays open')
  await rows.first().getByRole('img', { name: 'Schon in der Keyword-Datenbank' }).waitFor()
  await page.screenshot({ path: shots + '3-ergebnis-hell.png' })

  // Undo removes the new keywords and the new list and restores the selection.
  await note.getByRole('button', { name: 'Rückgängig' }).click()
  await note.getByText('Rückgängig gemacht', { exact: true }).waitFor()
  assert.equal(await listed('Frühjahr'), undefined)
  assert.deepEqual(await ids(picked), [null, null, null])
  await dialog.getByText('3 ausgewählt', { exact: true }).first().waitFor()

  // An existing list: known keywords are neither saved twice nor taken back.
  await add.click()
  await choice.getByRole('textbox', { name: 'Neue Liste' }).fill('Frühjahr')
  await choice.getByRole('button', { name: 'Anlegen' }).click()
  await note.getByText('3 Keywords zu „Frühjahr“ hinzugefügt', { exact: true }).waitFor()
  const first = await ids(picked)
  for (const row of [0, 1, 2, 3]) await pick(row).check()
  const fourth = await name(3)
  await add.click()
  await choice.getByRole('button', { name: /^Frühjahr/ }).click()
  await note
    .getByText('1 Keyword zu „Frühjahr“ hinzugefügt · 3 waren schon in „Frühjahr“', { exact: true })
    .waitFor()
  assert.equal(await listed('Frühjahr'), 4)
  await note.getByRole('button', { name: 'Rückgängig' }).click()
  await note.getByText('Rückgängig gemacht', { exact: true }).waitFor()
  assert.equal(await listed('Frühjahr'), 3)
  assert.deepEqual(await ids([...picked, fourth]), [...first, null])
  // Undo leaves the marks of the keywords that are still in the database.
  await dialog.getByRole('img', { name: 'Schon in der Keyword-Datenbank' }).nth(2).waitFor()

  // The page of a keyword is the second and last level. Back keeps the place.
  await dialog.getByRole('button', { name: 'Auswahl aufheben' }).click()
  await page.setViewportSize({ width: 1440, height: 700 })
  await dialog.getByRole('button', { name: 'Nächste Seite' }).click()
  const inner = await name(0)
  assert.notEqual(inner, picked[0])
  await rows.first().locator('.kw-open:visible').first().click()
  const back = dialog.getByRole('button', { name: 'Zurück' })
  await back.waitFor()
  await page.screenshot({ path: shots + '4-seite-hell.png' })
  assert.equal(await dialog.locator('.kw-rows .kw-open').count(), 0, 'no third level')
  await back.click()
  await dialog.getByRole('heading', { name: /^Position 4–10 · / }).waitFor()
  assert.equal(await name(0), inner)
  await page.setViewportSize({ width: 1440, height: 940 })

  // Escape on any level leads back to the untouched page.
  await rows.first().locator('.kw-open:visible').first().click()
  await back.waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await scrolled(), spot)
  assert.ok(await figure.evaluate((node) => node === document.activeElement))
  // The keyboard alone opens it again.
  await page.keyboard.press('Enter')
  await dialog.waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })

  // "All" says how much it covers and chooses exactly that.
  await card('Top-Keywords')
    .getByRole('button', { name: /^Alle / })
    .click()
  await dialog.getByRole('heading', { name: /^Alle rankenden Keywords · / }).waitFor()
  const loaded = dialog.locator('.kw-loaded')
  const partial = (await loaded.count()) > 0
  if (partial) assert.match((await loaded.textContent()) ?? '', /^\d+ von [\d.]+ geladen$/)
  await pick(0).check()
  await dialog.getByRole('button', { name: partial ? /^Alle \d+ geladenen$/ : /^Alle \d+$/ }).click()
  const total = Number(
    ((await dialog.getByRole('heading').first().textContent()) ?? '').replace(/^.* · /, ''),
  )
  await dialog
    .getByText(total + ' ausgewählt', { exact: true })
    .first()
    .waitFor()
  await dialog.getByRole('searchbox', { name: 'In der Liste suchen' }).fill('gibt es nicht')
  await dialog.getByText('Kein Treffer für diese Suche', { exact: true }).waitFor()
  await dialog.getByRole('searchbox', { name: 'In der Liste suchen' }).fill('')
  // Without a list the keywords only go to the database.
  await add.click()
  await choice.getByRole('button', { name: /^Ohne Liste/ }).click()
  await note.getByText(/in der Keyword-Datenbank gespeichert · 3 waren schon gespeichert$/).waitFor()
  await note.getByRole('button', { name: 'Rückgängig' }).click()
  await note.getByText('Rückgängig gemacht', { exact: true }).waitFor()
  assert.deepEqual(await ids([...picked, fourth]), [...first, null])
  await dialog.getByRole('img', { name: 'Schon in der Keyword-Datenbank' }).nth(2).waitFor()
  await theme(true)
  await page.screenshot({ path: shots + '5-alle-dunkel.png' })
  await accessibility(page)
  await theme(false)
  await accessibility(page)
  await page.keyboard.press('Escape')

  // Every card opens the same window.
  const opens = async (title: string, button: string | RegExp, heading: RegExp) => {
    await card(title).getByRole('button', { name: button }).first().click()
    await dialog.locator('.kw-window').waitFor()
    assert.match((await dialog.getByRole('heading').first().textContent()) ?? '', heading, title)
    await rows.first().waitFor()
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
  }
  await opens('Suchintention', /^Informational/, /^Informational · /)
  await opens('Top-Seiten', /^Alle /, /^Alle Seiten · /)
  await opens('Wettbewerber', /^Alle /, /^Wettbewerber · /)
  await open('&doTab=opportunities')
  await opens('Chancen-Keywords', /^Alle /, /^Chancen-Keywords · /)
  await opens('Zusatzbesuche nach Bereich', /^Platz|^Position|^Seite|^Top/, / · \d+$/)
  await opens('Marke und Themen', 'Marken-Keywords', /^Marken-Keywords · /)
  await open('&doTab=rankings')
  await opens('Schwierigkeit', /^30–49/, /^KD 30–49 · /)
  await opens('Bewegungen', /^Neu/, /^Neu · /)
  await open('&doTab=market')
  await opens('Keyword-Lücke', /^Alle /, /^Keyword-Lücke · /)
  // An address of an earlier list still leads there, closing clears it.
  await open('&doTab=market&doList=gap')
  await dialog.getByRole('heading', { name: /^Keyword-Lücke · / }).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.doesNotMatch(page.url(), /doList/)

  // Competitors lead to the keywords only they rank for.
  await open('&doTab=market')
  await card('Wettbewerber')
    .getByRole('button', { name: /^Alle / })
    .click()
  await dialog.locator('.kw-rows .kw-open').first().click()
  await dialog.getByRole('heading', { name: /^Keyword-Lücke · .+ · \d+$/ }).waitFor()
  await back.click()
  await dialog.getByRole('heading', { name: /^Wettbewerber · / }).waitFor()
  await page.keyboard.press('Escape')

  // A phone: nothing leaves the screen, neither window, bar nor choice.
  await page.setViewportSize({ width: 375, height: 812 })
  await open()
  await verifyLayout(page, 'domain 375')
  assert.ok(((await card('Top-Keywords').locator('tbody').boundingBox())?.height ?? 0) > 100)
  await card('Top-Keywords')
    .getByRole('button', { name: /^Alle / })
    .click()
  await pick(0).check()
  await page.screenshot({ path: shots + '6-handy-hell.png' })
  await add.click()
  await choice.waitFor()
  for (const part of [dialog, choice, dialog.locator('.floating-selection')]) {
    const box = await part.boundingBox()
    assert.ok(box && box.x >= 0 && box.x + box.width <= 375, JSON.stringify(box))
  }
  await theme(true)
  await page.screenshot({ path: shots + '7-handy-liste-dunkel.png' })
  await theme(false)
  await verifyLayout(page, 'keyword window 375')
  await accessibility(page)

  // The keyword database uses the same bar: the list is chosen above it.
  await page.setViewportSize({ width: 1440, height: 940 })
  await page.goto('about:blank')
  await page.goto(site.origin + '/#/datenbank?site=' + site.fixture.a)
  await page.locator('main').getByRole('checkbox', { name: 'Seite auswählen' }).check()
  const bar = page.getByRole('region', { name: 'Auswahl' })
  await bar.getByRole('button', { name: /^(Listen|Zu Liste hinzufügen)$/ }).click()
  const above = page.getByRole('group', { name: /hinzufügen zu$/ })
  await above.getByRole('button', { name: /^Frühjahr/ }).waitFor()
  assert.equal(await above.getByRole('button', { name: /^Ohne Liste/ }).count(), 0)
  await page.screenshot({ path: shots + '10-datenbank-gleiche-leiste-hell.png' })
  await above.getByRole('textbox', { name: 'Neue Liste' }).fill('Sommer')
  await above.getByRole('button', { name: 'Anlegen' }).click()
  await above.waitFor({ state: 'hidden' })
  await page
    .getByRole('navigation', { name: 'Listen, Tags und Status' })
    .getByRole('button', { name: /^Sommer/ })
    .waitFor()
  assert.equal(await listed('Sommer'), 3)

  // A person who may only read sees the same lists without any selection.
  await page.setViewportSize({ width: 1440, height: 940 })
  const reader = await page.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'reader' },
  })
  assert.equal(reader.status(), 200)
  await page.goto('about:blank')
  await open()
  assert.equal(await card('Top-Keywords').getByRole('checkbox').count(), 0)
  await card('Top-Keywords')
    .getByRole('button', { name: /^Alle / })
    .click()
  await rows.first().waitFor()
  assert.equal(await dialog.getByRole('checkbox').count(), 0)
  await page.screenshot({ path: shots + '8-nur-lesen-hell.png' })
  assert.deepEqual(paid, [])
  p.clean()
})
