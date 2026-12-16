import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { chromium, type Page } from 'playwright'
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { openDatabase } from '@crawlfoundry/database'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { getOperation, policy, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { samples } from '@crawlfoundry/worker/sample'
import { local } from '../../tools/local.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'
import { analyticsFixture } from '../tracking.ts'
import { featureClient, ok } from '../features.ts'
import { ConnectResult, SourceState } from '@crawlfoundry/contracts/sources'
import { AuditInsights } from '@crawlfoundry/contracts/audit-insights'

async function auditCsv(page: Page, choice: string) {
  await page.getByRole('button', { name: 'Exportieren', exact: true }).first().click()
  const file = page.waitForEvent('download')
  await page.getByRole('dialog').getByRole('button', { name: choice, exact: true }).click()
  const download = await file
  const text = await readFile(await download.path(), 'utf8')
  await download.delete()
  return text
}

await test('seven audit views, sample isolation, checked pages, link navigation and comparison', async () => {
  await using t = await local({ web: true })
  const browser = await chromium.launch()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => browser.close())
  const context = await browser.newContext({ viewport: { width: 1440, height: 940 } })
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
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
  const tab = async (name: string) => {
    const root = page.locator('.audit-crumb-root')
    if (await root.isVisible()) await root.click()
    await page.locator('.audit-screen > nav').getByRole('button', { name, exact: true }).click()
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
  await show('Beispieldaten · alpenrad.de')
  const grid = page.locator('.audit-grid')
  await grid.waitFor()
  assert.equal(await page.locator('.audit-screen > nav button').count(), 7)
  assert.equal(await grid.locator('tbody tr').count(), 5)
  await sizes('sample audit')
  await tab('Befunde')
  await page
    .getByRole('button', { name: /Fehler\s+3/ })
    .first()
    .click()
  assert.equal(await page.locator('.audit-groups tbody tr').count(), 3)
  await page.locator('.audit-groups tbody tr').first().getByRole('button').first().click()
  await show('Warum wichtig')
  await show('So beheben')
  assert.equal(await page.getByRole('button', { name: /Arbeitspaket anlegen/ }).count(), 0)
  await tab('Seiten')
  await click('Beleg ansehen · /e-bikes/')
  await show('Befunde auf dieser Seite · 3')
  await sizes('sample URL overview')
  await detail('Leistung')
  await page.locator('.audit-facts').getByText(/\/100/).waitFor()
  await click('Zurück zur URL-Liste')
  await tab('Leistung')
  await show('Messwerte pro URL')
  await tab('Strukturierte Daten')
  await show('Fehlende Produkt-Auszeichnung')
  await tab('Links')
  await show('Interne Links')
  await tab('Crawls')
  await show('Beispielverlauf')
  const sample = await csv('Seiten als CSV')
  assert.match(sample, /alpenrad\.de/)
  assert.equal(sample.trimEnd().split('\r\n').length, 13)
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
  await page.locator('.audit-receipt > summary').click()
  await page.getByRole('heading', { name: 'Seitentitel fehlt' }).waitFor()
  const first = await page.locator('code').first().innerText()
  await grid.getByText('67%', { exact: true }).waitFor()
  await grid.getByRole('button', { name: 'Zuerst prüfen · Seitentitel fehlt' }).click()
  await show('Im geprüften HTML fehlt ein ausgefülltes title-Element.')
  assert.doesNotMatch(await page.locator('.audit-screen').innerText(), /alpenrad|1\.284|78 von 100/i)
  assert.equal(started, 1)
  await tab('Befunde')
  const titleGroup = page.locator('.audit-groups tbody tr').filter({ hasText: 'Seitentitel fehlt' })
  await titleGroup.getByText('Rang 1', { exact: true }).waitFor()
  await page
    .locator('.audit-groups tbody tr')
    .filter({ hasText: 'Meta-Beschreibung fehlt' })
    .getByText('Rang 2', { exact: true })
    .waitFor()
  await titleGroup.getByRole('button').first().click()
  await show('Im geprüften HTML fehlt ein ausgefülltes title-Element.')
  await click('Befund hier ausblenden')
  await click('Befunde · Zurück zu den Befunden')
  await show('Ausgeblendete einblenden (1)')
  assert.equal(await titleGroup.count(), 0)
  await click('Ausgeblendete einblenden (1)')
  await titleGroup.getByRole('button').first().click()
  await click('Befund wieder anzeigen')
  await click('Betroffene URLs anzeigen')
  await show('Betroffene URLs · 1')
  await sizes('affected URLs')
  const affected = await csv('Betroffene URLs exportieren')
  assert.match(affected, /\/garten\//)
  assert.doesNotMatch(affected, /\/kontakt\//)
  await click('Beleg ansehen · /garten/')
  await show('Wichtigste Angaben')
  assert.equal(
    await page.getByRole('navigation', { name: 'Bereiche der URL' }).getByRole('button').count(),
    7,
  )
  await detail('Befunde')
  await page.getByRole('button', { name: /Arbeitspaket anlegen · Seitentitel fehlt/ }).waitFor()
  await detail('Links')
  await show('Kürzester Klickpfad')
  await detail('Inhalt')
  await show('Text und Gliederung')
  await show('Sprache und Zielregion')
  await detail('Leistung')
  await show('Bilder und Ressourcen')
  await detail('Verlauf')
  await show('Für diese URL liegt noch kein vergleichbarer früherer Crawl vor.')
  await click('Zurück zu den betroffenen URLs')
  await show('Betroffene URLs · 1')
  await click('Zurück zum Befund')
  await show('So beheben')
  await tab('Seiten')
  await click('Inhalt')
  await click('Passende Seiten zeigen · Ohne Titel · 1')
  await show('Seite 1 von 1 · 1 URL')
  assert.equal(await page.getByLabel('Prüfmerkmal').inputValue(), 'no_title')
  assert.equal(await page.locator('.audit-inventory-stats button').count(), 0)
  await click('Technik')
  await page.getByLabel('Prüfmerkmal').selectOption('no_title')
  await show('Seite 1 von 1 · 1 URL')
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
  await click('Verzeichnisse')
  await show('Seite 1 von 1 · 3 Verzeichnisse')
  await sizes('directories')
  await click('/garten/')
  await show('Seite 1 von 1 · 1 URL')
  const inFolder = await csv('Gefilterte Seiten als CSV')
  assert.match(inFolder, /\/garten\//)
  assert.doesNotMatch(inFolder, /\/kontakt\//)
  assert.equal(inFolder.trim().split(/\r?\n/).length, 2)
  await click('Verzeichnisfilter entfernen · /garten/')
  await show('Seite 1 von 1 · 3 URLs')
  await click('Inhalt')
  await show('Sprachangabe')
  await page.getByRole('searchbox', { name: 'URL durchsuchen' }).fill('GARTEN')
  await click('Suchen')
  await show('Seite 1 von 1 · 1 URL')
  const list = page.url()
  await click('Beleg ansehen · /garten/')
  await show('Wichtigste Angaben')
  await sizes('URL overview')
  await detail('Links')
  await show('Andere Quellseiten')
  await sizes('URL evidence')
  await click('Zurück zur URL-Liste')
  await page.waitForURL(list)
  await tab('Strukturierte Daten')
  await show('JSON-LD')
  await page.getByLabel('Auszeichnung filtern').selectOption('without')
  await show('Seite 1 von 1 · 3 URLs')
  await page.getByLabel('Auszeichnung filtern').selectOption('attention')
  await show('Keine Treffer')
  await click('Exportieren')
  await click('Gefilterte Seiten als CSV')
  await page.getByRole('dialog').getByText('Keine Treffer', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await tab('Links')
  await show('Seite 1 von 1 · 4 Verweise')
  await click('Linkgraph')
  await page.locator('.audit-map').waitFor()
  assert.equal(await page.locator('.audit-map-connection').count(), 4)
  await click('Linkgraph vergrößern')
  await sizes('zoomed link graph')
  await click('Zoom zurücksetzen · 125%')
  await page.getByRole('button', { name: 'Ziel /garten/ · 1 Verweis', exact: true }).click()
  await show('Alle URLs anzeigen')
  await click('Alle URLs anzeigen')
  await click('Tabelle')
  await page.getByLabel('Platzierung').selectOption('navigation')
  await show('Garden')
  await click('Eingehende Links zu /garten/')
  await show('Alle URLs anzeigen')
  await page.getByLabel('Platzierung').selectOption('')
  await click('Ausgehende Links')
  await page
    .locator('.audit-links tbody')
    .getByText('Home', { exact: true })
    .filter({ visible: true })
    .first()
    .waitFor()
  await sizes('link explorer')
  const outgoing = await csv('Gefilterte Links als CSV')
  assert.match(outgoing, /Home/)
  assert.doesNotMatch(outgoing, /Garden|Contact/)
  assert.equal(outgoing.trim().split(/\r?\n/).length, 2)
  const links = await csv('Interne Links als CSV')
  assert.match(links, /Garden/)
  assert.match(links, /Contact/)
  assert.ok(links.includes(first))
  assert.doesNotMatch(links, /alpenrad/i)
  await tab('Leistung')
  await show('Noch keine Messwerte')
  await show('Ressourcen im HTML')
  await sizes('static resources without field metrics')
  assert.equal(await page.locator('.audit-vitals').count(), 0)
  assert.doesNotMatch(await page.locator('.audit-screen').innerText(), /alpenrad|Messwerte pro URL/i)
  await tab('Übersicht')
  await start('Erneut prüfen')
  await page.waitForFunction((old) => {
    const code = document.querySelector('code')
    return !!code && code.textContent !== old
  }, first)
  await page.locator('.audit-top').getByText('Zum Vorlauf', { exact: true }).waitFor()
  assert.equal(await page.locator('.audit-top .audit-delta').count(), 2)
  await grid
    .getByRole('button', { name: /Seiten ohne Fehler im Vergleich zum .* von 67 % auf 67 %/ })
    .click()
  await page.locator('.audit-comparison').waitFor()
  await tab('Befunde')
  await titleGroup.getByRole('button').first().click()
  await show('Befund im Verlauf')
  const earlier = page
    .locator('.audit-rule-trend')
    .getByRole('button', { name: /Befund vom .* · 1 von 3 URLs/ })
  await earlier.waitFor()
  await sizes('rule history')
  await earlier.click()
  await page.waitForURL(new RegExp(first))
  await show('So beheben')
  await click('Zum neuesten Crawl')
  await tab('Seiten')
  await click('Beleg ansehen · /garten/')
  await detail('Verlauf')
  await show('Frühere Prüfungen dieser URL')
  await sizes('URL timeline')
  await tab('Crawls')
  await page.locator('.audit-runs .audit-run-id').first().waitFor()
  await show('Dauer')
  await sizes('capture history')
  await click('Lauf öffnen')
  await show('Laufdetails')
  await show('Bis zum Ergebnis')
  await click('Zurück zu den Prüfläufen')
  await click('Läufe vergleichen')
  await show('Veränderte und bestehende Befunde')
  await page.locator('.audit-comparison tbody tr').first().waitFor()
  await page.getByLabel('Prüfregel auswählen').selectOption('description_missing')
  await show('Meta-Beschreibung fehlt')
  await click('Linkänderungen')
  await show('Keine Linkänderungen in dieser Auswahl')
  await click('Befunde vergleichen')
  await show('Meta-Beschreibung fehlt')
  await click('Sprache wechseln · EN')
  await click('Dark theme')
  await show('Changed and existing findings')
  await sizes('comparison EN dark')
  await tab('Overview')
  await grid.waitFor()
  await accessibility(page)
  await page.goto(route + '&report=invalid')
  await page.locator('.audit-screen .notice').waitFor()
  assert.doesNotMatch(await page.locator('.audit-screen').innerText(), /alpenrad|\/garten\//i)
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
        facts: row.facts
          ? {
              ...row.facts,
              technical: undefined,
              content: undefined,
            }
          : null,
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
  await page.goto(route + '&ansicht=urls&auditLens=technical')
  await show('Page 1 of 1 · 3 URLs')
  assert.ok(legacy.has('inventory'))
  assert.equal(await page.locator('.audit-inventory-stats').count(), 0)
  assert.match(await page.locator('.audit-inventory tbody').innerText(), /\/garten\//)
  await click('Directories')
  await show(
    'Check the selected crawls and server version. Older versions do not provide this analysis yet.',
  )
  const rejected = page.waitForResponse((r) => r.url().includes('part=runs') && r.status() === 400)
  await tab('Crawls')
  await rejected
  await show('View run')
  assert.ok(legacy.has('runs'))
  assert.equal(await page.locator('.audit-runs .audit-run-id').count(), 0)
  assert.equal(await page.locator('.audit-runs tbody tr').count(), 2)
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
  const browser = await chromium.launch()
  cleanup.defer(() => browser.close())
  const context = await browser.newContext({ viewport: { width: 1440, height: 940 } })
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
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
  const tab = async (name: string) => {
    const root = page.locator('.audit-crumb-root')
    if (await root.isVisible()) await root.click()
    await page.locator('.audit-screen > nav').getByRole('button', { name, exact: true }).click()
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
  await detail('Strukturierte Daten')
  await show('Article')
  await detail('Verlauf')
  await show('WebPage')
  await detail('Inhalt')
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
  await show('Ergänze den dreistelligen Währungscode beim zugehörigen Preis.')
  await inspect('product field advice')
  await detail('Verlauf')
  await page
    .locator('.audit-timeline tbody')
    .getByText(/0\s*→\s*1/)
    .first()
    .waitFor()
  await click('Zurück zur URL-Liste')
  await page.waitForURL(fieldPage)
  await show('Seite 1 von 1 · 1 URL')
  await tab('Befunde')
  await page
    .locator('.audit-groups tbody tr')
    .filter({ hasText: 'Fehlerhaftes JSON-LD' })
    .getByRole('button')
    .first()
    .click()
  await page
    .locator('.audit-affected th')
    .getByText('Ungültige JSON-LD-Blöcke', { exact: true })
    .first()
    .waitFor()
  await page.locator('.audit-affected .audit-measure').filter({ hasText: /^1$/ }).first().waitFor()
  await page.locator('.audit-affected').getByText('Shop', { exact: true }).first().waitFor()
  await page.locator('.audit-affected').getByLabel('Auswählen · /shop/').check()
  await show('1 ausgewählt')
  const download = page.waitForEvent('download')
  await page
    .locator('.audit-affected')
    .getByRole('button', { name: 'Auswahl exportieren', exact: true })
    .click()
  const file = await download
  const scoped = await readFile(await file.path(), 'utf8')
  await file.delete()
  assert.match(scoped, /Fehlerhaftes JSON-LD/)
  assert.match(scoped, /\/shop\//)
  assert.doesNotMatch(scoped, /private-value|\/news\//)
  await page.getByText('Übersprungene Blöcke bleiben ungeprüft.', { exact: false }).first().waitFor()
  await show('Befund im Verlauf')
  await inspect('JSON-LD finding')
  await tab('Links')
  const linkStats = page.locator('.audit-link-stats')
  await linkStats.getByRole('button', { name: /Anderes Canonical\s*2/ }).click()
  await show('Seite 1 von 1 · 2 Verweise')
  await page.getByText('Das Ziel nennt eine andere URL', { exact: false }).first().waitFor()
  await inspect('canonical targets')
  const exported = await auditCsv(page, 'Gefilterte Links als CSV')
  assert.equal(exported.trim().split(/\r?\n/).length, 3)
  assert.match(exported, /Internes Canonical-Ziel/)
  assert.match(exported, /Andere interne URL/)
  assert.match(exported, /\/shop\//)
  assert.match(exported, /\/jump\//)
  assert.doesNotMatch(exported, /private-value|Unveröffentlicht|Angebote|\/gone\//)
  await linkStats.getByRole('button', { name: /nofollow\s*1/ }).click()
  await show('Seite 1 von 1 · 1 Verweis')
  await page
    .locator('.audit-links tbody')
    .getByText('Angebote', { exact: true })
    .filter({ visible: true })
    .first()
    .waitFor()
  await linkStats.getByRole('button', { name: /Vorkommen\s*5/ }).click()
  await click('Linkgraph')
  await show('Fehlerziel')
  await show('Enthält Weiterleitung')
  await inspect('link graph')
  await click('Klicktiefe')
  await show('Verteilung der Klicktiefe')
  await show('Seite 1 von 1 · 4 URLs')
  await inspect('click depth')
  await click('2 Klicks 1 URL')
  await show('Seite 1 von 1 · 1 URL')
  const depth = page.url()
  await click('Beleg ansehen · /gone/')
  await detail('Links')
  await show('Kürzester Klickpfad')
  await click('Zurück zur Klicktiefe')
  await page.waitForURL(depth)
  await show('Seite 1 von 1 · 1 URL')
  await click('Alle Tiefen')
  await show('Seite 1 von 1 · 4 URLs')
  await click('1 URL ohne andere Quellseite')
  await show('Seite 1 von 1 · 1 URL')
  assert.equal(await page.getByLabel('Prüfmerkmal').inputValue(), 'no_sources')
  await page.goto(route)
  const httpMix = page.locator('.audit-http')
  await httpMix.getByText('Ohne Messung', { exact: true }).waitFor()
  assert.match(
    await httpMix.innerText(),
    /2xx · erreichbar\s*3\s*3xx · Weiterleitung\s*0\s*4xx · Clientfehler\s*1\s*5xx · Serverfehler\s*0\s*Ohne Messung\s*0/,
  )
  assert.equal(await httpMix.getByRole('button').count(), 1)
  await inspect('HTTP status mix')
  await httpMix.getByRole('button', { name: 'Passende Seiten zeigen · 4xx · Clientfehler · 1' }).click()
  await page.waitForURL(
    (url) =>
      url.hash.includes('report=' + after) &&
      url.hash.includes('auditLens=issues') &&
      url.hash.includes('auditCriterion=http_4xx'),
  )
  await show('Seite 1 von 1 · 1 URL')
  assert.equal(await page.getByLabel('Prüfmerkmal').inputValue(), 'http_4xx')
  const failed = page.url()
  await click('Beleg ansehen · /gone/')
  await click('Zurück zur URL-Liste')
  await page.waitForURL(failed)
  await show('Seite 1 von 1 · 1 URL')
  await tab('Übersicht')
  await httpMix.getByText('Ohne Messung', { exact: true }).waitFor()
  await page.goto(route + '&ansicht=history&entry=' + before)
  const trend = page.locator('.audit-markup-trend')
  await trend.locator('summary').waitFor()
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
  await page.waitForURL(
    (url) =>
      url.hash.includes('ansicht=daten') &&
      url.hash.includes('report=' + after) &&
      url.hash.includes('filter=attention'),
  )
  await show('Seite 1 von 1 · 2 URLs')
  await page.goto(route + '&ansicht=history&entry=' + before + '&auditLens=links')
  await show('Angebote')
  await show('Zum Shop')
  await page
    .locator('.audit-link-changes tbody')
    .getByText('nofollow', { exact: true })
    .filter({ visible: true })
    .first()
    .waitFor()
  assert.equal(await page.locator('.audit-link-changes tbody tr').count(), 3)
  await inspect('link changes')
  await page
    .getByRole('button', { name: /Geändert\s*1/ })
    .first()
    .click()
  await page.waitForURL(/filter=changed/)
  await page.locator('.audit-link-changes tbody tr').nth(1).waitFor({ state: 'detached' })
  await show('Angebote')
  assert.equal(await page.locator('.audit-link-changes tbody tr').count(), 1)
  await click('Sprache wechseln · EN')
  await click('Dark theme')
  await show('Link changes')
  await inspect('link changes EN dark')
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
  await visible('Bis zu 18 Messungen je Kennzahl.')
  const audit = page.locator('.audit-screen')
  const values = audit.locator('.audit-vitals')
  assert.equal(await values.getByText('Gut', { exact: true }).count(), 5)
  for (const sample of [18, 7, 12, 15, 17])
    await values.getByText(sample + ' Messungen', { exact: true }).waitFor()
  const details = audit.locator('.vv-detail')
  await details.getByText('LCP · Laden', { exact: true }).waitFor()
  await details.locator('.monitor-days summary').click()
  await details.getByText('1,2 s', { exact: true }).first().waitFor()
  await details.getByText('–', { exact: true }).first().waitFor()
  await details.locator('.monitor-days summary').click()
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
  await click('Sprache wechseln · EN')
  await click('Dark theme')
  await visible('1.32 s')
  await visible('0.02')
  await visible('Up to 18 measurements per metric.')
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
  await page.reload()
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
      .getByRole('button', { name: 'Leistung' })
      .click()
    await visible('Bilder und Ressourcen')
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
  await click('Zurück zur URL-Liste')
  await page.getByRole('button', { name: 'Beleg ansehen · /seen', exact: true }).waitFor()
  assert.deepEqual(Object.fromEntries(new URLSearchParams(page.url().split('?')[1])), inventory)
  const response = page.waitForResponse((item) => item.url().endsWith('/sources/monitoring'))
  await open('/seen')
  assert.equal((await response).status(), 200)
  await visible('Bilder und Ressourcen')
  assert.equal(await trigger.count(), 0)
  assert.equal(await page.locator('.vv-summary').count(), 0)
  assert.equal(await page.locator('.vv-detail').count(), 0)
  assert.equal(calls.length, loaded)
  assert.doesNotMatch(page.url(), /see|%2Fsee/i)
  await page.goto(site.origin + '/#/audit?site=' + a + '&ansicht=leistung&report=' + auditId)
  await visible('Performance nach URL-Gruppe')
  await click('URL-Muster')
  await page.getByText('Das Muster stammt nur aus der URL').waitFor()
  await page.getByRole('button', { name: '/see', exact: true }).click()
  await page.getByRole('button', { name: '/see', exact: true, pressed: true }).waitFor()
  await page.getByText('2,84 s', { exact: true }).first().waitFor()
  assert.equal(await page.getByRole('button', { name: 'Seitenwerte abrufen · /see' }).count(), 0)
  await accessibility(page)
  assert.equal(calls.length, loaded)
  assert.doesNotMatch(page.url(), /see|%2Fsee/i)
  p.clean()
})
