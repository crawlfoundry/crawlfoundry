import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import type { Locator, Page } from 'playwright'
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { installation, openDatabase } from '@crawlfoundry/database'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { getOperation, policy, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { samples } from '@crawlfoundry/worker/sample'
import { local } from '../../tools/local.ts'
import { launch } from './browser.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'
import { analyticsFixture } from '../tracking.ts'
import { featureClient, ok } from '../features.ts'
import { back } from './shell.ts'
import { ConnectResult, SourceState } from '@crawlfoundry/contracts/sources'
import { AuditStats } from '@crawlfoundry/contracts/audit-stats'
import { UrlEvidence } from '@crawlfoundry/contracts/reader'
import { AuditInsights } from '@crawlfoundry/contracts/audit-insights'
import { switchLanguage, switchTheme } from './language.ts'

// An older server falls back to the affected rows. A late copy belongs to its own dialog.
async function checkAuditCopy(page: Page) {
  const exportRoute = '**/audits/*/export?*'
  await page.route(exportRoute, async (route) => {
    const response = await route.fetch()
    await route.fulfill({
      response,
      status: 404,
      contentType: 'application/json',
      json: { error: 'not_found', requestId: randomUUID() },
    })
  })
  await page.evaluate(() => {
    const pending = Promise.withResolvers<void>()
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        finish: pending.resolve,
        writeText(text: string) {
          document.body.dataset.auditCopy = text
          return pending.promise
        },
      },
    })
  })
  const trigger = page.getByRole('button', { name: 'Exportieren', exact: true }).first()
  const dialog = page.getByRole('dialog')
  const copy = dialog.getByRole('button', { name: 'Kopieren', exact: true })
  try {
    await trigger.click()
    await dialog.getByRole('radio', { name: 'Dieser Befund · Seitentitel fehlt' }).check()
    await copy.click()
    await page.waitForFunction(() => document.body.dataset.auditCopy?.includes('/garten/'))
    await page.keyboard.press('Escape')
    await trigger.click()
    await page.evaluate(() => {
      const clipboard = navigator.clipboard as Clipboard & { finish(): void }
      clipboard.finish()
      return new Promise<void>((done) => requestAnimationFrame(() => done()))
    })
    await copy.click()
    await dialog.getByRole('button', { name: 'Kopiert', exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await trigger.click()
    await copy.waitFor()
    await page.keyboard.press('Escape')
  } finally {
    await page.unroute(exportRoute)
    await page.evaluate(() => {
      Reflect.deleteProperty(navigator, 'clipboard')
      delete document.body.dataset.auditCopy
    })
  }
}

// The export dialog names what to export as a choice, then downloads it as CSV.
async function auditCsv(page: Page, choice: string, trigger?: Locator) {
  await (trigger ?? page.getByRole('button', { name: 'Exportieren', exact: true }).first()).click()
  const dialog = page.getByRole('dialog')
  await dialog
    .getByRole('radio', { name: choice.replace(/ (als|as) CSV$| exportieren$/, ''), exact: true })
    .check()
  const file = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Herunterladen', exact: true }).click()
  const download = await file
  const text = await readFile(await download.path(), 'utf8')
  await download.delete()
  return text
}

await test('seven audit views, sample isolation, checked pages, link navigation and comparison', async () => {
  await using t = await local({ web: true })
  const browser = await launch()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => browser.close())
  const context = await browser.newContext({ viewport: { width: 1440, height: 940 } })
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  const errors: string[] = []
  let started = 0
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (req) => {
    const url = new URL(req.url())
    if (!['blob:', 'data:'].includes(url.protocol) && url.origin !== t.origin)
      errors.push('Unexpected request')
    if (req.method() === 'POST' && url.pathname.endsWith('/audits')) started++
  })
  const button = (name: string) => page.getByRole('button', { name, exact: true }).first()
  const click = (name: string) => button(name).click()
  const detail = (name: string) =>
    page
      .getByRole('navigation', { name: 'Bereiche der URL' })
      .getByRole('button', { name, exact: true })
      .click()
  // The trail above a detail leads back to the list it came from.
  const up = (name: string) => back(page, name)
  const tab = async (name: string) => {
    // A detail leaves through the start of its trail.
    const root = page.locator('.trail-crumb').getByText('Site Audit', { exact: true })
    if (await root.isVisible()) await root.click()
    // Tabs without room fold behind the last button of the row.
    const tabs = page.locator('.audit-screen nav.tabs')
    await tabs.getByRole('button').first().waitFor()
    const direct = tabs.getByRole('button', { name, exact: true })
    if (await direct.isVisible()) return direct.click()
    await tabs.locator('.tabs-more').click()
    await page.getByRole('menuitem', { name, exact: true }).click()
  }
  const show = (text: string) =>
    page.getByText(text, { exact: true }).filter({ visible: true }).first().waitFor()
  const sizes = async (label: string) => {
    for (const width of [1440, 1024, 768, 375]) {
      await page.setViewportSize({ width, height: 900 })
      await verifyLayout(page, label + ' ' + width)
    }
    await accessibility(page)
    await page.setViewportSize({ width: 1440, height: 940 })
  }
  const csv = (choice: string) => auditCsv(page, choice)
  const route = t.origin + '/#/audit?site=' + t.fixture.a
  await page.goto(route)
  await click('Demo öffnen')
  // Before the first audit every view shows the same start state over the shape of
  // its content, and no view shows sample data.
  const empty = page.locator('main .empty-state')
  await empty.getByRole('button', { name: 'Beispiel prüfen' }).waitFor()
  await sizes('audit before the first run')
  for (const name of ['Befunde', 'Seiten', 'Strukturierte Daten', 'Links']) {
    await tab(name)
    await empty.getByRole('button', { name: 'Beispiel prüfen' }).waitFor()
    assert.doesNotMatch(await page.locator('main').innerText(), /alpenrad|Beispieldaten/i)
  }
  assert.equal(started, 0)
  await tab('Übersicht')
  async function start(label: string) {
    await click(label)
    const dialog = page.getByRole('dialog')
    await dialog.getByText('Kostenfrei').waitFor()
    await dialog.getByRole('button', { name: 'Prüfung starten' }).click()
    await dialog.waitFor({ state: 'hidden' })
  }
  await start('Beispiel prüfen')
  const runs = '/o/studio-nord/w/garten-example/audit/runs/'
  // A finding opens from its severity and name, in the grouped list or the table.
  const finding = (rule: string) =>
    page.getByRole('button', { name: new RegExp('^(Fehler|Warnung|Hinweis) · ' + rule + '( |$)') })
  // The overview puts the most urgent finding first and opens it in place.
  await page.getByRole('heading', { name: 'Health Score' }).waitFor()
  const clean = page.getByRole('listitem').filter({ hasText: /^Ohne Fehler/ })
  await clean.waitFor()
  assert.match(await clean.innerText(), /^Ohne Fehler\s+67\s%/)
  assert.doesNotMatch(await page.locator('.audit-screen').innerText(), /alpenrad|1\.284|78 von 100/i)
  assert.equal(started, 1)
  const first = page.locator('.af-first')
  await first.getByRole('heading', { name: 'Was zuerst zählt' }).waitFor()
  await first.locator('.af-ranks button').first().waitFor()
  assert.match(await first.locator('.af-ranks button').first().innerText(), /^1\s+Seitentitel fehlt/)
  await first.getByRole('button', { name: '1 Seite ansehen' }).click()
  await page.waitForURL(new RegExp(runs + '1/findings/title_missing$'))
  await show('Im geprüften HTML fehlt ein ausgefülltes title-Element.')
  const rank = (name: string) =>
    page.locator('dt', { hasText: name }).locator('xpath=following-sibling::dd[1]')
  assert.equal(await rank('Priorität').innerText(), 'Rang 1')
  // The findings rank every rule. The table names the rank, the missing title first.
  await tab('Befunde')
  await click('Tabelle')
  const rows = page.getByRole('table').getByRole('row')
  await rows
    .filter({ has: finding('Seitentitel fehlt') })
    .getByRole('cell', { name: 'Rang 1', exact: true })
    .waitFor()
  // The viewport check counts three pages, so it ranks before the single missing description.
  await rows
    .filter({ has: finding('Viewport fehlt') })
    .getByRole('cell', { name: 'Rang 2', exact: true })
    .waitFor()
  await rows
    .filter({ has: finding('Meta-Beschreibung fehlt') })
    .getByRole('cell', { name: 'Rang 3', exact: true })
    .waitFor()
  await sizes('findings table')
  await finding('Seitentitel fehlt').click()
  await show('So beheben')
  // Hiding findings is no longer offered: the detail has no hide button.
  assert.equal(await page.getByRole('button', { name: 'Befund hier ausblenden' }).count(), 0)
  await click('Betroffene URLs anzeigen')
  await page.waitForURL(new RegExp(runs + '1/pages\\?rule=title_missing$'))
  await page.getByRole('heading', { name: 'Betroffene URLs · 1' }).waitFor()
  await sizes('affected URLs')
  await checkAuditCopy(page)
  const affected = await csv('Dieser Befund · Seitentitel fehlt')
  assert.match(affected, /\/garten\//)
  assert.doesNotMatch(affected, /\/kontakt\//)
  await click('Beleg ansehen · /garten/')
  await page.getByRole('heading', { name: '/garten/', level: 1 }).waitFor()
  assert.equal(
    await page.getByRole('navigation', { name: 'Bereiche der URL' }).getByRole('button').count(),
    7,
  )
  await detail('Befunde')
  const add = page.getByRole('button', { name: /Arbeitspaket anlegen · Seitentitel fehlt/ }).first()
  await add.waitFor()
  // Rule set 15 starts a new series, so an older finding needs a new crawl first.
  await page.route('**/audits/*/urls/*', async (route) => {
    const response = await route.fetch()
    const old = UrlEvidence.parse(await response.json())
    await route.fulfill({ response, json: { ...old, run: { ...old.run, ruleVersion: 13 } } })
  })
  await page.reload()
  await detail('Befunde')
  await page.getByRole('button', { name: 'Neuer Vorher-Beleg nötig', exact: true }).first().waitFor()
  assert.equal(await add.count(), 0)
  await page.unroute('**/audits/*/urls/*')
  await page.reload()
  await add.waitFor()
  await detail('Links')
  await show('Kürzester Klickpfad')
  await detail('Bilder und Ressourcen')
  await detail('Änderungen')
  await detail('Technik')
  // The trail leads back to the finding and from there to its explanation.
  await up('Seitentitel fehlt')
  await show('So beheben')
  await tab('Seiten')
  await page.getByRole('button', { name: '1 Ohne Titel' }).click()
  await show('Seite 1 von 1 · 1 URL')
  assert.equal(await page.getByLabel('Prüfmerkmal').inputValue(), 'no_title')
  await sizes('technical inventory')
  await click('Ansicht speichern')
  const saved = page.getByRole('dialog')
  await saved.getByLabel('Name der Ansicht').fill('Meine Titelprüfung')
  await saved.getByRole('button', { name: 'Ansicht speichern' }).click()
  await page.reload()
  await click('Gespeicherte Ansichten')
  await click('Meine Titelprüfung')
  await show('Seite 1 von 1 · 1 URL')
  assert.equal(await page.getByLabel('Prüfmerkmal').inputValue(), 'no_title')
  await click('Gespeicherte Ansichten')
  await click('Ansicht entfernen · Meine Titelprüfung')
  await page.keyboard.press('Escape')
  await page.getByLabel('Prüfmerkmal').selectOption('')
  await show('Seite 1 von 1 · 3 URLs')
  // The page structure groups URLs by directory and filters the list by one.
  await click('Seitenstruktur')
  const structure = page.getByRole('list', { name: 'Seitenstruktur' })
  await structure.getByRole('button', { name: 'kontakt/', exact: true }).waitFor()
  assert.equal(await structure.getByRole('listitem').count(), 3)
  await sizes('page structure')
  await structure.getByRole('button', { name: 'garten/', exact: true }).click()
  await show('Seite 1 von 1 · 1 URL')
  const inFolder = await csv('Gefilterte Seiten als CSV')
  assert.match(inFolder, /\/garten\//)
  assert.doesNotMatch(inFolder, /\/kontakt\//)
  assert.equal(inFolder.trim().split(/\r?\n/).length, 2)
  await click('Verzeichnisfilter entfernen · /garten/')
  await show('Seite 1 von 1 · 3 URLs')
  const urlSearch = page.getByRole('searchbox', { name: 'URL suchen', exact: true })
  await urlSearch.fill('\u200b')
  await show('Gib sichtbare Zeichen ein.')
  await urlSearch.fill('GARTEN')
  await click('Suchen')
  await show('Seite 1 von 1 · 1 URL')
  const list = page.url()
  await click('Beleg ansehen · /garten/')
  await page.getByRole('heading', { name: '/garten/', level: 1 }).waitFor()
  await sizes('URL overview')
  await detail('Links')
  await sizes('URL evidence')
  await up('Seiten')
  await page.waitForURL(list)
  await tab('Strukturierte Daten')
  await page.getByRole('table', { name: 'JSON-LD' }).waitFor()
  await page.getByLabel('Auszeichnung filtern').selectOption('without')
  await show('Seite 1 von 1 · 3 URLs')
  await page.getByLabel('Auszeichnung filtern').selectOption('attention')
  await show('Keine Treffer')
  // An empty filter exports nothing and says so.
  await click('Exportieren')
  const exporting = page.getByRole('dialog')
  await exporting.getByRole('radio', { name: 'Gefilterte Seiten', exact: true }).check()
  await exporting.getByRole('button', { name: 'Herunterladen', exact: true }).click()
  await exporting.getByText('Keine Treffer', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await tab('Links')
  // The link statistics name every count and open the matching links.
  await page.getByRole('button', { name: 'Interne Links 4' }).waitFor()
  await page.getByRole('button', { name: 'nofollow-Links 0' }).waitFor()
  await click('Navigation: 1 Links öffnen')
  await page
    .getByRole('group', { name: 'Linkansicht' })
    .getByRole('button', { name: 'Alle Links', pressed: true })
    .waitFor()
  assert.equal(await page.getByLabel('Platzierung').inputValue(), 'navigation')
  await show('Seite 1 von 1 · 1 Verweis')
  await page.getByRole('table', { name: 'Links' }).getByText('Garden', { exact: true }).waitFor()
  const navigation = await csv('Gefilterte Links als CSV')
  assert.match(navigation, /Garden/)
  assert.doesNotMatch(navigation, /Contact/)
  await page.getByLabel('Platzierung').selectOption('')
  await show('Seite 1 von 1 · 4 Verweise')
  await sizes('link explorer')
  const links = await csv('Interne Links als CSV')
  assert.match(links, /Garden/)
  assert.match(links, /Contact/)
  assert.doesNotMatch(links, /alpenrad/i)
  // The explorer starts from one page and shows its incoming links.
  await page
    .getByRole('group', { name: 'Linkansicht' })
    .getByRole('button', { name: 'Explorer' })
    .click()
  await page
    .getByRole('table', { name: 'Seite wählen' })
    .getByRole('button', { name: '/garten/', exact: true })
    .click()
  const sides = page.getByRole('table', { name: 'Links' })
  await page.getByRole('heading', { name: 'Eingehende Links' }).waitFor()
  await sides
    .first()
    .getByRole('row')
    .filter({ hasText: 'Garden' })
    .getByRole('button', { name: '/ im Link-Explorer öffnen' })
    .waitFor()
  await sides.last().getByRole('cell', { name: 'Home', exact: true }).waitFor()
  await page.getByText('Linkgraph', { exact: true }).click()
  await page.locator('.audit-map').waitFor()
  // One incoming and one outgoing connection of /garten/.
  assert.equal(await page.locator('.audit-map-connection').count(), 2)
  await sizes('link explorer page')
  // Each linked page opens in the explorer in place.
  await sides.first().getByRole('button', { name: '/ im Link-Explorer öffnen' }).click()
  await page.getByRole('region', { name: 'Seite wählen' }).getByText('/', { exact: true }).waitFor()
  await sides.first().getByRole('row').filter({ hasText: 'Contact' }).waitFor()
  await tab('Leistung')
  await show('Für diesen Lauf gibt es keine Leistungsdaten.')
  await sizes('static resources without field metrics')
  assert.equal(await page.locator('.audit-vitals').count(), 0)
  assert.doesNotMatch(await page.locator('.audit-screen').innerText(), /alpenrad|Messwerte pro URL/i)
  // A second crawl compares with the first.
  await tab('Übersicht')
  await start('Erneut prüfen')
  await page
    .getByRole('combobox', { name: /Angezeigter Lauf/ })
    .getByRole('option', { name: /^Lauf 2 / })
    .waitFor({ state: 'attached' })
  await show('±0 zum Vorlauf')
  await click('Desktop')
  await page.locator('.ahc-trend-meta').getByText(/Mobil/).waitFor()
  assert.equal(await page.locator('.ahc-delta-text').count(), 0)
  await click('Mobil')
  await tab('Befunde')
  await finding('Seitentitel fehlt').click()
  await show('Befund im Verlauf')
  const earlier = page.getByRole('button', { name: /Befund vom .* öffnen · 1 von 3 URLs/ })
  await earlier.waitFor()
  await sizes('rule history')
  await earlier.click()
  await page.waitForURL(new RegExp(runs + '1/findings/title_missing$'))
  await show('So beheben')
  await click('Zum neuesten Crawl')
  await page.waitForURL(/\/audit$/)
  await tab('Seiten')
  await click('Beleg ansehen · /garten/')
  await detail('Änderungen')
  await show('Frühere Prüfungen dieser URL')
  await sizes('URL timeline')
  await tab('Crawls')
  const history = page.getByRole('table', { name: 'Crawl-Verlauf' })
  await history.getByRole('button', { name: 'Lauf öffnen' }).nth(1).waitFor()
  assert.equal(
    await page
      .getByRole('table', { name: 'Crawl-Verlauf' })
      .getByRole('button', { name: 'Lauf öffnen' })
      .count(),
    2,
  )
  await sizes('capture history')
  // A run opens as its job with the crawl record and leads back to the history.
  await history.getByRole('button', { name: 'Lauf öffnen' }).last().click()
  await page.waitForURL(/\/jobs\/\d+\?from=history$/)
  await page.getByRole('heading', { name: /^Prüflauf · /, level: 1 }).waitFor()
  await back(page, 'Site Audit')
  await page.waitForURL(/\/audit\/history$/)
  // The comparison puts two runs side by side, all rows or only the changes.
  await tab('Vergleich')
  const figures = page.getByRole('table', { name: 'Kennzahlen beider Läufe' })
  await figures.getByRole('row', { name: 'Health Score 19 19 0' }).waitFor()
  await figures.getByRole('row', { name: 'Gecrawlte Seiten 3 3 0' }).waitFor()
  await sizes('run comparison')
  // Only the most recent run is in the series. The bookmarked earlier run still opens.
  const seriesRoute = '**/audit-stats?part=series'
  await page.route(seriesRoute, async (intercept) => {
    const response = await intercept.fetch()
    const data = AuditStats.parse(await response.json())
    assert.ok(data.part === 'series')
    return intercept.fulfill({ response, json: { ...data, runs: data.runs.slice(0, 1) } })
  })
  await page.goto(t.origin + '/o/studio-nord/w/garten-example/audit/compare/1...2')
  await figures.waitFor()
  await page
    .getByRole('combobox', { name: 'Früherer Lauf' })
    .getByRole('option', { name: /^Nr\. 1, / })
    .first()
    .waitFor({ state: 'attached' })
  // The list may still be on its way when the run it does not hold is open.
  await page.unrouteAll({ behavior: 'wait' })
  // From a finding, the comparison of the latest two runs shows this finding in both.
  await tab('Befunde')
  await finding('Seitentitel fehlt').click()
  await click('Läufe vergleichen')
  await page.waitForURL(/\/audit\/compare\/1\.\.\.2/)
  await show('Dieser Befund in beiden Läufen')
  await tab('Vergleich')
  await click('Linkänderungen')
  await show('Keine Linkänderungen in dieser Auswahl')
  await switchLanguage(page, 'EN')
  await switchTheme(page, 'dark')
  await show('No link changes in this selection')
  await sizes('comparison EN dark')
  await tab('Overview')
  await page.getByRole('heading', { name: 'Health Score' }).waitFor()
  await accessibility(page)
  // An unknown run number never falls back to another run.
  await page.goto(t.origin + runs + '99/findings')
  await show('This destination is unavailable')
  assert.doesNotMatch(await page.locator('main').innerText(), /alpenrad|\/garten\//i)
  // A rolling update may still serve the original inventory without the extended facts.
  const legacy = new Set<string>()
  await page.route('**/audits/*/insights**', async (intercept) => {
    const response = await intercept.fetch()
    const value = AuditInsights.parse(await response.json())
    legacy.add(value.part)
    if (value.part === 'inventory') {
      assert.ok(value.stats)
      const rows = value.rows.map((row) => ({
        ...row,
        facts: row.facts ? { ...row.facts, technical: undefined, content: undefined } : null,
      }))
      return intercept.fulfill({ response, json: { ...value, stats: undefined, rows } })
    }
    if (value.part === 'directories' || value.part === 'runs')
      return intercept.fulfill({
        response,
        status: 400,
        json: { error: 'invalid_request', requestId: randomUUID() },
      })
    return intercept.fulfill({ response })
  })
  await page.goto(t.origin + runs + '2/pages')
  await show('Page 1 of 1 · 3 URLs')
  assert.ok(legacy.has('inventory'))
  assert.match(await page.getByRole('table', { name: 'Pages' }).innerText(), /\/garten\//)
  // Without the extended facts the page counts stay hidden instead of showing zeros.
  assert.equal(await page.getByRole('button', { name: /^\d+ All URLs$/ }).count(), 0)
  await page
    .getByRole('group', { name: 'Page view' })
    .getByRole('button', { name: 'Site structure' })
    .click()
  // The site structure is built from the pages and needs no separate directory analysis.
  await page
    .getByRole('list', { name: 'Site structure' })
    .getByRole('button', { name: 'garten/', exact: true })
    .waitFor()
  const rejected = page.waitForResponse((r) => r.url().includes('part=runs') && r.status() === 400)
  await tab('Crawls')
  await rejected
  await show('View run')
  assert.ok(legacy.has('runs'))
  // Without the run analysis the history falls back to the plain job list.
  assert.equal(
    await page.getByRole('table', { name: 'Jobs' }).getByRole('link', { name: 'View run' }).count(),
    2,
  )
  assert.doesNotMatch(await page.locator('.audit-screen').innerText(), /alpenrad/i)
  assert.equal(started, 2)
  assert.deepEqual(errors, [])
})

await test('captured HTML drives the technical inventory, structured history, directory filters and changed graph', async () => {
  await using t = await local({ worker: false, web: true })
  const { a, owner } = t.fixture
  await using cleanup = new AsyncDisposableStack()
  const admin = new Client({ connectionString: t.urls.migrate })
  await admin.connect()
  cleanup.defer(() => admin.end())
  const worker = await openDatabase({ url: t.urls.worker, role: 'worker', epoch: t.epoch, policy })
  cleanup.defer(() => worker.close())
  await authorizedHttps(t, admin, worker)
  const run = async (changed: boolean) => {
    const sample = samples(undefined, ({ path }) => {
      const pages: Record<string, string> = {
        '/':
          '<html lang="de"><title>Start</title><link rel="canonical" href="/"><meta name="description" content="Start"><meta name="viewport" content="width=device-width"><nav><a href="/news/">News</a></nav><h1>Start</h1>' +
          '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"private-value","offers":{"price":0' +
          (changed ? '' : ',"priceCurrency":"EUR"') +
          '}}</script>' +
          (changed ? '<a href="/shop/">Shop</a>' : '<footer><a href="/shop/">Shop</a></footer>'),
        '/news/':
          '<html lang="de"><title>News</title><link rel="canonical" href="/shop/"><link rel="alternate" href="/news/" hreflang="de"><h1>News</h1><main><p>Unveröffentlichter Prüfbericht für morgen.</p><img src="photo.png" loading="lazy"></main>' +
          '<script type="application/ld+json">{"@type":"' +
          (changed ? 'Article' : 'WebPage') +
          '","name":"private-value"}</script>' +
          '<a href="/shop/"' +
          (changed ? ' rel="nofollow"' : '') +
          '>' +
          (changed ? 'Angebote' : 'Zum Shop') +
          '</a>',
        '/shop/':
          '<html lang="en"><title>Shop</title><h1>Shop</h1><script type="application/ld+json">{bad}</script><a href="/gone/">Archive</a><a href="/jump/">Updates</a>',
      }
      const final = path === '/jump/' ? '/news/' : path
      return Promise.resolve({
        ok: true,
        path: final,
        html: pages[final] ?? '',
        status: pages[final] ? 200 : 404,
        redirects: path === final ? 0 : 1,
      })
    })
    const { operationId } = await startAudit(t.db, owner, a, randomUUID(), {
      mode: 'http',
      pageLimit: 25,
    })
    await processAudit(worker, sample, operationId)
    const result = await getOperation(t.db, owner, a, operationId)
    assert.ok(result.auditId)
    return result.auditId
  }
  const before = await run(false)
  const after = await run(true)
  const browser = await launch()
  cleanup.defer(() => browser.close())
  const context = await browser.newContext({ viewport: { width: 1440, height: 940 } })
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (req) => {
    const url = new URL(req.url())
    if (!['blob:', 'data:'].includes(url.protocol) && url.origin !== t.origin)
      errors.push('unexpected external request')
  })
  const click = (name: string) => page.getByRole('button', { name, exact: true }).first().click()
  const detail = (name: string) =>
    page
      .getByRole('navigation', { name: 'Bereiche der URL' })
      .getByRole('button', { name, exact: true })
      .click()
  // The trail above a detail leads back to the list it came from.
  const up = (name: string) => back(page, name)
  const tab = async (name: string) => {
    // A detail leaves through the start of its trail.
    const root = page.locator('.trail-crumb').getByText('Site Audit', { exact: true })
    if (await root.isVisible()) await root.click()
    // Tabs without room fold behind the last button of the row.
    const tabs = page.locator('.audit-screen nav.tabs')
    await tabs.getByRole('button').first().waitFor()
    const direct = tabs.getByRole('button', { name, exact: true })
    if (await direct.isVisible()) return direct.click()
    await tabs.locator('.tabs-more').click()
    await page.getByRole('menuitem', { name, exact: true }).click()
  }
  const show = (label: string) =>
    page.getByText(label, { exact: true }).filter({ visible: true }).first().waitFor()
  const inspect = async (label: string) => {
    assert.doesNotMatch(
      await page.locator('.audit-screen').innerText(),
      /private-value|Unveröffentlicht|alpenrad/i,
    )
    for (const width of [1440, 1024, 768, 375]) {
      await page.setViewportSize({ width, height: 900 })
      await verifyLayout(page, label + ' ' + width)
      if (width === 1440 || width === 375) await accessibility(page)
    }
    await page.setViewportSize({ width: 1440, height: 940 })
  }
  const route = t.origin + '/#/audit?site=' + a + '&report=' + after
  await page.goto(route + '&ansicht=urls&auditLens=technical')
  await click('Demo öffnen')
  await show('Seite 1 von 1 · 4 URLs')
  await inspect('technical evidence')
  await page.getByLabel('Prüfmerkmal').selectOption('different_canonical')
  await show('Seite 1 von 1 · 1 URL')
  await click('Beleg ansehen · /news/')
  await inspect('URL summary')
  await detail('Schema')
  await show('Article')
  await detail('Änderungen')
  await show('WebPage')
  await detail('Technik')
  await show('Andere interne URL')
  await inspect('detailed URL evidence')
  await click('Canonical-Ziel im Inventar suchen · /shop/')
  await show('Seite 1 von 1 · 1 URL')
  await click('Beleg ansehen · /shop/')
  await detail('Links')
  await show('Kürzester Klickpfad')
  await tab('Strukturierte Daten')
  await page.getByLabel('Auszeichnung filtern').selectOption('attention')
  await show('Seite 1 von 1 · 2 URLs')
  await inspect('invalid markup')
  await page.getByLabel('Auszeichnung filtern').selectOption('fields')
  await show('Seite 1 von 1 · 1 URL')
  const profileCsv = await auditCsv(page, 'Gefilterte Seiten als CSV')
  assert.match(profileCsv, /Product\.offers\.priceCurrency × 1/)
  assert.doesNotMatch(profileCsv, /private-value|\/news\/|\/shop\//)
  const fieldPage = page.url()
  await click('Beleg ansehen · /')
  await show('Product.offers.priceCurrency')
  await show('Gib beim Preis eine gültige Währung an, etwa EUR.')
  await inspect('product field advice')
  await detail('Änderungen')
  await page
    .locator('.audit-timeline tbody')
    .getByText(/0\s*→\s*1/)
    .first()
    .waitFor()
  await up('Strukturierte Daten')
  await page.waitForURL(fieldPage)
  await show('Seite 1 von 1 · 1 URL')
  // The broken JSON-LD finding lists its affected URLs with the measured value.
  const finding = (rule: string) =>
    page.getByRole('button', { name: new RegExp('^(Fehler|Warnung|Hinweis) · ' + rule + '( |$)') })
  await tab('Befunde')
  await finding('Fehlerhaftes JSON-LD').click()
  const affected = page.getByRole('table', { name: 'Betroffene URLs' })
  await affected.getByRole('columnheader', { name: 'Ungültige JSON-LD-Blöcke' }).waitFor()
  const shop = affected
    .getByRole('row')
    .filter({ has: page.getByRole('button', { name: 'Beleg ansehen · /shop/' }) })
  await shop.getByRole('cell', { name: '1', exact: true }).waitFor()
  await affected.getByLabel('Auswählen · /shop/').check()
  await show('1 ausgewählt')
  const scoped = await auditCsv(
    page,
    'Auswahl exportieren',
    page.getByRole('button', { name: 'Exportieren' }).last(),
  )
  assert.match(scoped, /Fehlerhaftes JSON-LD/)
  assert.match(scoped, /\/shop\//)
  assert.doesNotMatch(scoped, /private-value|\/news\//)
  await page.getByText('Übersprungene Blöcke bleiben ungeprüft.', { exact: false }).first().waitFor()
  await show('Befund im Verlauf')
  await inspect('JSON-LD finding')
  // The link statistics filter all links by their state.
  await tab('Links')
  const view = (name: string) =>
    page.getByRole('group', { name: 'Linkansicht' }).getByRole('button', { name, exact: true }).click()
  await view('Alle Links')
  await page.getByRole('button', { name: '2 Anderes Canonical' }).click()
  await show('Seite 1 von 1 · 2 Verweise')
  await inspect('canonical targets')
  const exported = await auditCsv(page, 'Gefilterte Links als CSV')
  assert.equal(exported.trim().split(/\r?\n/).length, 3)
  assert.match(exported, /Internes Canonical-Ziel/)
  assert.match(exported, /Andere interne URL/)
  assert.match(exported, /\/shop\//)
  assert.match(exported, /\/jump\//)
  assert.doesNotMatch(exported, /private-value|Unveröffentlicht|Angebote|\/gone\//)
  await page.getByRole('button', { name: '1 nofollow' }).click()
  await show('Seite 1 von 1 · 1 Verweis')
  await page
    .getByRole('table', { name: 'Links' })
    .getByText('Angebote', { exact: true })
    .first()
    .waitFor()
  await page.getByRole('button', { name: /^\d+ Interne Links$/ }).click()
  await show('Seite 1 von 1 · 5 Verweise')
  // The explorer shows the page's graph with broken and redirecting targets.
  await view('Explorer')
  await page
    .getByRole('table', { name: 'Seite wählen' })
    .getByRole('button', { name: '/shop/', exact: true })
    .click()
  await page.getByText('Linkgraph', { exact: true }).click()
  await show('Fehlerziel')
  await show('Enthält Weiterleitung')
  await inspect('link graph')
  await view('Struktur')
  await page.getByRole('table', { name: 'Bereiche nach Klicks von der Startseite' }).waitFor()
  await inspect('structure')
  const group = page.getByRole('combobox', { name: 'Seiten finden' })
  await group.selectOption('all')
  await show('Seite 1 von 1 · 4 URLs')
  await inspect('click depth')
  await group.selectOption('two')
  await show('Seite 1 von 1 · 1 URL')
  const depth = page.url()
  await click('Beleg ansehen · /gone/')
  await detail('Links')
  await show('Kürzester Klickpfad')
  await up('Struktur')
  await page.waitForURL(depth)
  await show('Seite 1 von 1 · 1 URL')
  await group.selectOption('all')
  await show('Seite 1 von 1 · 4 URLs')
  // The overview splits the checked URLs by HTTP status and opens the failed one.
  await page.goto(route)
  const httpMix = page
    .getByRole('heading', { name: 'HTTP-Status der geprüften URLs' })
    .locator('xpath=following-sibling::ul[1]')
  await httpMix.waitFor()
  assert.match(
    await httpMix.innerText(),
    /2xx · erreichbar\s*75\s%\s*3\s*3xx · Weiterleitung\s*0\s%\s*0\s*4xx · Clientfehler\s*25\s%\s*1\s*5xx · Serverfehler\s*0\s%\s*0/,
  )
  assert.equal(await httpMix.getByRole('button').count(), 1)
  await inspect('HTTP status mix')
  await httpMix.getByRole('button', { name: '4xx · Clientfehler: 1 Seiten öffnen' }).click()
  await page.waitForURL(/\/runs\/2\/pages\?.*http_4xx/)
  await show('Seite 1 von 1 · 1 URL')
  assert.equal(await page.getByLabel('Prüfmerkmal').inputValue(), 'http_4xx')
  const failed = page.url()
  await click('Beleg ansehen · /gone/')
  await up('Seiten')
  await page.waitForURL(failed)
  await show('Seite 1 von 1 · 1 URL')
  await tab('Übersicht')
  await httpMix.waitFor()
  // The history compares the structured data of two runs.
  await page.goto(route + '&ansicht=history&entry=' + before)
  const trend = page.locator('.audit-markup-trend')
  await trend.locator('summary').waitFor()
  await page.waitForURL(/\/runs\/2\/history\?entry=1$/)
  assert.equal(await trend.locator('table').count(), 0)
  await trend.locator('summary').click()
  await trend.getByText('Veränderung', { exact: true }).first().waitFor()
  await trend
    .getByText(/Prozentpunkte/)
    .first()
    .waitFor()
  assert.match(await trend.innerText(), /Vorher · .+[\s\S]*Nachher · /)
  assert.doesNotMatch(await trend.innerText(), /Quelle, Seitenauswahl|kein JSON-LD gemessen/)
  await inspect('structured data comparison')
  await trend
    .getByRole('button', { name: /^Prüfbedarf · Nachher · / })
    .first()
    .click()
  await page.waitForURL(/\/runs\/2\/data\?.*filter=attention/)
  await show('Seite 1 von 1 · 2 URLs')
  // Link changes between the two runs, filtered to the changed link.
  await page.goBack()
  await page
    .getByRole('group', { name: 'Vergleichsansicht' })
    .getByRole('button', { name: 'Linkänderungen' })
    .click()
  const changes = page.getByRole('table', { name: 'Linkänderungen' })
  await changes.getByText('Angebote', { exact: true }).filter({ visible: true }).first().waitFor()
  await changes.getByText('Zum Shop', { exact: true }).filter({ visible: true }).first().waitFor()
  await changes.getByText('nofollow', { exact: true }).filter({ visible: true }).first().waitFor()
  assert.equal(await changes.locator('tbody tr').count(), 3)
  await inspect('link changes')
  await page
    .getByRole('button', { name: /Geändert\s*1/ })
    .first()
    .click()
  await page.waitForURL(/filter=changed/)
  await changes.locator('tbody tr').nth(1).waitFor({ state: 'detached' })
  await changes.getByText('Angebote', { exact: true }).filter({ visible: true }).first().waitFor()
  assert.equal(await changes.locator('tbody tr').count(), 1)
  await switchLanguage(page, 'EN')
  await switchTheme(page, 'dark')
  await show('Link changes')
  await inspect('link changes EN dark')
  // Without the fetch service its notice replaces the start, below the row of the head.
  await installation.heartbeat(worker, false)
  await page.goto(page.url())
  await page.locator('.page-notes').getByText('HTTPS lab unavailable', { exact: true }).waitFor()
  await inspect('unavailable crawl')
  assert.deepEqual(errors, [])
})

await test('field metrics use the connected website and stored period without triggering traffic sync or mixing sample data', async () => {
  const { providers, calls } = analyticsFixture()
  await using p = await product(providers)
  const { site, page, click, visible } = p
  const owner = await featureClient(site, 'owner')
  const result = ConnectResult.parse(
    await ok(
      await owner.call('sources/connect', {
        request: randomUUID(),
        input: { provider: 'tracking' },
      }),
    ),
  )
  assert.ok(
    result.ok &&
      result.state.source?.snapshot?.kind === 'traffic' &&
      result.state.source.snapshot.vitals,
  )
  const count = calls.length
  await page.goto(site.origin + '/#/audit?site=' + site.fixture.a + '&ansicht=leistung')
  await visible('1,32 s')
  await visible('115 ms')
  await visible('0,02')
  await visible('0,93 s')
  await visible('410 ms')
  const audit = page.locator('.audit-screen')
  const values = audit.locator('.audit-vitals')
  assert.equal(await values.getByText('Gut', { exact: true }).count(), 5)
  const details = audit.locator('.vv-detail')
  // Every metric names its own sample size once it is selected.
  for (const [metric, sample] of [
    ['INP', 7],
    ['CLS', 12],
    ['FCP', 15],
    ['TTFB', 17],
    ['LCP', 18],
  ] as const) {
    await values.getByRole('button', { name: new RegExp('^' + metric) }).click()
    await details.getByText(new RegExp('· ' + sample + ' Messungen$')).waitFor()
  }
  await details.getByText('LCP · Laden', { exact: true }).waitFor()
  // The daily values are read day by day with the keyboard. A day without enough
  // measurements says so instead of showing a value.
  const day = details.getByRole('slider', { name: 'LCP je Tag · P75' })
  await day.focus()
  await page.keyboard.press('Home')
  assert.match((await day.getAttribute('aria-valuetext')) ?? '', /· 1,2 s$/)
  await page.keyboard.press('ArrowRight')
  assert.match((await day.getAttribute('aria-valuetext')) ?? '', /· Nicht messbar$/)
  await page.keyboard.press('End')
  assert.doesNotMatch(
    await audit.innerText(),
    /alpenrad|Beispielmessungen|Ressourcen im HTML|nicht gemessen/i,
  )
  async function inspect(label: string) {
    for (const width of [1440, 1024, 768, 375]) {
      await page.setViewportSize({ width, height: 900 })
      await verifyLayout(page, label + ' ' + width)
      if (width === 1440 || width === 375) await accessibility(page)
    }
    await page.setViewportSize({ width: 1440, height: 940 })
  }
  await inspect('field measurements')
  await values.getByRole('button', { name: /CLS/ }).click()
  await click('Geräte')
  const desktop = details.locator('tbody tr').filter({ hasText: 'Desktop' })
  await desktop.getByText('0', { exact: true }).waitFor()
  await details
    .locator('tbody tr')
    .filter({ hasText: 'Smartphone' })
    .getByText('0,02', { exact: true })
    .waitFor()
  await inspect('device measurements')
  await values.getByRole('button', { name: /TTFB/ }).click()
  await desktop.getByText('290 ms', { exact: true }).waitFor()
  await switchLanguage(page, 'EN')
  await switchTheme(page, 'dark')
  await visible('1.32 s')
  await visible('0.02')
  await details.getByText('TTFB · First byte', { exact: true }).waitFor()
  await click('Daily trend')
  await inspect('field measurements EN dark')
  await page.route('**/sources/monitoring**', async (intercept) => {
    const response = await intercept.fetch()
    const old = SourceState.parse(await response.json())
    assert.ok(old.source?.snapshot?.kind === 'traffic' && old.source.snapshot.vitals)
    const { lcp, inp, cls, count } = old.source.snapshot.vitals
    old.source.snapshot.vitals = { lcp, inp, cls, count }
    return intercept.fulfill({ response, json: old })
  })
  await page.goto(page.url())
  await visible(
    'This saved report only contains site-wide values. Daily trends, devices and sample sizes by metric are unavailable.',
  )
  assert.equal(await values.getByText('Good', { exact: true }).count(), 3)
  assert.equal(await details.count(), 0)
  assert.equal(await values.getByText('410 ms', { exact: true }).count(), 0)
  assert.equal(calls.length, count)
  p.clean()
})

await test('URL performance requests only a matching tracked path and never substitutes the whole site', async () => {
  const { providers, calls } = analyticsFixture()
  const send = providers.trackingSend
  assert.ok(send)
  const filters: string[] = []
  await using p = await product({
    ...providers,
    trackingSend: async (input) => {
      const text = await send(input)
      const filter = new URL(input.url).searchParams.get('path')
      if (!filter) return text
      filters.push(filter)
      return text.replaceAll('"p75":1320', '"p75":2840')
    },
  })
  const { site, page, click, visible } = p
  const { a, owner } = site.fixture
  await using cleanup = new AsyncDisposableStack()
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  cleanup.defer(() => admin.end())
  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  cleanup.defer(() => worker.close())
  await authorizedHttps(site, admin, worker)
  const actor = await featureClient(site, 'owner')
  const result = ConnectResult.parse(
    await ok(
      await actor.call('sources/connect', { request: randomUUID(), input: { provider: 'tracking' } }),
    ),
  )
  assert.ok(result.ok && result.state.source?.snapshot?.kind === 'traffic')
  const before = calls.length
  const { operationId } = await startAudit(site.db, owner, a, randomUUID(), {
    mode: 'http',
    pageLimit: 25,
  })
  await processAudit(
    worker,
    samples(undefined, ({ path }) =>
      Promise.resolve({
        ok: true,
        path,
        status: 200,
        redirects: 0,
        html:
          '<html lang="de"><title>Observe</title><h1>Title</h1>' +
          (path === '/' ? '<a href="/see">See</a><a href="/seen">Seen</a>' : ''),
      }),
    ),
    operationId,
  )
  const { auditId } = await getOperation(site.db, owner, a, operationId)
  assert.ok(auditId)
  const route = site.origin + '/#/audit?site=' + a + '&ansicht=urls&report=' + auditId
  await page.goto(route)
  const open = async (path: string) => {
    await click('Beleg ansehen · ' + path)
    await page
      .getByRole('navigation', { name: 'Bereiche der URL' })
      .getByRole('button', { name: 'Bilder und Ressourcen', exact: true })
      .click()
  }
  await page.getByRole('button', { name: 'Beleg ansehen · /see', exact: true }).waitFor()
  const inventory = Object.fromEntries(new URLSearchParams(page.url().split('?')[1]))
  await open('/see')
  const trigger = page.getByRole('button', { name: 'Seitenwerte abrufen' })
  await trigger.waitFor()
  assert.equal(calls.length, before)
  assert.equal(await page.locator('.vv-detail').count(), 0)
  await trigger.click()
  await visible('Ladezeit bei echten Besuchern · /see')
  await page.locator('.vv-detail .vv-context').getByText('2,84 s', { exact: true }).waitFor()
  assert.ok(filters.length > 0 && filters.every((path) => path === 'eq./see'))
  const loaded = calls.length
  await accessibility(page)
  // The trail above the page leads back to the page list it came from.
  await back(page, 'Seiten')
  await page.getByRole('button', { name: 'Beleg ansehen · /seen', exact: true }).waitFor()
  assert.deepEqual(Object.fromEntries(new URLSearchParams(page.url().split('?')[1])), inventory)
  const response = page.waitForResponse((item) => item.url().endsWith('/sources/monitoring'))
  await open('/seen')
  assert.equal((await response).status(), 200)
  await page
    .getByRole('navigation', { name: 'Bereiche der URL' })
    .locator('[aria-current="page"]', { hasText: 'Bilder und Ressourcen' })
    .waitFor()
  assert.equal(await trigger.count(), 0)
  assert.equal(await page.locator('.vv-summary').count(), 0)
  assert.equal(await page.locator('.vv-detail').count(), 0)
  assert.equal(calls.length, loaded)
  assert.doesNotMatch(page.url(), /see|%2Fsee/i)
  await page.goto(site.origin + '/#/audit?site=' + a + '&ansicht=leistung&report=' + auditId)
  await visible('Performance nach URL-Gruppe')
  await click('URL-Muster')
  await page.getByRole('button', { name: 'URL-Muster', exact: true, pressed: true }).waitFor()
  await page.getByRole('button', { name: '/see', exact: true }).click()
  await page.getByRole('button', { name: '/see', exact: true, pressed: true }).waitFor()
  await page.getByText('2,84 s', { exact: true }).first().waitFor()
  assert.equal(await page.getByRole('button', { name: 'Seitenwerte abrufen · /see' }).count(), 0)
  await accessibility(page)
  assert.equal(calls.length, loaded)
  assert.doesNotMatch(page.url(), /see|%2Fsee/i)
  p.clean()
})
