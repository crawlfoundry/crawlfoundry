import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import type { Transport } from '@crawlfoundry/core/providers'
import { keyFile } from '@crawlfoundry/contracts/index-ping'
import { googleFixture } from '../google.ts'
import { indexNowWorld } from '../index-now.ts'
import { goLive } from '../live-changes.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { pictures } from './browser.ts'
import { googled } from './guide.ts'
import { product } from './product.ts'
import { steady } from './steady.ts'
import { switchLanguage, switchTheme } from './language.ts'

const day = 86_400_000

await test('pages are reported and checked at Google from one tab, without anything moving', async () => {
  const google = googleFixture()
  const world = indexNowWorld()
  // What Google says about a page: fetched so many days ago, or the reason it is not in the index.
  const said = new Map<string, number | 'discovered'>()
  const hold: { inspection?: Promise<void> } = {}
  const send: Transport = async (request) => {
    const { hostname, pathname } = new URL(request.url)
    if (hostname === 'api.indexnow.org' || pathname.endsWith('.txt')) return world.send(request)
    if (!pathname.endsWith('index:inspect')) {
      assert.ok(google.providers.externalSend)
      return google.providers.externalSend(request)
    }
    await hold.inspection
    const { inspectionUrl } = JSON.parse(request.body ?? '{}') as { inspectionUrl: string }
    const answer = said.get(new URL(inspectionUrl).pathname) ?? 'discovered'
    const fetched = typeof answer === 'number'
    return JSON.stringify({
      inspectionResult: {
        indexStatusResult: {
          verdict: fetched ? 'PASS' : 'NEUTRAL',
          coverageState: fetched ? 'Submitted and indexed' : 'Discovered - currently not indexed',
          ...(fetched
            ? {
                ...{ pageFetchState: 'SUCCESSFUL', robotsTxtState: 'ALLOWED' },
                ...{ indexingState: 'INDEXING_ALLOWED', googleCanonical: inspectionUrl },
                lastCrawlTime: new Date(Date.now() - answer * day).toISOString(),
              }
            : {}),
        },
      },
    })
  }
  await using p = await product(
    { ...google.providers, now: () => Date.now(), externalSend: send },
    () => 'fixture-gsc',
  )
  const { site, page, click, accept, dialog, visible } = p
  const { a, owner } = site.fixture
  await using admin = Object.assign(new Client({ connectionString: site.urls.migrate }), {
    async [Symbol.asyncDispose]() {
      await admin.end()
    },
  })
  await admin.connect()

  const shot = async (name: string) => {
    if (pictures)
      await page.screenshot({ path: `.agent-work/staging/browser/${name}.png`, fullPage: true })
  }
  const sizes = async (name: string) => {
    for (const width of [1440, 1024, 390]) {
      await page.setViewportSize({ width, height: 900 })
      await verifyLayout(page, name + ' ' + String(width))
      await shot(name + '-' + String(width))
    }
    await page.setViewportSize({ width: 1440, height: 940 })
    await accessibility(page)
  }

  await page.goto(site.origin + '/#/action?site=' + a + '&action=meldungen')
  await visible('Noch keine Änderung live')
  await sizes('meldungen-leer')

  const add = (
    goal: string,
    pages: string[],
    ago: number,
    clicks?: { before: number; after: number; days: number },
  ) => goLive({ admin, db: site.db }, owner, a, { goal, pages, ago, ...(clicks && { clicks }) })
  await add('Weiterleitungen bereinigt', ['/alt', '/angebote/alt', '/kontakt'], 40, {
    ...{ before: 1708, after: 1652, days: 28 },
  })
  await add('Seitentitel gekürzt', ['/balkon', '/teich', '/rasen', '/hecken'], 33, {
    ...{ before: 3976, after: 4704, days: 28 },
  })
  await add('Strukturierte Daten korrigiert', ['/werkzeug', '/werkzeug/spaten'], 12, {
    ...{ before: 2464, after: 873, days: 9 },
  })
  await add('Rosenratgeber erweitert', ['/ratgeber/rosen-schneiden'], 6, {
    ...{ before: 1008, after: 123, days: 3 },
  })
  await add('Kategorietexte ergänzt', ['/saatgut', '/saatgut/tomaten', '/saatgut/kuerbis'], 3)
  await add('Versandinfos aktualisiert', ['/versand', '/versand/pflanzen', '/versand/ausland'], 1)
  await add('Hochbeete neu gegliedert', ['/hochbeete', '/hochbeete/laerche'], 0.1)

  // Without Search Console the way to it stands here. The dialog opens in place.
  await page.reload()
  await visible('Von der Änderung bis zum Klick')
  await sizes('meldungen-ohne-google')
  await googled(page)
  await page.goto(site.origin + '/#/action?site=' + a + '&action=meldungen')
  await page.getByRole('button', { name: 'Bei Google prüfen', exact: true }).waitFor()

  const row = (title: string) => page.locator('.cw-table tbody tr').filter({ hasText: title })
  const still = steady(page, '.page-bar, .ac-kpis, .ac-kpi, .cw-table, .cw-table tr, .cw-steps li')
  // The first report puts the key file in place, in the same window.
  await row('Rosenratgeber').getByRole('button', { name: 'Melden', exact: true }).click()
  await dialog.getByRole('button', { name: 'Schlüsseldatei anlegen' }).click()
  await dialog.getByText('Unter dieser Adresse liegt noch keine Datei.').waitFor()
  await accessibility(page)
  await shot('meldungen-schluesseldatei-1440')
  const { rows } = await admin.query<{ key: string }>('SELECT key FROM data.index_ping')
  const key = rows[0]?.key ?? ''
  world.files.set(keyFile('garten.example', key), key)
  await still('a report', async () => {
    await accept('Prüfen und melden')
    await row('Rosenratgeber').getByText('Gemeldet', { exact: true }).waitFor()
  })
  await page.getByText('1 Seite gemeldet und angenommen.').waitFor()
  assert.deepEqual(
    world.reports.map(({ urlList }) => urlList),
    [['https://garten.example/ratgeber/rosen-schneiden']],
  )

  // Google is asked about every open page. The state runs, then stays.
  for (const [path, ago] of Object.entries({
    ...{ '/alt': 36, '/angebote/alt': 36, '/kontakt': 35, '/balkon': 29, '/teich': 29, '/rasen': 30 },
    ...{ '/hecken': 30, '/werkzeug': 9, '/werkzeug/spaten': 9, '/ratgeber/rosen-schneiden': 4 },
    ...{ '/saatgut': 1, '/saatgut/tomaten': 20, '/saatgut/kuerbis': 1 },
    ...{ '/hochbeete': 9, '/hochbeete/laerche': 9 },
  }))
    said.set(path, ago)
  const pause = Promise.withResolvers<void>()
  hold.inspection = pause.promise
  await still('the running check', async () => {
    await row('Seitentitel').getByRole('button', { name: 'Prüfen', exact: true }).click()
    await row('Seitentitel').getByText('Wird geprüft').waitFor()
  })
  await shot('meldungen-pruefung-1440')
  await still('the answer of Google', async () => {
    pause.resolve()
    await row('Seitentitel').getByText('Im Index', { exact: true }).waitFor()
  })
  await page.getByText('4 Seiten geprüft.').waitFor()
  await click('Bei Google prüfen')
  await page.getByText('14 Seiten geprüft.').waitFor()
  await row('Versandinfos').getByText('Nicht im Index', { exact: true }).waitFor()
  await row('Kategorietexte').getByText('Noch nicht abgerufen', { exact: true }).waitFor()
  await page.locator('.ac-kpi').filter({ hasText: 'angekommen' }).getByText('4 von 7').waitFor()
  await sizes('meldungen')

  // Filters live in the address, the head of the page stays where it is.
  const top = steady(page, '.page-bar, .ac-kpis, .ac-kpi, .cw-table .panel-title, .table-filter-row')
  await top('a filter', async () => {
    await page.getByRole('button', { name: /^Noch nicht gemeldet/ }).click()
    await page.waitForURL(/waiting=report/)
    await row('Seitentitel').waitFor({ state: 'detached' })
  })
  assert.equal(await page.locator('.cw-table tbody tr').count(), 4)
  await shot('meldungen-offen-1440')
  await page.getByRole('button', { name: /^Bei Google noch offen/ }).click()
  await page.waitForURL(/waiting=google/)
  await row('Rosenratgeber').waitFor({ state: 'detached' })
  await page.goBack()
  await page.goBack()
  await row('Seitentitel').waitFor()

  // A selection carries both actions.
  await still('a selection', async () => {
    await row('Kategorietexte').getByRole('checkbox').check()
    await row('Hochbeete').getByRole('checkbox').check()
    await visible('2 ausgewählt')
  })
  await shot('meldungen-auswahl-1440')
  await page.locator('.floating-selection').getByRole('button', { name: 'Melden' }).click()
  await dialog.getByText('/saatgut/tomaten').waitFor()
  const box = steady(page, 'dialog[open], dialog .cw-pages, dialog .cw-pages li')
  await box('a page left out', async () => {
    await dialog.getByRole('checkbox', { name: '/hochbeete/laerche' }).uncheck()
    await dialog.getByRole('button', { name: '4 Seiten melden' }).waitFor()
  })
  await accessibility(page)
  await shot('meldungen-fenster-1440')
  world.respond(429)
  await accept('4 Seiten melden')
  await dialog.getByText('Versuch es in zehn Minuten wieder.', { exact: false }).waitFor()
  world.respond(200)
  await admin.query("UPDATE data.index_ping_batch SET sent_at=sent_at-660000 WHERE state='failed'")
  await accept('4 Seiten melden')
  await page.getByText('4 Seiten gemeldet und angenommen.').waitFor()
  await row('Kategorietexte').getByText('Gemeldet', { exact: true }).waitFor()
  await row('Hochbeete').getByText('1 von 2 Seiten').waitFor()

  // One change with every page and the reason of Google.
  await page.getByRole('button', { name: 'Kategorietexte ergänzt' }).click()
  await dialog.getByText('Letzter Abruf', { exact: false }).first().waitFor()
  await shot('meldungen-aenderung-1440')
  said.set('/saatgut/tomaten', 0)
  const inside = steady(page, 'dialog[open], dialog .cw-steps li, dialog .cw-pages li')
  await inside('one page checked again', async () => {
    await dialog.getByRole('button', { name: '/saatgut/tomaten bei Google prüfen' }).click()
    await dialog.locator('.cw-steps').getByText('Im Index', { exact: true }).waitFor()
  })
  await accessibility(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await verifyLayout(page, 'change 390')
  await shot('meldungen-aenderung-390')
  await page.setViewportSize({ width: 1440, height: 940 })
  await page.getByRole('dialog').getByRole('button', { name: 'Schließen', exact: true }).last().click()

  await switchLanguage(page, 'EN')
  await switchTheme(page, 'dark')
  await visible('From the change to the click')
  await sizes('meldungen-en-dunkel')
  p.clean()
})
