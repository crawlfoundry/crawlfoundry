import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { test } from 'node:test'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { MarketQuote } from '@crawlfoundry/contracts/market-orders'
import { DomainStatus } from '@crawlfoundry/contracts/domain-profile'
import { verifyLayout } from './checks.ts'
import { product } from './product.ts'
import { seedProfiles } from './domain-view-seed.ts'

const shots = '.agent-work/staging/domain-overview-build/shots-r5/'
const rivals = [
  'gartenwelt.example',
  'rosenhof.example',
  'beetfreunde.example',
  'pflanzenmarkt.example',
  'saatgut-shop.example',
  'gruenzeug.example',
  'hofladen.example',
]
const all = {
  ranked: 1,
  totals: 1,
  history: 1,
  pages: 1,
  rivals: 1,
  gap: 1,
  linkTotals: 1,
  anchors: 1,
  referrers: 1,
  linkPages: 1,
  linkHistory: 1,
}

await test('domain overview: tabs as addresses, full lists, steady switchers, own fetch before the full view, card states', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, visible } = p
  await mkdir(shots, { recursive: true })
  const ws = site.fixture.a
  const data = Dashboard.parse(await (await page.request.get(site.origin + '/api/v1/dashboard')).json())
  const own = data.sites.find((row) => row.workspaceId === ws)
  assert.ok(own)
  await seedProfiles(site.urls.migrate, ws, [
    {
      domain: own.domain,
      scale: 1,
      seed: 7,
      ages: { ...all, linkDays: 0, linkChanges: 0 },
      rivals,
      brand: 'gartenglück',
      opened: ['domainOverview', 'competitors'],
    },
    ...rivals.map((domain, i) => ({
      domain,
      scale: 1.8 - i * 0.22,
      seed: 20 + i,
      ages: i === 0 ? all : { totals: 3, linkTotals: 3, history: 3 },
      opened: i === 0 ? ['domainOverview' as const] : i === 3 ? ['backlinks' as const] : [],
      rivals: [own.domain, ...rivals.filter((r) => r !== domain)].slice(0, 6),
    })),
    // Older key figures and no pages: the partly stale foreign domain.
    {
      domain: 'blumenwiese.example',
      scale: 0.7,
      seed: 99,
      ages: { ranked: 2, totals: 45, history: 45, rivals: 45, linkTotals: 20, linkHistory: 2 },
      opened: ['domainOverview'],
      rivals: rivals.slice(0, 5),
    },
  ])
  const open = async (query: string) => {
    await page.goto(site.origin + '/#/domain?site=' + ws + '&kwMarket=DE&kwLanguage=de&zeit=480' + query)
    await page.waitForLoadState('networkidle')
  }
  // The page title always stays visible in the head.
  const titled = async () => {
    const title = page.locator('.page-bar > h1')
    const box = await title.boundingBox()
    assert.ok(box && box.width > 40, 'the head shows its title')
  }
  const card = (title: string) =>
    page.locator('.dv-card').filter({ has: page.getByRole('heading', { name: title, exact: true }) })
  const height = async (title: string) => Math.round((await card(title).boundingBox())?.height ?? 0)
  const theme = (dark: boolean) =>
    page.evaluate((d) => (document.documentElement.dataset.theme = d ? 'dark' : 'light'), dark)

  // Each tab is an address. The head keeps its place when switching.
  const tabs = [
    ['overview', ''],
    ['opportunities', '&doTab=opportunities'],
    ['rankings', '&doTab=rankings'],
    ['market', '&doTab=market'],
    ['history', '&doTab=history'],
  ] as const
  let head: number | undefined
  for (const [name, query] of tabs) {
    await open(query)
    await page.locator('.dv-body .dv-card').first().waitFor()
    const box = await page.locator('.page-head').boundingBox()
    assert.ok(box)
    head ??= box.height
    assert.equal(Math.round(box.height), Math.round(head), name + ' keeps the head height')
    // Every tab stays in the row, none folds behind "Mehr".
    assert.equal(
      await page.locator('.page-head .tabs-more:not(.tabs-over)').count(),
      0,
      name + ' keeps every tab',
    )
    await verifyLayout(page, 'domain ' + name)
    await titled()
    await page.screenshot({ path: shots + name + '-hell.png', fullPage: true })
  }
  // The history draws the daily links with gained and lost domains.
  await visible('Links je Tag')
  await visible('Neu und verloren')
  // The competitor switch keeps one line.
  await open('')
  const switcher = page
    .locator('.dv-card')
    .filter({ hasText: 'Wettbewerber' })
    .locator('.dv-switch .segment')
  const line = await switcher.first().boundingBox()
  assert.ok(line && line.height < 48, 'the competitor switch keeps one line')
  // A tab link carries its own address.
  const market = page
    .getByRole('tab', { name: 'Markt' })
    .or(page.getByRole('link', { name: 'Markt' }))
    .first()
  assert.match((await market.getAttribute('href')) ?? '', /domain\/market|doTab=market/)

  await open('')
  await theme(true)
  await page.waitForTimeout(300)
  await page.screenshot({ path: shots + 'overview-dunkel.png', fullPage: true })
  await theme(false)

  // No data status, no snapshot pickers, no rating capsules.
  assert.equal(await page.locator('.dv-card .badge').count(), 0)
  assert.equal(await page.getByText('Datenstand', { exact: true }).count(), 0)
  assert.equal(await page.getByRole('button', { name: 'Domain-Daten abrufen' }).count(), 0)
  assert.equal(await page.getByRole('button', { name: 'Backlinks öffnen' }).count(), 0)
  // The age of the data sits in the head, schedules are an icon there.
  await page.locator('.page-head').getByRole('button', { name: 'Domain-Zeitpläne' }).waitFor()

  // Seven days: the axis keeps to the period.
  await page.goto(site.origin + '/#/domain?site=' + ws + '&kwMarket=DE&kwLanguage=de&zeit=7')
  await page.waitForLoadState('networkidle')
  await page.locator('.dv-body .dv-card').first().waitFor()
  await page.screenshot({ path: shots + 'overview-7t-hell.png', fullPage: true })

  // Lists: the card shows what fits, "All" opens the full list with a pager.
  await open('')
  await card('Top-Keywords')
    .getByRole('button', { name: /^Alle / })
    .click()
  await page.waitForURL(/rankings/)
  const full = page.getByRole('table', { name: 'Alle rankenden Keywords' })
  await full.waitFor()
  assert.equal(await full.locator('tbody tr').count(), 20)
  const pager = page.locator('nav.pager')
  await pager.getByText(/^1 bis 20 von /).waitFor()
  await pager.getByRole('button', { name: 'Nächste Seite' }).click()
  await pager.getByText(/^21 bis 40 von /).waitFor()
  assert.match(page.url(), /[?&]page=2/)
  await page.screenshot({ path: shots + 'liste-seiten-hell.png', fullPage: true })
  // A list without its own tab opens as a dialog, also with a pager.
  await open('&doTab=market')
  await card('Stärkste verweisende Domains')
    .getByRole('button', { name: /^Alle / })
    .click()
  const listDialog = page.getByRole('dialog')
  await listDialog.locator('nav.pager').waitFor()
  assert.equal(await listDialog.locator('tbody tr').count(), 20)
  await page.screenshot({ path: shots + 'liste-dialog-hell.png' })
  await page.keyboard.press('Escape')
  await listDialog.waitFor({ state: 'hidden' })

  // Switchers never move the row.
  const before = [await height('Wettbewerber'), await height('Positionierung im Feld')]
  await page.screenshot({ path: shots + 'umschalter-vorher-hell.png', fullPage: true })
  for (const view of ['Gewinnt gerade', 'Steht vorne', 'Gemeinsam']) {
    await card('Wettbewerber')
      .getByRole('radio', { name: view })
      .or(card('Wettbewerber').getByRole('button', { name: view, exact: true }))
      .first()
      .click()
    assert.deepEqual(
      [await height('Wettbewerber'), await height('Positionierung im Feld')],
      before,
      view + ' keeps the height',
    )
    if (view === 'Gewinnt gerade')
      await page.screenshot({ path: shots + 'umschalter-nachher-hell.png', fullPage: true })
  }
  // No card scrolls sideways.
  const wide = await page.evaluate(() =>
    [...document.querySelectorAll('.dv-card .dv-table')]
      .filter((n) => n.scrollWidth > n.clientWidth + 1)
      .map((n) => n.closest('.dv-card')?.querySelector('h2')?.textContent),
  )
  assert.deepEqual(wide, [], 'no table in a card scrolls sideways')
  await open('')

  // Keywords can be chosen and handed on.
  await page
    .locator('.dv-card')
    .filter({ hasText: 'Top-Keywords' })
    .locator('input[type=checkbox]')
    .nth(1)
    .check()
  await visible('1 ausgewählt')
  await visible('Beobachten')

  // A foreign domain with complete data.
  await open('&term=' + rivals[0])
  await page.locator('.dv-body .dv-card').first().waitFor()
  await page.screenshot({ path: shots + 'fremd-hell.png', fullPage: true })

  // Partly stale: older blocks offer a fetch with price, missing ones keep their place.
  await open('&term=blumenwiese.example&doTab=market')
  await page.locator('.dv-body .dv-card').first().waitFor()
  const fetch = page.getByRole('button', { name: /^Abrufen · / }).first()
  await fetch.waitFor()
  assert.match((await fetch.textContent()) ?? '', /\d,\d\d\s€/)
  await verifyLayout(page, 'domain stale')
  // The refresh button with its price leaves every tab in the row.
  assert.equal(
    await page.locator('.page-head .tabs-more:not(.tabs-over)').count(),
    0,
    'stale keeps every tab',
  )
  await titled()
  await page.screenshot({ path: shots + 'teilweise-veraltet-hell.png', fullPage: true })

  // The confirmation lists each module with its price before anything is bought.
  await page.getByRole('button', { name: /^Aktualisieren · / }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('columnheader', { name: 'Preis' }).waitFor()
  // Only buyable sections are rows, current ones are one line, nothing scrolls sideways.
  await dialog.getByText(/^\d+ Bereiche? (vom|ab) .+ wiederverwendet$/).waitFor()
  const rows = await dialog.locator('tbody tr').count()
  assert.equal(await dialog.locator('tbody input[type=checkbox]').count(), rows)
  for (const [width, height] of [
    [1440, 900],
    [900, 900],
    [375, 812],
  ] as const) {
    await page.setViewportSize({ width, height })
    await page.waitForTimeout(200)
    const over = await page.evaluate(() =>
      [...document.querySelectorAll('dialog *')]
        // Screen reader text is clipped on purpose.
        .filter((n) => !n.closest('.sr'))
        .filter((n) => n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflowX !== 'visible')
        .map((n) => n.className),
    )
    assert.deepEqual(over, [], 'the dialog never scrolls sideways at ' + width)
    const foot = await dialog.locator('.dv-buy-foot').boundingBox()
    const box = await dialog.boundingBox()
    assert.ok(foot && box && foot.x + foot.width <= box.x + box.width + 1, 'the foot fits at ' + width)
    // On wide screens market, sum and both buttons share one row.
    if (width >= 900) assert.ok(foot && foot.height < 60, 'the foot keeps one row at ' + width)
    await page.screenshot({ path: shots + 'kauf-dialog-' + width + '.png' })
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  await dialog.getByRole('button', { name: 'Abbrechen' }).click()

  // Parts from other areas only: the empty state names them and the first
  // fetch costs less. An own fetch opens the full view.
  await open('&term=' + rivals[3])
  await visible('Noch keine Marktdaten für ' + rivals[3])
  assert.ok((await page.locator('.dv-present li').count()) >= 2)
  await page
    .locator('.dv-present')
    .getByText(/^Linkprofil vom .+ aus Backlinks$/)
    .waitFor()
  await page.getByText(/^statt .+, weil vorhandene Teile wiederverwendet werden$/).waitFor()
  assert.equal(await page.locator('.dv-body').count(), 0)
  await page.screenshot({ path: shots + 'leer-teile-hell.png', fullPage: true })
  // The supplier accepts and still works on it: nothing is charged yet.
  const quotes = site.origin + '/api/v1/workspaces/' + ws + '/documents/quote-market'
  await page.route(quotes, async (route) => {
    const response = await route.fetch({ maxRedirects: 0 })
    const quote = MarketQuote.parse(await response.json())
    await route.fulfill({
      response,
      json: { ...quote, pending: true, maximumCents: 0, documentId: null },
    })
  })
  await page.getByRole('button', { name: /^Alles abrufen · / }).click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /^Kostenpflichtig abrufen · / })
    .click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  // The order opened the domain overview for this domain.
  await page.locator('.dv-body .dv-card').first().waitFor()
  await page.unroute(quotes)
  // Running and failed come from the profile status of each module.
  const statusUrl = site.origin + '/api/v1/workspaces/' + ws + '/domain-profile/status'
  const turn = async (state: 'running' | 'failed') =>
    page.route(statusUrl, async (route) => {
      const response = await route.fetch({ maxRedirects: 0 })
      const status = DomainStatus.parse(await response.json())
      const since = Date.now() - 60000
      await route.fulfill({
        response,
        json: {
          ...status,
          running: state === 'running',
          modules: status.modules.map((m) =>
            m.state === 'missing' && m.module !== 'gap'
              ? { ...m, state, since, reason: state === 'failed' ? 'rejected' : null }
              : m,
          ),
        },
      })
    })
  await turn('running')
  await page.reload()
  await page.locator('.page-head').getByRole('button', { name: 'Abruf läuft' }).waitFor()
  await page
    .getByText(/^Läuft seit /)
    .first()
    .waitFor()
  await page.unroute(statusUrl)
  await turn('failed')
  // The running status polls on its own and picks up the failure.
  await page.getByText('Fehlgeschlagen', { exact: true }).first().waitFor({ timeout: 20000 })
  await page
    .getByRole('button', { name: /^Erneut versuchen · / })
    .first()
    .waitFor()
  // The reason reads in plain words on the card.
  await page.locator('[title^="Der Datenanbieter hat den Auftrag abgelehnt"]').first().waitFor()
  assert.equal(await page.locator('.page-head').getByRole('button', { name: 'Abruf läuft' }).count(), 0)
  await page.screenshot({ path: shots + 'fehlgeschlagen-hell.png', fullPage: true })
  await page.unroute(statusUrl)

  // Nothing saved: one card with what a fetch brings and costs.
  await open('&term=blumenhaus.example')
  await visible('Noch keine Marktdaten für blumenhaus.example')
  await titled()
  await page.getByRole('button', { name: /^Alles abrufen · / }).waitFor()
  await page.screenshot({ path: shots + 'leer-hell.png', fullPage: true })

  // Another workspace never reads this profile.
  const foreign = await page.request.post(
    site.origin + '/api/v1/workspaces/' + site.fixture.b + '/domain-profile/prices',
    {
      headers: {
        origin: site.origin,
        'X-Crawl-Session': data.identity.session,
        'X-Crawl-Access': own.accessRevision,
      },
      data: {
        domain: own.domain,
        group: 'keywords',
        market: { market: 'DE', language: 'de', device: 'desktop', engine: 'google', location: null },
      },
    },
  )
  assert.notEqual(foreign.status(), 200)
})
