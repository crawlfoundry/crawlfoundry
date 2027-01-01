import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { test } from 'node:test'
import type { Locator } from 'playwright'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { MarketQuote } from '@crawlfoundry/contracts/market-orders'
import { DomainStatus } from '@crawlfoundry/contracts/domain-profile'
import { verifyLayout } from './checks.ts'
import { product } from './product.ts'
import { seedProfiles } from './domain-view-seed.ts'
import { switchLanguage } from './language.ts'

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

await test('a failed pages report leaves three saved sections usable and retries only pages', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, dialog } = p
  const ws = site.fixture.a
  const domain = 'de.gartenwelt.example'
  const noPages = 'de.ohne-seiten.example'
  await seedProfiles(site.urls.migrate, ws, [
    {
      domain,
      scale: 1,
      seed: 56,
      ages: { ranked: 1, totals: 1, history: 0, rivals: 1 },
      rivals: rivals.slice(1, 3),
    },
    {
      domain: noPages,
      scale: 1,
      seed: 66,
      opened: ['domainOverview'],
      ages: { ranked: 1, pages: 0, totals: 1 },
      emptyPages: true,
      noVolume: true,
    },
  ])
  const api = site.origin + '/api/v1/workspaces/' + ws
  const quotes: string[] = []
  let attempts = 0
  let unresolvedGap = false
  let unavailable = false
  const prices = new Map<string, number | undefined>()
  await page.route(api + '/documents/buy-market', async (route) => {
    attempts++
    await route.abort()
  })
  await page.route(api + '/documents/quote-market', async (route) => {
    const response = await route.fetch({ maxRedirects: 0 })
    const quote = MarketQuote.parse(await response.json())
    quotes.push(quote.report?.type ?? 'ranked')
    await route.fulfill({ response })
  })
  await page.route(api + '/domain-profile/status', async (route) => {
    const response = await route.fetch({ maxRedirects: 0 })
    const status = DomainStatus.parse(await response.json())
    if (unavailable && status.domain === noPages) {
      status.canBuy = false
      status.blocked = null
      for (const m of status.modules) m.price = null
    }
    const gap = status.modules.find((m) => m.module === 'gap' && m.rival)
    if (unresolvedGap && gap) {
      gap.state = 'failed'
      gap.reason = 'unconfirmed'
      gap.price = null
      gap.retryCents = null
    }
    for (const m of status.modules) {
      if (m.module !== 'pages' || status.domain === noPages) continue
      const cents = m.price?.maximumCents
      prices.set(status.domain, cents)
      m.state = 'failed'
      m.reason = 'unreadable'
      m.since = Date.now() - 60000
      m.retryCents = cents ?? null
    }
    await route.fulfill({ response, json: status })
  })
  const open = async (term: string) => {
    const host = term.split('&')[0]!
    // A new hash keeps the document, so its network may count as idle before the
    // status is even asked. Wait for the answer that carries this domain's price.
    const answered = prices.has(host)
      ? undefined
      : page.waitForResponse((r) => {
          if (r.url() !== api + '/domain-profile/status') return false
          const { domain, group } = r.request().postDataJSON() as { domain: string; group: string }
          return domain === host && group === 'keywords'
        })
    await page.goto(
      site.origin +
        '/#/domain?site=' +
        ws +
        '&kwMarket=DE&kwLanguage=de&kwDevice=desktop&zeit=365&term=' +
        term,
    )
    await answered
    await page.waitForLoadState('networkidle')
    if (host === noPages) return ''
    const cents = prices.get(host)
    assert.ok(cents)
    return new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(cents / 100)
  }
  const close = async () => {
    await dialog.getByRole('button', { name: 'Abbrechen' }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(attempts, 0)
  }
  const checkPages = async () => {
    await dialog.locator('.dv-order-sum strong').filter({ hasText: /€/ }).waitFor()
    assert.deepEqual(quotes, ['pages'])
    assert.equal(await dialog.locator('input:checked').count(), 1)
    assert.ok(await dialog.getByRole('checkbox', { name: 'Top-Seiten', exact: true }).isChecked())
  }
  const price = await open(domain)
  await page.locator('.dv-body .dv-hero').waitFor()
  await page.getByRole('table', { name: 'Top-Keywords' }).locator('tbody tr').first().waitFor()
  assert.deepEqual(quotes, [])
  assert.equal(attempts, 0)
  const pages = page
    .locator('.dv-card')
    .filter({ has: page.getByRole('heading', { name: 'Top-Seiten' }) })
  await pages.getByRole('button', { name: price }).click()
  await checkPages()
  for (const name of ['Rankende Keywords', 'Kennzahlen', 'Monatsverlauf', 'Organische Wettbewerber'])
    assert.equal(await dialog.getByRole('checkbox', { name, exact: true }).count(), 0)
  // An unrelated missing report remains individually selectable.
  await dialog.getByRole('checkbox', { name: 'Top-Seiten', exact: true }).uncheck()
  await dialog.getByRole('checkbox', { name: 'Linkprofil', exact: true }).check()
  await dialog.locator('.dv-order-sum strong').filter({ hasText: /€/ }).waitFor()
  assert.deepEqual(quotes, ['pages', 'linkTotals'])
  assert.equal(await dialog.locator('input:checked').count(), 1)
  await close()
  // With nothing saved the failure stays in the start view. Its price and
  // default selection cover just the failed request, never every missing row.
  quotes.length = 0
  const retryPrice = await open('de.leer.example')
  await page.getByRole('button', { name: 'Erneut abrufen · ' + retryPrice }).click()
  await checkPages()
  await close()
  // An unconfirmed receipt is not a cheap or free retry of other competitors.
  unresolvedGap = true
  await open(domain + '&doTab=market')
  const gap = page
    .locator('.dv-card')
    .filter({ has: page.getByRole('heading', { name: 'Keyword-Lücke' }) })
  await gap.getByText('Fehlgeschlagen', { exact: true }).waitFor()
  assert.equal(await gap.getByRole('button', { name: /^Erneut versuchen/ }).count(), 0)
  // A paid, empty page list is neither missing nor inferred from other keywords.
  await open(noPages)
  await pages.getByText(/^Keine Einträge · Stand /).waitFor({ timeout: 5000 })
  assert.equal(await pages.getByRole('table').count(), 0)
  assert.equal(await pages.getByRole('button', { name: /abrufen|versuchen/i }).count(), 0)
  await open(noPages + '&doTab=opportunities')
  await page
    .getByText('Für diese Auswahl gibt es keine Keywords mit Suchvolumen auf den ersten 50 Plätzen.')
    .waitFor()
  assert.equal(await page.getByRole('img', { name: 'Wo liegt das Potenzial?' }).count(), 0)
  unavailable = true
  await page.goto('about:blank')
  await open(noPages + '&doTab=history')
  await page
    .locator('.dv-missing')
    .getByRole('button', { name: 'Domain und Markt wählen' })
    .first()
    .waitFor()
  assert.deepEqual(quotes, ['pages'])
  assert.equal(attempts, 0)
})

await test('domain overview: tabs as addresses, full lists, steady switchers, own fetch before the full view, card states', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true, open: false })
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
  // The page title always stays visible in the top bar.
  const titled = async () => {
    const title = page.locator('.trail h1')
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
  // What moved in the last month, gains and losses each split in two.
  const moves = card('Netto-Bilanz').locator('.dv-moves')
  assert.deepEqual(await moves.locator('dt').allInnerTexts(), [
    ...['Gestiegen', 'Neu', 'Gefallen', 'Verloren'],
  ])
  for (const value of await moves.locator('dd').allInnerTexts()) assert.match(value, /^\d+$/)
  assert.equal(await card('Netto-Bilanz').locator('.dv-fig pattern').count(), 2, 'two striped halves')
  await theme(true)
  await page.screenshot({ path: shots + 'history-dunkel.png', fullPage: true })
  await theme(false)
  await page.setViewportSize({ width: 375, height: 900 })
  await verifyLayout(page, 'domain history 375')
  await page.screenshot({ path: shots + 'history-375-hell.png', fullPage: true })
  await page.setViewportSize({ width: 1440, height: 940 })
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

  // Without a period the header and the figures both use one month.
  const trend = page.waitForRequest('**/domain-profile/trends')
  await page.goto(site.origin + '/#/domain?site=' + ws + '&kwMarket=DE&kwLanguage=de')
  await page.getByRole('button', { name: '1 Monat', pressed: true, exact: true }).waitFor()
  const { from, to } = (await trend).postDataJSON() as { from: string; to: string }
  assert.equal(Date.parse(to) - Date.parse(from), 30 * 86400000)

  // Seven days: the axis keeps to the period.
  await page.goto(site.origin + '/#/domain?site=' + ws + '&kwMarket=DE&kwLanguage=de&zeit=7')
  await page.waitForLoadState('networkidle')
  await page.locator('.dv-body .dv-card').first().waitFor()
  await page.screenshot({ path: shots + 'overview-7t-hell.png', fullPage: true })

  // Lists: the card shows what fits, "All" opens the keyword window in place.
  await open('')
  await card('Top-Keywords')
    .getByRole('button', { name: /^Alle / })
    .click()
  await page.getByRole('dialog', { name: /^Alle rankenden Keywords · / }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  // Only an opportunity of this website may open a task. Repeating it keeps the task.
  for (const ownSite of [true, false]) {
    await open('&doTab=opportunities' + (ownSite ? '' : '&term=' + rivals[0]))
    await page.getByRole('img', { name: 'Wo liegt das Potenzial?' }).waitFor()
    const opportunities = card('Chancen-Keywords')
    await opportunities.getByRole('columnheader', { name: /Seite/ }).waitFor()
    await opportunities.getByRole('button', { name: /^Alle / }).click()
    const window = page.getByRole('dialog', { name: /^Chancen-Keywords/ })
    await window.locator('tbody').getByRole('checkbox').first().check()
    const action = page.getByRole('button', { name: /^Aufgabe( anlegen)?$/ })
    if (ownSite) {
      await action.click()
      await window.getByText('Aufgabe angelegt').waitFor()
      await action.click()
      await window.getByText('Diese Aufgabe gibt es schon.').waitFor()
    } else {
      assert.equal(await action.count(), 0)
    }
    await page.keyboard.press('Escape')
    await window.waitFor({ state: 'hidden' })
  }
  // The rankings tab holds the full list with a pager.
  await open('&doTab=rankings')
  const lossCard = card('Bewegungen')
  await lossCard.getByRole('button', { name: /^Verloren ·/ }).click()
  const losses = page.getByRole('dialog', { name: 'Verlorene Keywords' })
  await losses.getByText('Dir fehlt eine frühere, vergleichbare Liste.').waitFor()
  await page.keyboard.press('Escape')
  await losses.waitFor({ state: 'hidden' })
  for (const [heading, item] of [
    ['Bezahlte Suche', 'Anzeigen-Keywords'],
    ['Bewegungen', 'Verlorene Keywords'],
  ] as const) {
    await card(heading)
      .getByRole('button', { name: /^Abrufen ·/ })
      .click()
    const preview = page.getByRole('dialog')
    await preview.locator('.dv-order-sum strong').filter({ hasText: /€/ }).waitFor()
    assert.equal(await preview.locator('input:checked').count(), 1)
    assert.ok(await preview.getByRole('checkbox', { name: item }).isChecked())
    await preview.getByRole('button', { name: 'Abbrechen' }).click()
    await preview.waitFor({ state: 'hidden' })
  }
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
  const wide = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.dv-card .dv-table')]
        .filter((n) => n.scrollWidth > n.clientWidth + 1)
        .map((n) => n.closest('.dv-card')?.querySelector('h2')?.textContent),
    )
  assert.deepEqual(await wide(), [], 'no table in a card scrolls sideways')

  // On a phone the switcher changes the number beside each competitor.
  await page.setViewportSize({ width: 375, height: 900 })
  const reading = (title: string) =>
    card(title).locator('tbody tr').first().locator('td:visible').last().innerText()
  for (const [view, numbers] of [
    ['Gewinnt gerade', /^[\d.]+ gewonnen · [\d.]+ verloren$/],
    ['Steht vorne', /^Du [\d.]+ · Wettbewerber [\d.]+$/],
    ['Gemeinsam', /^[\d.]+$/],
  ] as const) {
    await card('Wettbewerber')
      .getByRole('radio', { name: view })
      .or(card('Wettbewerber').getByRole('button', { name: view, exact: true }))
      .first()
      .click()
    assert.match((await reading('Wettbewerber')).trim(), numbers)
    assert.ok(!(await wide()).includes('Wettbewerber'), view + ' fits on a phone')
  }
  // No number is cut at the edge of its card or leaves its tile.
  const cut = (area: Locator) =>
    area.evaluateAll((nodes) =>
      nodes
        .filter((node) => {
          const range = document.createRange()
          range.selectNodeContents(node)
          const { left, right } = range.getBoundingClientRect()
          for (let box = node.parentElement; box; box = box.parentElement) {
            const edge = box.getBoundingClientRect()
            const style = getComputedStyle(box)
            const tile = box.matches('.dv-kpi')
            if (!tile && style.overflowX === 'visible') continue
            const start = edge.left + (tile ? parseFloat(style.paddingLeft) : 0)
            const end = edge.right - (tile ? parseFloat(style.paddingRight) : 0)
            if (left < start - 1 || right > end + 1) return true
          }
          return false
        })
        .map((node) => node.textContent),
    )
  // A point of the field opens its comparison by keyboard as well.
  await card('Positionierung im Feld').locator('.dv-bubble[role=button]:not(.self)').first().focus()
  await page.keyboard.press('Enter')
  await page.waitForURL(/duel/)
  await open('')
  for (const title of ['Top-Keywords', 'Top-Seiten']) {
    const numbers = card(title).locator('tbody td.number:visible')
    await numbers.first().waitFor()
    assert.deepEqual(await cut(numbers), [], title + ' shows whole numbers on a phone')
  }
  const figures = page.locator('.dv-kpi .dv-num:visible')
  await figures.first().waitFor()
  assert.deepEqual(await cut(figures), [], 'key figures stay inside their tile on a phone')
  // Page movements show the balance and what it is made of.
  await open('&doTab=rankings')
  await card('Seiten-Bewegungen').locator('tbody tr').first().waitFor()
  assert.match(
    (await reading('Seiten-Bewegungen')).trim(),
    /^[+−-]?[\d.]+\s+[\d.]+ gewonnen · [\d.]+ verloren$/,
  )
  assert.ok(!(await wide()).includes('Seiten-Bewegungen'), 'page movements fit on a phone')
  await page.setViewportSize({ width: 1440, height: 940 })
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
  // The same in English, with the same height.
  const row = page.locator('.page-head')
  const stale = await row.boundingBox()
  await switchLanguage(page, 'EN')
  await row.getByRole('link', { name: 'Checks', exact: true }).waitFor()
  assert.equal(await row.locator('.tabs-more:not(.tabs-over)').count(), 0, 'English keeps every tab')
  assert.deepEqual(await row.boundingBox(), stale)
  await titled()
  await row.screenshot({ path: shots + 'kopf-veraltet-1440-englisch.png' })
  await open('')
  await page.locator('.dv-body .dv-card').first().waitFor()
  assert.equal(await row.locator('.tabs-more:not(.tabs-over)').count(), 0)
  await row.screenshot({ path: shots + 'kopf-1440-englisch.png' })
  await switchLanguage(page, 'DE')
  await row.getByRole('link', { name: 'Prüfungen', exact: true }).waitFor()
  await row.screenshot({ path: shots + 'kopf-1440-deutsch.png' })
  await open('&term=blumenwiese.example&doTab=market')
  await fetch.waitFor()
  await row.screenshot({ path: shots + 'kopf-veraltet-1440-deutsch.png' })

  // The confirmation lists each module with its price before anything is bought.
  await page.getByRole('button', { name: /^Aktualisieren · / }).click()
  const dialog = page.getByRole('dialog')
  await dialog.locator('.dv-order-sum strong').filter({ hasText: /€/ }).waitFor()
  // Only buyable sections are rows, current ones are one line, nothing scrolls sideways.
  await dialog.getByText(/^\d+ Bereiche? (vom|ab) .+ wiederverwendet$/).waitFor()
  const rows = await dialog.locator('.dv-order-lines li').count()
  assert.ok(rows > 0)
  assert.equal(await dialog.locator('.dv-order-lines input[type=checkbox]').count(), rows)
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
    const foot = await dialog.locator('.win-foot').boundingBox()
    const box = await dialog.boundingBox()
    assert.ok(foot && box && foot.x + foot.width <= box.x + box.width + 1, 'the foot fits at ' + width)
    // On wide screens market, sum and both buttons share one row.
    if (width >= 900) assert.ok(foot && foot.height < 70, 'the foot keeps one row at ' + width)
    await page.screenshot({ path: shots + 'kauf-dialog-' + width + '.png' })
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  await dialog.getByRole('button', { name: 'Abbrechen' }).click()

  // Saved parts from other areas open for free even when others cost money.
  await open('&term=' + rivals[3])
  await visible('Noch keine Marktdaten für ' + rivals[3])
  assert.ok((await page.locator('.es-parts li.ready').count()) >= 2)
  assert.match(
    (await page.locator('.es-parts li.ready').first().getAttribute('title')) ?? '',
    / vom .+ aus /,
  )
  await page.locator('.es-parts li[title^="Linkprofil vom "][title$=" aus Backlinks"]').waitFor()
  await page.getByRole('button', { name: 'Übersicht öffnen · kostenlos' }).waitFor()
  assert.equal(await page.locator('.dv-body').count(), 0)
  await page.screenshot({ path: shots + 'leer-teile-hell.png', fullPage: true })
  // The supplier accepts and still works on it: nothing is charged yet.
  const quotes = site.origin + '/api/v1/workspaces/' + ws + '/documents/quote-market'
  let quoteAttempts = 0
  await page.route(quotes, async (route) => {
    quoteAttempts++
    const response = await route.fetch({ maxRedirects: 0 })
    const quote = MarketQuote.parse(await response.json())
    await route.fulfill({
      response,
      json: { ...quote, pending: true, maximumCents: 0, documentId: null },
    })
  })
  const purchases = site.origin + '/api/v1/workspaces/' + ws + '/documents/buy-market'
  let purchaseAttempts = 0
  await page.route(purchases, async (route) => {
    purchaseAttempts++
    await route.abort()
  })
  await page.getByRole('button', { name: 'Übersicht öffnen · kostenlos' }).click()
  await page.locator('.dv-body .dv-hero').waitFor()
  assert.equal(quoteAttempts, 0)
  assert.equal(purchaseAttempts, 0)
  // A first fetch remains available for a domain without any saved reports.
  await open('&term=beet.example')
  await page.getByRole('button', { name: /^Alles abrufen · / }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Übersicht öffnen', exact: true }).click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  // The order opened the domain overview for this domain.
  await page.locator('.dv-body .dv-card').first().waitFor()
  await page.unroute(quotes)
  await page.unroute(purchases)
  assert.ok(quoteAttempts > 0)
  assert.equal(purchaseAttempts, 0)
  // Running and failed come from the profile status of each module.
  await open('&term=' + rivals[3])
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
  // Each status group polls on its own, so the header follows once the last one has failed too.
  await page
    .locator('.page-head')
    .getByRole('button', { name: 'Abruf läuft' })
    .waitFor({ state: 'detached', timeout: 20000 })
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
