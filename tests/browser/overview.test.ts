import assert from 'node:assert/strict'
import { test } from 'node:test'
import { googleFixture } from '../google.ts'
import { featureClient, ok } from '../features.ts'
import { overviewFixture } from './overview-fixture.ts'
import { product } from './product.ts'
import { switchLanguage, switchTheme } from './language.ts'

await test('overview offers the eight available tools without examples, links each card to its tool and only reads the selected workspace', async () => {
  const { providers, property, calls } = googleFixture()
  await using p = await product(providers)
  const { site, page, click, visible, screens } = p
  const main = page.getByRole('main')
  const board = main.locator('.ov-board')
  const setup = board.locator('.ov-setup')
  const figure = (name: string) => tile(name).locator('.ov-stat strong').innerText()
  const tile = (name: string) => board.getByRole('region', { name, exact: true })
  const missing = () => setup.locator('li > strong').allTextContents()
  const noPreview = async () => {
    await board.waitFor()
    assert.doesNotMatch(await main.innerText(), /alpenrad\.|21\.480|e-bike kaufen|Audit-Score|radhaus-/)
  }

  await page.route('**/sources/monitoring', (route) => route.fulfill({ status: 503 }), { times: 1 })
  await click('garten.example')
  await visible('Erneut versuchen')
  await noPreview()
  // The reason and the retry sit in the card of the failed source.
  await tile('Besucher').getByRole('button', { name: 'Erneut versuchen' }).waitFor()
  await click('Erneut versuchen')
  await tile('Besucher').waitFor({ state: 'detached' })
  // Nothing measured yet: every area is a first step, named once and without figures.
  assert.equal((await missing()).length, 8)
  assert.equal(await board.locator('.ov-stat').count(), 0)
  assert.equal(await main.getByText(/Beispieldaten|Example data/).count(), 0)
  await switchLanguage(page, 'EN')
  await switchTheme(page, 'dark')
  await setup.getByRole('button', { name: 'Connect visitors' }).waitFor()
  await screens('overview-english-dark')
  await switchTheme(page, 'light')
  await switchLanguage(page, 'DE')

  assert.equal(calls.length, 0)

  const owner = await featureClient(site, 'owner')
  const fill = overviewFixture(site, owner)
  await fill.connect('ga4', '42')
  await page.goto(page.url())
  await noPreview()
  assert.equal(await figure('Besucher'), '16')
  assert.ok((await missing()).includes('Google-Suche'))
  await fill.connect('gsc', property)

  const [phrase] = await fill.keywords([['Rosen schneiden', 2400]], true)
  await fill.position(phrase)
  await fill.competitor()
  await fill.visibility()
  await fill.links()
  await (
    await fill.audit(site.fixture.a)
  )()
  const before = calls.length
  await page.goto(page.url())
  await noPreview()
  assert.equal(await figure('Besucher'), '16')
  assert.equal(await figure('Google-Suche'), '19')
  await tile('Google-Suche').getByRole('button', { name: 'Ø Position' }).click()
  assert.equal(await figure('Google-Suche'), '4,7')
  await tile('Google-Suche').getByText('rosen pflegen').waitFor()
  await tile('Rankings').getByText('Platz 1').waitFor()
  await tile('Keywords').getByText('in einer Liste').waitFor()
  await tile('Wettbewerber').getByText('rosengarten.example · DE').waitFor()
  await tile('KI-Sichtbarkeit').getByText('Assistant A').waitFor()
  await tile('Backlinks').getByText('verein.example').waitFor()
  await screens('overview-connected')
  // Every card leads to the readable address of its tool inside this workspace.
  const destinations = [
    ['Alle Besucherdaten', 'overview/visitors'],
    ['Alle Google-Daten', 'overview/search'],
    ['Alle Rankings', 'rankings'],
    ['Zum Site Audit', 'audit/runs/1'],
    ['Zur Keyword-Datenbank', 'keywords/library'],
    ['Domains und Wettbewerber', 'competitors'],
    ['Zu den Backlinks', 'backlinks'],
  ] as const
  const home = new URL(page.url()).pathname
  assert.match(home, /^\/o\/studio-nord\/w\/[a-z0-9-]+$/)
  for (const [name, path] of destinations) {
    const action = board.getByRole('button', { name, exact: true })
    await action.focus()
    await page.keyboard.press('Enter')
    await page.waitForURL((url) => url.pathname === home + '/' + path)
    await board.waitFor({ state: 'detached' })
    await page.goBack()
    await action.waitFor()
  }
  assert.equal(calls.length, before)
  // The daily visitor report names no AI services, so this tab fetches its own period.
  const fetched = page.waitForResponse(
    (response) =>
      response.url().endsWith('/sources/period') &&
      !!response.request().postData()?.includes('"refresh":true'),
  )
  await board.getByRole('button', { name: 'Alle KI-Daten', exact: true }).click()
  await page.waitForURL((url) => url.pathname === home + '/overview/ai')
  assert.equal((await fetched).status(), 200)
  await visible('Nennen dich KI-Assistenten?')
  await visible('Kommen Besucher über KI?')
  const read = calls.length
  assert.ok(read > before)
  await page.goto(site.origin + '/#/uebersicht?site=' + site.fixture.b)
  await setup.getByText('Besucher', { exact: true }).waitFor()
  assert.doesNotMatch(await board.innerText(), /rosen pflegen|verein\.example|Assistant A|alpenrad/)

  await ok(
    await owner.call('settings/modules', {
      level: 'organization',
      feature: 'backlinks',
      version: 0,
      enabled: false,
    }),
  )
  await p.context.clearCookies()
  await page.goto(site.origin)
  let disabledReads = 0
  page.on('request', (request) => {
    if (request.url().endsWith('/documents/browse') && request.postData()?.includes('"links"'))
      disabledReads++
  })
  await page.getByRole('combobox', { name: 'Testzugang wählen' }).selectOption('reader')
  await click('Demo öffnen')
  await click('garten.example')
  // A reader sees the same cards: no start list, no check to launch.
  await tile('Besucher').waitFor()
  assert.equal(await setup.count(), 0)
  await noPreview()
  assert.equal(await main.getByRole('button', { name: 'Beispiel prüfen' }).count(), 0)
  assert.equal(await tile('Backlinks').count(), 0)
  assert.equal(disabledReads, 0)
  assert.equal(calls.length, read)
  p.clean()
})
