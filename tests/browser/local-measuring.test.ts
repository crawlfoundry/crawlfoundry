// Measuring a stored grid from its page: price, choice, balance, purchase, progress, result and
// refusal. One click buys exactly what is shown, and nothing around the button moves.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { AreaQuote, buildAreaPoints, MeasureShown } from '@crawlfoundry/contracts/documents'
import { exampleRates } from '../keyword-orders.ts'
import { altona, day, localRecords, mapsGrid, ranksOf, resultsOf, webGrid } from '../local-fixture.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { switchLanguage } from './language.ts'
import { product } from './product.ts'
import { theme } from './ranking-fixture.ts'

const words = [
  ...['gartencenter', 'pflanzen kaufen', 'gärtnerei', 'blumenerde', 'gartenmöbel', 'hochbeet kaufen'],
  ...['rollrasen', 'obstbäume', 'gartengeräte', 'grabpflege', 'baumschule', 'weihnachtsbaum'],
]
const boxes = (page: Page) =>
  page.evaluate(
    (selectors) =>
      selectors.map((part) => {
        const box = document.querySelector(part)?.getBoundingClientRect()
        return [part, ...(box ? [box.left, box.top + scrollY, box.width, box.height] : [])].join(' ')
      }),
    ['.lr-places', '.lr-course', '.lr-card', '.lr-tools', '.lr-keywords'],
  )
const spots = buildAreaPoints(altona.center, altona.radiusM, altona.grid)

async function measuring() {
  await using handles = new AsyncDisposableStack()
  const rates = exampleRates({ validUntil: Date.now() + 14 * day })
  const p = handles.use(await product({ keywordRates: rates }, undefined, undefined, { open: false }))
  const records = handles.use(await localRecords(p.site))
  await records.balance(2460)
  const { page, site } = p
  const documents = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/documents/'
  // The words a customer reads, not those of the simulated account.
  const real = (quote: AreaQuote): AreaQuote => ({ ...quote, simulated: false })
  const state = { twist: real, quotes: [] as AreaQuote[], bought: [] as MeasureShown[] }
  await page.route(documents + 'preview-area-now', async (route) => {
    const response = await route.fetch()
    if (!response.ok()) return route.fulfill({ response })
    const quote = state.twist(AreaQuote.parse(await response.json()))
    state.quotes.push(quote)
    return route.fulfill({ response, json: quote })
  })
  page.on('request', (request) => {
    if (request.url() === documents + 'measure-area')
      state.bought.push(MeasureShown.parse(request.postDataJSON()))
  })
  const kept = handles.move()
  return {
    ...{ p, page, site, records, documents, real, state },
    url: site.origin + '/#/gebiet?site=' + site.fixture.a,
    tools: page.locator('.lr-tools'),
    bar: page.getByRole('region', { name: 'Aktionen für die Auswahl' }),
    all: page.getByRole('button', { name: 'Alle messen' }),
    tick: (phrase: string, on = true) =>
      page.getByRole('checkbox', { name: phrase + ' auswählen' }).setChecked(on),
    [Symbol.asyncDispose]: () => kept.disposeAsync(),
  }
}

await test('a stored grid is measured from its list, for all keywords or for some of them', async () => {
  await using t = await measuring()
  const { p, page, records, state, real, tools, bar, all, tick } = t
  const now = Date.now()
  const last: string[] = []
  for (const [i, phrase] of words.entries()) {
    if (i < 3) await records.keep(webGrid(phrase, now - 9 * day + i, ranksOf(i)))
    last.push(await records.keep(webGrid(phrase, now - 2 * day - i * 1000, ranksOf(i + 1))))
  }
  const plan = await records.grid({ keywords: words, devices: ['mobile', 'desktop'] })
  await records.run(plan.id, { at: now - 2 * day, documents: last })
  const says = (text: string | RegExp) => tools.getByText(text).first().waitFor()

  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(t.url)
  await all.waitFor()
  const price = tools.getByRole('button', { name: /^höchstens/ })
  await price.waitFor()
  const everything = state.quotes.at(-1)!
  assert.equal(everything.unitCount, 600)
  await page.waitForLoadState('networkidle')
  const before = await boxes(page)
  const still = async (what: string) => assert.deepEqual(await boxes(page), before, what)
  await verifyLayout(page, 'local list')

  // Quantity, unit price, payer, balance and validity open above the page.
  await price.click()
  const details = page.locator('.lr-price-details:visible')
  await details.getByText('600 Abfragen').first().waitFor()
  await details
    .getByText('Jede Abfrage ist neu. Auch Punkte und Suchen ohne Treffer werden berechnet.', {
      exact: true,
    })
    .waitFor()
  await details
    .getByText(/^Guthaben von /)
    .first()
    .waitFor()
  await details.getByText('24,60 €', { exact: false }).first().waitFor()
  await accessibility(page)
  await still('details open')
  await page.keyboard.press('Escape')

  // Some keywords only. Their own price stands at their own button.
  for (const phrase of words.slice(0, 4)) await tick(phrase)
  await bar.getByText('4 ausgewählt').first().waitFor()
  await tick(words[4]!)
  await bar.getByText('5 ausgewählt').first().waitFor()
  const some = bar.getByRole('button', { name: /^Neu messen.*höchstens/ })
  await some.waitFor()
  assert.equal(state.quotes.at(-1)!.unitCount, 250)
  await accessibility(page)
  await still('some chosen')
  // Going back to a choice uses the offer it already had.
  const known = state.quotes.length
  await tick(words[4]!, false)
  await bar.getByText('4 ausgewählt').first().waitFor()
  await tick(words[4]!)
  await some.waitFor()
  assert.ok(state.quotes.length <= known + 1)

  // Not enough balance, no price, and an expired one.
  state.twist = (quote) => {
    const rest = real(quote)
    return {
      ...{ ...rest, reason: 'balance' },
      availability: rest.availability && {
        ...{ ...rest.availability, reason: 'balance' },
        availableCents: 12 as never,
      },
    }
  }
  await tick('rollrasen')
  await bar.getByText('Das Guthaben reicht nicht').first().waitFor()
  assert.equal(await some.count(), 0)
  await still('short balance')
  await accessibility(page)
  state.twist = (quote) => ({ ...real(quote), validUntil: 1 })
  await tick('obstbäume')
  await bar.getByText('Der Preis ist abgelaufen').first().waitFor()
  assert.equal(await some.count(), 0)
  state.twist = real
  await bar.getByRole('button', { name: 'Erneuern' }).click()
  await some.waitFor()
  assert.equal(state.quotes.at(-1)!.unitCount, 350)
  await tick('rollrasen', false)
  await tick('obstbäume', false)
  await bar.getByText('5 ausgewählt').first().waitFor()
  await some.waitFor()

  // One click buys exactly the price that is shown.
  const shown = state.quotes.findLast(({ unitCount }) => unitCount === 250)!
  await some.click()
  await says('Messung startet')
  assert.equal(state.bought.length, 1)
  const order = state.bought[0]!
  assert.deepEqual(
    [order.offerId, order.maximumCents, order.keywords, order.devices, order.confirmed],
    [shown.offerId, shown.maximumCents, words.slice(0, 5), ['mobile', 'desktop'], true],
  )
  // Nothing can be bought a second time while it is open.
  assert.equal(await all.count(), 0)
  await still('waiting')
  const { rows } = await records.admin.query<{ id: string }>(
    'SELECT id FROM jobs.area_schedule WHERE source=$1',
    [plan.id],
  )
  const copy = rows[0]!.id
  await records.admin.query(
    `UPDATE jobs.area_schedule SET state='complete',next_at=NULL,admitted=1 WHERE id=$1`,
    [copy],
  )
  const open = await records.run(copy, {
    ...{ state: 'running', at: now },
    polled: spots.slice(0, 17).map((point) => ({ point: { ...point, urls: resultsOf(2) } })),
  })
  await says('Messung läuft')
  await says('17 von 250 Punkten')
  await still('running')
  // What is measured so far stands in the list right away.
  const row = page.locator('.lr-keywords tbody tr').filter({ hasText: 'gartencenter' })
  assert.equal(await row.locator('.lr-mini .wait').count(), 8)
  await row.getByText('17/17').first().waitFor()
  await accessibility(page)
  await theme(page, true)
  await accessibility(page)
  await theme(page, false)
  // Leaving the page loses nothing.
  await page.reload()
  await says('17 von 250 Punkten')

  const fresh: string[] = []
  for (const [i, phrase] of words.slice(0, 5).entries())
    for (const device of ['mobile', 'desktop'] as const)
      fresh.push(await records.keep(webGrid(phrase, Date.now() - i, ranksOf(i + 5), { device })))
  await records.settle(open, fresh, 31)
  await page.getByText(/^Messung fertig\. Berechnet: 0,31/).waitFor()
  await all.waitFor()
  await still('finished')
  await page.locator('.lr-mini .wait').first().waitFor({ state: 'detached' })

  // A run without a result says so with its cost and reference, and the price is shown again.
  const failed = await records.part(plan.id, words.slice(0, 5))
  await records.run(failed, { state: 'failed', at: Date.now() + 1000 })
  await page.reload()
  const failure = page.getByRole('alert')
  await failure.getByText('Kein Ergebnis').waitFor()
  await failure.getByText('Berechnet: 0,31', { exact: false }).waitFor()
  await failure.getByText('Referenz ' + failed.slice(0, 8)).waitFor()
  await all.waitFor()
  await accessibility(page)

  // A phone and English.
  await page.setViewportSize({ width: 390, height: 844 })
  await all.waitFor()
  await verifyLayout(page, 'local list 390')
  await accessibility(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await switchLanguage(page, 'EN')
  await page.getByRole('button', { name: 'Measure all' }).waitFor()
  await page.getByText('No result').first().waitFor()
  p.clean()
})

await test('one keyword is measured from its map and shows every point as it arrives', async () => {
  await using t = await measuring()
  const { p, page, records, state, documents, tools } = t
  const now = Date.now()
  const some = words.slice(0, 3)
  const last: string[] = []
  for (const [i, phrase] of some.entries())
    last.push(await records.keep(webGrid(phrase, now - 2 * day - i, ranksOf(i))))
  const plan = await records.grid({ keywords: some })
  await records.run(plan.id, { at: now - 2 * day, documents: last })
  const pins = page.locator('.lr-map .lr-pin')
  const again = tools.getByRole('button', { name: 'Neu messen' })

  await page.goto(t.url + '&areaDoc=' + last[1])
  await pins.nth(24).waitFor()
  await again.waitFor()
  await tools.getByRole('button', { name: /^höchstens/ }).waitFor()
  assert.equal(state.quotes.at(-1)!.unitCount, 25)
  // All keywords are one step away, with their own price.
  await page.getByRole('button', { name: 'Mehrere messen' }).click()
  await page.getByRole('button', { name: /^Alle 3 Suchbegriffe.*höchstens/ }).waitFor()
  await page.getByRole('button', { name: /^Nur „pflanzen kaufen“.*höchstens/ }).waitFor()
  await accessibility(page)
  await page.keyboard.press('Escape')

  // Somebody changes the grid at the same moment: the server refuses the old price.
  await page.route(
    documents + 'measure-area',
    async (route) => {
      await records.admin.query('UPDATE jobs.area_schedule SET version=version+1 WHERE id=$1', [plan.id])
      await route.continue()
    },
    { times: 1 },
  )
  await again.click()
  await tools.getByText('Hier hat sich inzwischen etwas geändert.', { exact: false }).waitFor()
  await tools.getByRole('button', { name: 'Erneuern' }).click()
  await again.waitFor()
  const { rows: none } = await records.admin.query('SELECT id FROM jobs.area_schedule WHERE source=$1', [
    plan.id,
  ])
  assert.equal(none.length, 0)

  await tools.getByRole('button', { name: /^höchstens/ }).waitFor()
  await again.click()
  await tools.getByText('Messung startet').waitFor()
  assert.deepEqual(state.bought.at(-1)?.keywords, ['pflanzen kaufen'])
  await page.locator('.lr-pin.wait').nth(24).waitFor()
  const { rows } = await records.admin.query<{ id: string }>(
    'SELECT id FROM jobs.area_schedule WHERE source=$1',
    [plan.id],
  )
  const copy = rows[0]!.id
  await records.admin.query(
    `UPDATE jobs.area_schedule SET state='complete',next_at=NULL,admitted=1 WHERE id=$1`,
    [copy],
  )
  // Seventeen answers are there, one of them without a result.
  const polled = spots.slice(0, 17).map((point, i) => ({
    point: { ...point, urls: i === 6 ? null : resultsOf(ranksOf(7)(i)) },
  }))
  const open = await records.run(copy, { state: 'running', polled })
  await tools.getByText('17 von 25 Punkten').waitFor()
  await page.locator('.lr-pin.wait').nth(8).waitFor({ state: 'detached' })
  assert.equal(await page.locator('.lr-pin.wait').count(), 8)
  await page.locator('.lr-kpis').getByText('Zwischenstand').first().waitFor()
  await page.locator('.lr-strip').getByText('läuft').waitFor()
  // The points of another keyword are not touched by it.
  await page.getByRole('button', { name: 'Nächster Suchbegriff' }).click()
  await page.locator('.lr-pin.wait').first().waitFor({ state: 'detached' })
  assert.equal(await pins.count(), 25)
  await page.getByRole('button', { name: 'Vorheriger Suchbegriff' }).click()
  await page.locator('.lr-pin.wait').nth(7).waitFor()
  await verifyLayout(page, 'local detail, running')
  await accessibility(page)

  // The result takes the place of the interim one by itself.
  const running = page.url()
  const fresh = await records.keep(webGrid('pflanzen kaufen', Date.now(), ranksOf(8)))
  await records.settle(open, [fresh], 13)
  await page.getByText(/^Messung fertig\. Berechnet: 0,13/).waitFor()
  await page.locator('.lr-pin.wait').first().waitFor({ state: 'detached' })
  await page.waitForURL((url) => url.href !== running)
  await page.locator('.lr-strip [aria-pressed=true]').getByText('läuft').waitFor({ state: 'detached' })
  await again.waitFor()

  await page.setViewportSize({ width: 390, height: 844 })
  await verifyLayout(page, 'local detail 390')
  await accessibility(page)
  p.clean()
})

await test('a first measurement stands on its map while it runs and when it brings nothing', async () => {
  await using t = await measuring()
  const { p, page, records, tools } = t
  const phrase = 'gartencenter'
  const plan = await records.grid({ keywords: [phrase] })
  const open = await records.run(await records.part(plan.id, [phrase]), { state: 'running' })
  await page.goto(t.url)
  await page.locator('.lr-keywords').getByRole('button', { name: phrase, exact: true }).click()
  await page.locator('.lr-pin.wait').nth(24).waitFor()
  await tools.getByText('0 von 25 Punkten').waitFor()
  // Nothing is measured yet, so no figure claims a zero and no strip shows a single measurement.
  const figures = page.locator('.lr-kpis .lr-value > strong')
  assert.deepEqual(await figures.allTextContents(), ['–', '–', '–'])
  assert.equal(await page.locator('.lr-strip').count(), 0)
  await verifyLayout(page, 'first measurement')

  await records.admin.query(
    `UPDATE jobs.area_run SET state='failed',cost_cents=0,settled_at=$2 WHERE id=$1`,
    [open, Date.now()],
  )
  const map = page.locator('.lr-map')
  await map.getByRole('alert').getByText('Kein Ergebnis').waitFor()
  assert.deepEqual([...new Set(await map.locator('.lr-pin').allTextContents())], ['–'])
  assert.equal(await page.locator('.lr-kpis, .lr-side, .lr-strip').count(), 0)
  await tools.getByRole('button', { name: 'Neu messen' }).waitFor()
  await verifyLayout(page, 'first measurement without a result')
  await accessibility(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await verifyLayout(page, 'first measurement without a result 390')
  p.clean()
})

await test('a date that has come blocks a second purchase, and a place without a grid leads to one', async () => {
  await using t = await measuring()
  const { p, page, records, state, all, tools } = t
  const now = Date.now()
  const id = await records.keep(webGrid('gartencenter', now - 2 * day, ranksOf(2)))
  const plan = await records.grid()
  await records.run(plan.id, { at: now - 2 * day, documents: [id] })
  // The worker is about to start it.
  await records.activate(plan.id, now - 1000)
  await page.goto(t.url)
  await tools.getByText('Messung startet').waitFor()
  await tools.getByText('0 von 25 Punkten').waitFor()
  assert.equal(await all.count(), 0)
  assert.equal(state.quotes.length, 0)
  // An ordinary date in the future leaves the button where it is.
  await records.activate(plan.id, now + 5 * day)
  await page.reload()
  await page.getByRole('button', { name: 'Neu messen' }).waitFor()
  await page
    .locator('.lr-place')
    .getByText(/^Nächste Messung /)
    .waitFor()

  const berlin = { center: { lat: 52.52, lon: 13.405 }, radiusM: 5000, grid: '3x3' as const }
  await records.keep(
    webGrid('gartenhaus', now - 60_000, ranksOf(1), { spot: berlin, location: 'Berlin' }),
  )
  await page.reload()
  await page
    .locator('.lr-place')
    .getByRole('button', { name: /^Berlin/ })
    .first()
    .click()
  await tools.getByRole('button', { name: 'Zeitplan anlegen' }).click()
  // It opens with what was measured there.
  await p.dialog.locator('bdi').getByText('gartenhaus').waitFor()
  await p.dialog.getByText('1 von 20').waitFor()
  await p.dialog.getByRole('button', { name: 'Weiter' }).click()
  const start = p.dialog.getByRole('region', { name: 'Starten' })
  await start.getByText('Berlin', { exact: true }).waitFor()
  await start.getByText('9 Punkte im Umkreis von 5 km').waitFor()
  p.clean()
})

await test('Google Maps is measured the same way', async () => {
  await using t = await measuring()
  const { p, page, records, state, all, tools } = t
  const now = Date.now()
  const own = await records.business()
  const some = words.slice(0, 3)
  const ids = await records.keepMaps(
    some.map((phrase, i) => mapsGrid(phrase, now - 2 * day - i, ranksOf(i, 20), own)),
  )
  const plan = await records.grid({ surface: 'maps', business: own, keywords: some, depth: 20 })
  await records.run(plan.id, { at: now - 2 * day, documents: ids })
  await page.goto(t.url + '&arSurface=maps')
  await all.waitFor()
  await tools.getByRole('button', { name: /^höchstens/ }).waitFor()
  assert.equal(state.quotes.at(-1)!.unitCount, 75)
  await verifyLayout(page, 'maps list')
  await accessibility(page)
  await all.click()
  await tools.getByText('Messung startet').waitFor()
  assert.deepEqual([state.bought.length, state.bought[0]?.keywords], [1, some])
  p.clean()
})
