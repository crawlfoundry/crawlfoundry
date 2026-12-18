import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Browse, DeleteDocument, Index, Removed, Stored } from '@crawlfoundry/contracts/documents'
import { MarketOffers, MarketSelection, QuoteMarket } from '@crawlfoundry/contracts/market-library'
import { MarketOrder, MarketQuote } from '@crawlfoundry/contracts/market-orders'
import { product } from './product.ts'

const domain = 'shop.example'
const rival = 'rival.example'
const market = { market: 'DE', language: 'de', device: 'desktop', engine: 'google', location: null }
const today = new Date().toISOString().slice(0, 10)
function monthsAgo(n: number) {
  const now = new Date()
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - n, 1)).toISOString().slice(0, 10)
}

await test('saved modules open free, each addition needs its own quote and the result opens in place', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, dialog, accept, visible, click } = p
  const base = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/documents/'
  // The client rejects answers from another build. Mocked answers carry the running release.
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  assert.ok(release)
  const headers = { 'X-Crawl-Release': release }
  const docs: Stored[] = []
  function save(kind: 'domainReport' | 'linkReport', body: Record<string, unknown>, id = randomUUID()) {
    const doc = Stored.parse({
      workspaceId: site.fixture.a,
      id,
      kind,
      title: 'Modul ' + String((body.report as { type: string }).type),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      version: 1,
      reportType: (body.report as { type: string }).type,
      body: {
        kind,
        domain,
        market,
        date: today,
        partial: false,
        source: 'Domain overview',
        delivery: 'purchase',
        ...body,
      },
    })
    return doc
  }
  docs.push(
    save('domainReport', {
      total: 1,
      report: {
        type: 'totals',
        rows: [
          {
            organic: {
              keywords: 1234,
              traffic: 560,
              pos1: 12,
              pos2_3: 30,
              pos11_20: 0,
              new: 5,
              up: 7,
              down: 3,
              lost: 2,
            },
            paid: { keywords: 9, traffic: 40 },
          },
        ],
      },
    }),
    save('domainReport', {
      report: {
        type: 'history',
        rows: [
          {
            month: monthsAgo(3),
            organic: {
              keywords: 900,
              pos1: 10,
              pos2_3: 20,
              pos4_10: 30,
              pos11_20: 40,
              pos21_30: 1,
              pos31_40: 1,
              pos41_50: 1,
              pos51_100: 1,
            },
          },
          // Without 4–10 and beyond only the top group is known. The month is partial.
          { month: monthsAgo(1), organic: { keywords: 1100, pos1: 12, pos2_3: 30 } },
        ],
      },
    }),
    save('linkReport', {
      report: {
        type: 'linkTotals',
        rows: [{ links: 3200, domains: 410, rank: 420, tlds: [{ name: 'de', count: 300 }] }],
      },
    }),
  )
  const rivals = save('domainReport', {
    total: 57,
    partial: true,
    report: {
      type: 'rivals',
      rows: [
        {
          domain: rival,
          intersections: 12,
          averagePosition: 8.5,
          full: { organic: { keywords: 3400 } },
          ownShared: { organic: { traffic: 40, pos1: 1, pos2_3: 2, pos4_10: 3 } },
          shared: { organic: { traffic: 95, pos1: 4, pos2_3: 4, pos4_10: 2 } },
        },
        // No known total. The share stays empty instead of a guessed percentage.
        { domain: 'zweiter.example', intersections: 5 },
      ],
    },
  })
  const gap = save('domainReport', {
    report: {
      type: 'gap',
      rival,
      rows: [
        { phrase: 'gartenschlauch', position: 3, url: 'https://' + rival + '/schlauch', traffic: 120 },
        ...Array.from({ length: 25 }, (_, i) => ({
          phrase: 'Gartenbedarf ' + String(i + 1),
          position: i + 4,
          url: 'https://' + rival + '/garten/' + String(i + 1),
        })),
      ],
    },
  })
  const browsed: Browse[] = []
  await page.route(base + 'browse', async (route) => {
    const input = Browse.parse(route.request().postDataJSON())
    if (input.kind !== 'domainReport' && input.kind !== 'linkReport') return route.fallback()
    browsed.push(input)
    const items = docs
      .filter(
        (doc) => doc.kind === input.kind && (!input.reportType || doc.reportType === input.reportType),
      )
      .map((doc) => Object.fromEntries(Object.entries(doc).filter(([key]) => key !== 'body')))
    await route.fulfill({
      headers,
      json: Index.parse({ workspaceId: site.fixture.a, items, total: items.length }),
    })
  })
  const reads: string[] = []
  await page.route(
    (url) => /\/documents\/(domainReport|linkReport)\/[0-9a-f-]+$/.test(url.pathname),
    async (route) => {
      const id = new URL(route.request().url()).pathname.split('/').at(-1)
      reads.push(id ?? '')
      const doc = [...docs, rivals, gap].find((item) => item.id === id)
      await (doc
        ? route.fulfill({ headers, json: doc })
        : route.fulfill({ status: 404, headers, json: {} }))
    },
  )
  let order: MarketOrder | undefined
  await page.route(base + 'market-offers', async (route) => {
    const selection = MarketSelection.parse(route.request().postDataJSON())
    const json = MarketOffers.parse({
      workspaceId: site.fixture.a,
      enabled: true,
      purchase: { host: 'daten.example', simulated: true, maxRows: 1500 },
      ...(order?.kind === selection.kind && { order }),
      items: [],
      total: 0,
    })
    await route.fulfill({ headers, json })
  })
  const quotes: QuoteMarket[] = []
  let last: MarketQuote | undefined
  await page.route(base + 'quote-market', async (route) => {
    const input = QuoteMarket.parse(route.request().postDataJSON())
    quotes.push(input)
    const reuse = input.report?.type === 'gap'
    last = MarketQuote.parse({
      id: randomUUID(),
      priceVersion: 1,
      maximumCents: reuse ? 0 : 25,
      kind: input.selection.kind,
      domain: input.selection.domain,
      simulated: true,
      host: 'daten.example',
      expiresAt: Date.now() + 600000,
      rows: input.rows ?? 1,
      availableCents: 5000,
      documentId: reuse ? gap.id : null,
      pending: false,
      ...(input.report && { report: input.report }),
    })
    await route.fulfill({ headers, json: last })
  })
  const bought: unknown[] = []
  await page.route(base + 'buy-market', async (route) => {
    assert.ok(last)
    bought.push(route.request().postDataJSON())
    assert.deepEqual(route.request().postDataJSON(), {
      id: last.id,
      priceVersion: 1,
      maximumCents: 25,
      confirmed: true,
    })
    order = MarketOrder.parse({
      id: last.id,
      kind: 'domainSnapshot',
      domain,
      simulated: true,
      state: 'complete',
      maximumCents: 25,
      chargedCents: 25,
      documentId: rivals.id,
      acceptedAt: Date.now(),
      report: { type: 'rivals' },
    })
    docs.push(rivals)
    await route.fulfill({ headers, json: order })
  })

  const overview =
    site.origin +
    '/#/domain?site=' +
    site.fixture.a +
    '&term=' +
    domain +
    '&kwMarket=DE&kwLanguage=de&kwDevice=desktop&zeit=30'
  await page.goto(overview)
  // Saved totals and history open without a quote. Lists load only on request.
  await visible('Gesamtwerte')
  await visible('1.234')
  await page.getByText('Kein Wert für diesen Monat').first().waitFor()
  assert.equal(await page.getByText('Kein Wert für diesen Monat').count(), 1)
  // Bars stack the known position groups. The missing month stays empty and nothing is filled in.
  const trend = page.getByRole('img', { name: /^Verlauf Organische Keywords nach Position/ })
  await trend.waitFor()
  assert.equal(await trend.locator('path').count(), 5)
  await visible(
    '2 von 3 Monaten mit Positionswerten. Fehlende Monate bleiben leer. 1 Monat ist nur teilweise belegt.',
  )
  const months = page.getByRole('table', { name: 'Monatsverlauf' })
  await months.getByRole('row', { name: /104/ }).waitFor()
  assert.equal(await months.getByText('· teilweise').count(), 1)
  assert.equal(
    await months
      .getByRole('row', { name: /Kein Wert/ })
      .getByText('–')
      .count(),
    5,
  )
  await visible('Noch kein gespeicherter Stand im Zeitraum')
  // A length check keeps the array type. deepEqual with [] would narrow it to never[].
  assert.equal(quotes.length, 0)
  assert.equal(new Set(reads).size, 2)
  assert.ok(browsed.every((input) => input.domain === domain && input.page === 1))
  const group = (label: string) => page.locator('.mr-report .do-bars .btn').filter({ hasText: label })
  assert.equal(await group('11–20').isDisabled(), true)
  await p.screens('domain-report-overview')

  // A receipt link opens exactly its saved module. Reading it needs no quote.
  await page.goto(overview + '&reportDoc=' + rivals.id + '&modul=rivals')
  await visible('Auszug · 2 von 57')
  assert.ok(reads.includes(rivals.id))
  await page.goto(overview)
  await page.getByText('Auszug · 2 von 57', { exact: true }).waitFor({ state: 'detached' })
  assert.equal(quotes.length, 0)

  // A list module has its own row limit, price check and consent.
  await click('Organische Wettbewerber ergänzen')
  await dialog.getByText('Gespeicherte Stände öffnest du kostenlos', { exact: false }).waitFor()
  const rows = dialog.getByRole('searchbox', { name: 'Max. Zeilen pro Abruf' })
  await rows.fill('1500')
  await dialog.getByText('Gib eine ganze Zahl von 1 bis 1.000 ein.').waitFor()
  assert.ok(await dialog.getByRole('button', { name: 'Preis prüfen', exact: true }).isDisabled())
  await rows.fill('40')
  await accept('Preis prüfen')
  await dialog.getByText('1 Modul · Organische Wettbewerber').waitFor()
  await dialog.getByText(/Bis zu 40 Zeilen für shop\.example/).waitFor()
  await dialog.getByText('Heute verfügbar (UTC)').waitFor()
  await dialog.getByText('Gültig bis').waitFor()
  assert.deepEqual(
    quotes.map(({ report, rows, refresh }) => ({ report, rows, refresh })),
    [{ report: { type: 'rivals' }, rows: 40, refresh: false }],
  )
  assert.equal(bought.length, 0)
  await p.screens('domain-report-quote')
  await dialog.getByRole('button', { name: /Testabruf für maximal 0,25\s*€ bestätigen/ }).click()
  await accept('Ergebnis öffnen')
  await visible('Auszug · 2 von 57')
  await page.getByRole('button', { name: rival + ' analysieren' }).waitFor()
  assert.equal(bought.length, 1)

  // The share names its known base. Own and competitor values cover only shared keywords.
  const competitors = page.getByRole('table', { name: 'Organische Wettbewerber' })
  // The checkbox shares the first column. The name and its header keep a usable width.
  const name = await page.getByRole('button', { name: rival + ' analysieren' }).boundingBox()
  assert.ok((name?.width ?? 0) > 40)
  const header = competitors.getByRole('columnheader', { name: 'Domain', exact: true })
  assert.notEqual(await header.evaluate((cell) => getComputedStyle(cell).fontSize), '0px')
  const first = competitors.getByRole('row', { name: new RegExp(rival.replace('.', '\\.')) })
  await first.getByText('12 von 3.400 Keywords').waitFor()
  await first.getByText(/^0,35\s%$/).waitFor()
  for (const value of ['40', '95', '6', '10'])
    await first.getByText(value, { exact: true }).first().waitFor()
  const second = competitors.getByRole('row', { name: /zweiter\.example/ })
  assert.equal(await second.getByText(/%|von/).count(), 0)
  const writes: string[] = []
  page.on('request', (request) => {
    if (/\/keywords\/(import|modify|quotes|orders|campaigns)\b/.test(request.url()))
      writes.push(request.url())
  })

  // The gap needs an explicit comparison domain. A saved result is reused for free.
  await page.getByRole('button', { name: 'Lücke zu ' + rival + ' prüfen' }).click()
  const field = page.getByRole('textbox', { name: 'Vergleichsdomain' })
  assert.equal(await field.inputValue(), rival)
  await field.fill('www.' + domain)
  await click('Lücke anzeigen')
  await visible('Wähle eine andere Domain. Subdomains zählen bereits zur jeweiligen Hauptdomain.')
  await field.fill(rival)
  await click('Lücke anzeigen')
  await click('Keyword-Lücke ergänzen')
  await dialog.getByText('Keywords, für die ' + rival + ' rankt und ' + domain + ' nicht.').waitFor()
  await accept('Preis prüfen')
  await dialog
    .getByText('Ein passender Messstand ist bereits gespeichert. Das Öffnen kostet 0 €.')
    .waitFor()
  await accept('Gespeicherten Stand öffnen')
  await visible('Vergleich mit ' + rival)
  await visible('gartenschlauch')
  assert.deepEqual(quotes.at(-1)?.report, { type: 'gap', rival })
  assert.equal(bought.length, 1)

  // The last saved keyword is on page two. Searching and sorting use only the saved result.
  const quoted = quotes.length
  const filter = page.getByRole('searchbox', { name: 'Keyword oder URL suchen' })
  const lastKeyword = page.getByText('Gartenbedarf 25', { exact: true })
  assert.equal(await lastKeyword.count(), 0)
  await filter.fill('gartenbedarf 25')
  await visible('1 Treffer von 26')
  await lastKeyword.first().waitFor()
  await p.screens('domain-report-search')
  await filter.clear()
  const gapPanel = page.locator('.mr-report').filter({ hasText: 'Vergleich mit ' + rival })
  await gapPanel
    .getByRole('combobox', { name: 'Reihenfolge', exact: true })
    .selectOption({ label: 'Position Vergleichsdomain · absteigend' })
  await lastKeyword.first().waitFor()
  assert.equal(await page.getByText('gartenschlauch', { exact: true }).count(), 0)
  assert.equal(quotes.length, quoted)
  assert.equal(bought.length, 1)

  // Chosen gap terms survive search, order and pages. The dialog uses the report market and buys nothing.
  const pick = (phrase: string) => gapPanel.getByRole('checkbox', { name: phrase + ' auswählen' })
  await pick('Gartenbedarf 25').check()
  await filter.fill('gartenschlauch')
  await pick('gartenschlauch').check()
  await visible('2 von 200 Keywords ausgewählt · 1 davon ist gerade ausgeblendet')
  await filter.clear()
  // gartenschlauch is on page two now.
  await visible('2 von 200 Keywords ausgewählt · 1 davon ist gerade ausgeblendet')
  await click('2 Keywords übernehmen')
  assert.equal(
    await dialog.getByLabel('Ein Suchbegriff pro Zeile').inputValue(),
    'Gartenbedarf 25\ngartenschlauch',
  )
  assert.equal(await dialog.getByRole('combobox', { name: 'Suchmarkt' }).inputValue(), 'DE')
  assert.equal(await dialog.getByLabel('Position beobachten').isChecked(), false)
  await dialog.getByRole('button', { name: 'Schließen' }).first().click()
  await dialog.waitFor({ state: 'detached' })
  await click('Auswahl aufheben')
  assert.ok(await gapPanel.getByRole('button', { name: '0 Keywords übernehmen' }).isDisabled())
  assert.equal(await pick('Gartenbedarf 25').isChecked(), false)
  assert.equal(writes.length, 0)
  assert.equal(quotes.length, quoted)
  assert.equal(bought.length, 1)

  // Chosen competitors join the current group in the existing comparison. Nothing loads or buys.
  await competitors.getByRole('checkbox', { name: rival + ' auswählen' }).check()
  await page.getByRole('searchbox', { name: 'Domain suchen' }).fill('zweiter')
  await competitors.getByRole('checkbox', { name: 'zweiter.example auswählen' }).check()
  await visible('Vergleichsgruppe · 3 von 20 Domains · 1 davon ist gerade ausgeblendet')
  await click('Auswahl vergleichen · 2')
  await page.waitForURL((url) => url.hash.startsWith('#/domains'))
  const link = new URLSearchParams(new URL(page.url()).hash.split('?')[1])
  for (const [key, value] of Object.entries({
    term: domain,
    kwMarket: 'DE',
    kwLanguage: 'de',
    kwDevice: 'desktop',
    zeit: '30',
    rivals: domain + ',' + rival + ',zweiter.example',
  }))
    assert.equal(link.get(key), value)
  assert.equal(link.get('marketDoc'), null)
  assert.equal(quotes.length, quoted)
  assert.equal(bought.length, 1)
  await page.goto(overview)

  // The bought module can be deleted on purpose. The dialog names target and version and buys nothing.
  const removals: DeleteDocument[] = []
  await page.route(base + 'remove', async (route) => {
    const input = DeleteDocument.parse(route.request().postDataJSON())
    removals.push(input)
    const at = docs.findIndex((doc) => doc.id === input.id)
    if (at >= 0) docs.splice(at, 1)
    await route.fulfill({
      headers,
      json: Removed.parse({ workspaceId: site.fixture.a, id: input.id, receipt: 'a'.repeat(64) }),
    })
  })
  const removeRivals = page.getByRole('button', {
    name: 'Gespeicherten Stand löschen: Organische Wettbewerber · Modul rivals',
  })
  await removeRivals.click()
  await dialog.getByText(/^„Modul rivals“ dauerhaft aus /).waitFor()
  await dialog.getByText('Ziel: Organische Wettbewerber · Modul rivals · Version 1').waitFor()
  // A catalogue entry without snapshot details is still a purchase. Receipt and new quote are explained.
  await dialog.getByText('Gekaufter Stand: Folgen des Löschens').waitFor()
  await dialog.getByText(/^Der Auftragsbeleg bleibt erhalten\./).waitFor()
  await dialog.getByText(/als neuer Stand gespeichert, auch bei gleichen Daten/).waitFor()
  assert.equal(await dialog.getByText(/Zeitpläne|Importierter Stand/).count(), 0)
  await accept('Abbrechen')
  await dialog.waitFor({ state: 'detached' })
  assert.equal(removals.length, 0)
  await removeRivals.click()
  await accept('Löschen')
  await dialog.waitFor({ state: 'detached' })
  await visible('Gespeicherter Stand gelöscht')
  await page.getByRole('button', { name: 'Organische Wettbewerber ergänzen', exact: true }).waitFor()
  assert.equal(await removeRivals.count(), 0)
  assert.equal(await page.getByText('Auszug · 2 von 57', { exact: true }).count(), 0)
  assert.deepEqual(removals, [{ kind: 'domainReport', id: rivals.id, version: 1, confirmed: true }])
  assert.equal(quotes.length, quoted)
  assert.equal(bought.length, 1)

  // An old receipt link to the deleted module explains the gap and returns to current data.
  await page.route(
    (url) => url.pathname.endsWith('/documents/domainReport/' + rivals.id),
    (route) =>
      route.fulfill({ status: 404, headers, json: { error: 'not_found', requestId: randomUUID() } }),
  )
  await page.goto(overview + '&reportDoc=' + rivals.id + '&modul=rivals')
  await page.reload()
  await visible(
    'Dieser gespeicherte Stand ist nicht mehr vorhanden. Der Auftragsbeleg bleibt davon unberührt.',
  )
  await click('Aktuellen Stand anzeigen')
  await page.waitForURL((url) => !url.hash.includes('reportDoc'))
  await page.getByRole('button', { name: 'Organische Wettbewerber ergänzen', exact: true }).waitFor()
  assert.equal(removals.length, 1)
  assert.equal(quotes.length, quoted)
  assert.equal(bought.length, 1)

  // Readers see saved modules without any way to delete them.
  const removeTotals = page.getByRole('button', { name: /^Gespeicherten Stand löschen: Gesamtwerte/ })
  await removeTotals.waitFor()
  const options = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/settings'
  await page.route(options, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const response = await route.fetch()
    const json = (await response.json()) as Record<string, unknown>
    await route.fulfill({ response, json: { ...json, canManage: false } })
  })
  const loaded = page.waitForResponse(
    (response) => response.url() === options && response.request().method() === 'GET',
  )
  await page.reload()
  await loaded
  await visible('1.234')
  assert.equal(await page.getByRole('button', { name: /^Gespeicherten Stand löschen/ }).count(), 0)
  await page.unroute(options)
  await page.goto(overview)
  await page.reload()
  await removeTotals.waitFor()
  assert.equal(removals.length, 1)

  // Position groups lead to the keywords that are actually available.
  await group('#1').click()
  await page.waitForURL(/filter=r1/)
  assert.match(page.url(), /ansicht=daten/)

  await page
    .getByRole('navigation', { name: 'Domain-Übersicht' })
    .getByRole('button', { name: 'Backlinks' })
    .click()
  await visible('Linkprofil gesamt')
  await visible('420 von 1.000')
  await page.locator('.mr-bars').getByText('de', { exact: true }).waitFor()
  await click('Sprache wechseln · EN')
  await visible('Link profile totals')
  await visible('420 of 1,000')
  await p.screens('domain-report-links-en')
  assert.equal(bought.length, 1)
  p.clean()
})
