// Result pages of any phrase in the browser against a test double of their API: nothing moves
// while phrases with 0, 9, 10, 11 and 20 results are read one after the other, the address
// names the phrase and its place, a purchase shows its maximum first, and removed phrases
// come back.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { samplePolar } from '../../tools/sample-payments.ts'
import { product } from './product.ts'
import { accessibility, verifyLayout, windowEverywhere } from './checks.ts'
import { resultPages } from './result-pages-fixture.ts'

const shots = '.agent-work/staging/result-pages/'
const shot = (page: Page, name: string, fullPage = true) =>
  page.screenshot({ path: shots + name + '.png', fullPage })
const theme = (page: Page, dark: boolean) =>
  page.evaluate((d) => {
    document.documentElement.dataset.theme = d ? 'dark' : 'light'
  }, dark)

await test('result pages: reading without a jump, buying, removing and layout', async () => {
  const sample = samplePolar()
  await using p = await product(undefined, undefined, undefined, { payments: sample.payments })
  const { page, context, site, dialog, accept } = p
  await sample.enable(site)
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  assert.ok(release)
  const fake = resultPages(site.fixture.a, release, 'garten.example')
  await context.route('**/api/v1/workspaces/*/result-pages/**', fake.handle)
  await page.goto(site.origin + '/')
  const nav = page.getByRole('navigation', { name: 'Navigation' }).first()
  const overview = await nav.getByRole('link', { name: 'Übersicht', exact: true }).getAttribute('href')
  assert.ok(overview)
  const base = site.origin + overview + '/keywords'
  const main = page.getByRole('main')
  const list = main.locator('.srp-list')
  const reading = main.locator('.srp-page')
  // Playwright would scroll the row into view, a person clicks what is visible.
  const open = (phrase: string) =>
    list.getByRole('link', { name: phrase, exact: true }).dispatchEvent('click')
  const headed = (phrase: string) => reading.getByRole('heading', { name: phrase, level: 2 }).waitFor()

  // The tab of the keyword research leads here, and the newest phrase is open at once.
  await page.goto(base)
  await main
    .getByRole('navigation', { name: 'Keyword-Recherche' })
    .getByRole('link', { name: 'Ergebnisseiten' })
    .click()
  await headed('hochbeet kaufen')
  assert.equal(new URL(page.url()).pathname, new URL(base).pathname + '/results')
  assert.equal(
    await nav.getByRole('link', { name: 'Keyword-Recherche' }).getAttribute('aria-current'),
    'page',
  )

  await shot(page, 'start', false)
  // Phrases with 0, 9, 10, 11 and 20 results: every box keeps its place and size.
  const boxes = () =>
    page.evaluate(() => {
      const parts = [
        '.srp-list',
        '.srp-page',
        '.srp-rows',
        '.srp-hits-column',
        '.srp-beside',
        '.srp-year',
        '.srp-foot',
      ]
      const box = (part: Element) => {
        const { x, y, width, height } = part.getBoundingClientRect()
        // Without a bar the content is as wide as with one.
        return [x, y, width, height, part.clientWidth].map((value) => Math.round(value * 10) / 10)
      }
      return {
        ...Object.fromEntries(
          parts.map((part) => [part, box(document.querySelector(part) ?? document.body)]),
        ),
        rows: [...document.querySelectorAll('.srp-row')].map(box),
        page: [document.documentElement.scrollHeight, document.documentElement.clientWidth],
      }
    })
  const phrases = [
    ['balkonkasten bepflanzen', 0],
    ['hochbeet bausatz', 9],
    ['hochbeet kaufen', 10],
    ['hochbeet lärche mit deckel und bewässerung für den balkon', 11],
    ['gartencenter münchen', 20],
  ] as const
  for (const width of [1440, 1280, 1100, 1000, 900]) {
    await page.setViewportSize({ width, height: 900 })
    let before: Awaited<ReturnType<typeof boxes>> | undefined
    for (const [phrase, hits] of [...phrases, ...phrases.toReversed()]) {
      await open(phrase)
      await headed(phrase)
      if (hits)
        await reading
          .locator('.srp-hits > li')
          .nth(hits - 1)
          .waitFor()
      else await reading.getByText('Google zeigt hier keine Treffer').waitFor()
      assert.equal(await reading.locator('.srp-hits > li').count(), hits)
      const now = await boxes()
      before ??= now
      assert.deepEqual(now, before, `${width}: ${phrase} moves something`)
    }
    await verifyLayout(page, 'result page ' + width)
    await shot(page, 'lesen-20-' + width + '-hell', false)
  }

  // The address names the phrase and its place in readable words and opens the same again.
  await page.setViewportSize({ width: 1440, height: 940 })
  await open('gartencenter münchen')
  const address = new URL(page.url())
  assert.ok(decodeURIComponent(address.pathname).endsWith('/keywords/results/gartencenter münchen'))
  assert.equal(address.searchParams.get('kwLocation'), 'Munich,Bavaria,Germany')
  await page.reload()
  await headed('gartencenter münchen')
  await reading.getByText('München, Mobil').waitFor()
  await reading.getByText('Eigene Position 7').waitFor()

  // Own hit marked, a page without its path says so, the chart keeps the year.
  await open('hochbeet kaufen')
  await headed('hochbeet kaufen')
  await reading.locator('.srp-body:not([aria-busy]) .srp-hits').waitFor()
  assert.equal(await reading.locator('.srp-hits > li.own').count(), 1)
  await reading.getByText('gartenratgeber.example').first().waitFor()
  assert.equal(await reading.locator('.srp-year .ca-line').count(), 1)
  await reading.getByRole('link', { name: 'Keyword öffnen' }).waitFor()
  await accessibility(page)
  await shot(page, 'lesen-1440-hell', false)
  await theme(page, true)
  await accessibility(page)
  await shot(page, 'lesen-1440-dunkel', false)
  await theme(page, false)

  // Every row has its own button for the course, and so have the bar and the head.
  assert.equal(
    await list.getByRole('link', { name: /^Verlauf von / }).count(),
    await list.locator('.srp-row').count(),
  )
  await reading.getByRole('link', { name: 'Verlauf', exact: true }).waitFor()

  // The search stays in the address and changes only the rows.
  await list.getByRole('searchbox').fill('holz')
  await page.waitForURL(/[?&]q=holz/)
  await list.getByRole('link', { name: 'pergola holz', exact: true }).waitFor()
  await list.getByRole('link', { name: 'hochbeet kaufen', exact: true }).waitFor({ state: 'detached' })
  assert.equal(await list.locator('.srp-row').count(), 6)
  await list.getByRole('searchbox').fill('gibt es nicht')
  await list.getByText('Keine Phrase gefunden').waitFor()
  await list.getByRole('searchbox').fill('')
  await list.locator('.srp-row').nth(20).waitFor()

  // Buying: phrases, then the price with its maximum, and only then the order.
  await main.getByRole('button', { name: 'Nachschlagen', exact: true }).click()
  const price = dialog.getByRole('button', { name: 'Preis ansehen' })
  assert.ok(await price.isDisabled())
  const lines = dialog.getByRole('textbox', { name: 'Phrasen, je Zeile eine' })
  await lines.fill(['Rosen', 'a'.repeat(181), 'Tulpen'].join('\n'))
  await dialog.getByText(/Eine Zeile ausgelassen/).waitFor()
  assert.match(await dialog.locator('#srp-count').innerText(), /2 Phrasen/)
  await dialog
    .getByRole('textbox', { name: 'Phrasen, je Zeile eine' })
    .fill('Frühbeet kaufen\nhochbeet kaufen, frühbeet kaufen\nfrühbeet holz')
  await dialog.getByText('3 Phrasen').waitFor()
  await dialog.getByText('Die Ortsliste ist noch nicht geladen.', { exact: true }).waitFor()
  const size = async () => {
    const box = await dialog.boundingBox()
    return [Math.round(box?.width ?? 0), Math.round(box?.height ?? 0)]
  }
  await verifyLayout(page, 'look up')
  const form = await size()
  await accessibility(page)
  await shot(page, 'nachschlagen-1440-hell', false)
  await windowEverywhere(page, 'nachschlagen-phrasen')
  assert.equal(fake.asked.filter(({ path }) => path === 'quotes').length, 0)
  await price.click()
  await dialog.getByText('0,02 €').first().waitFor()
  await dialog.getByText(/Eine Phrase ist aktuell/).waitFor()
  await verifyLayout(page, 'price')
  assert.deepEqual(await size(), form, 'the dialog keeps its size')
  await accessibility(page)
  await shot(page, 'preis-1440-hell', false)
  await windowEverywhere(page, 'nachschlagen-kosten')
  // Going back keeps the phrases, and an offer that still holds is not asked for again.
  await dialog.getByRole('button', { name: 'Zurück' }).click()
  await dialog.getByText('3 Phrasen').waitFor()
  await price.click()
  await dialog.getByText('0,02 €').first().waitFor()
  assert.equal(fake.asked.filter(({ path }) => path === 'quotes').length, 1)
  assert.equal(fake.asked.filter(({ path }) => path === 'orders').length, 0)
  fake.patience = 2
  await dialog.getByRole('button', { name: 'Für höchstens 0,02 € abrufen' }).click()
  await headed('Frühbeet kaufen')
  await reading.getByText('Die Ergebnisseite wird geholt').waitFor()
  await list.getByText('Unterwegs').first().waitFor()
  await shot(page, 'unterwegs-1440-hell', false)
  const bought = fake.asked.find(({ path }) => path === 'orders')
  assert.partialDeepStrictEqual(bought?.body, { kind: 'serps', maximumCents: 2, confirmed: true })
  assert.equal(bought?.key, bought?.body.id)
  await page.getByText('2 Phrasen sind da. Berechnet: 0,02 €.').waitFor()
  await reading.locator('.srp-hits > li').nth(9).waitFor()
  fake.patience = 1

  // A balance that is too low says so and offers the way out.
  fake.blocked = 'balance'
  await reading.getByRole('button', { name: 'Erneut nachschlagen' }).click()
  await dialog.getByText(/Das Guthaben reicht/).waitFor()
  assert.ok(await dialog.getByRole('button', { name: /^Für höchstens/ }).isDisabled())
  await verifyLayout(page, 'too low')
  await windowEverywhere(page, 'nachschlagen-guthaben')
  const before = fake.asked.filter(({ path }) => path === 'quotes').at(-1)
  const orders = fake.ordered.length
  await accept('Guthaben aufladen')
  await dialog.getByRole('textbox', { name: /Wunschbetrag in Euro/ }).fill('17')
  await accept('Betrag prüfen')
  const opened = context.waitForEvent('page')
  await accept('Weiter zu Polar')
  const provider = await opened
  await provider.getByText('Bezahlung nachstellen').click()
  await provider.getByText('Guthaben aufgeladen', { exact: true }).waitFor()
  await provider.close()
  await page.bringToFront()
  await dialog.getByText('Guthaben aufgeladen', { exact: true }).waitFor()
  await dialog.getByText('Danach verfügbar', { exact: true }).waitFor()
  await windowEverywhere(page, 'nachschlagen-aufgeladen')
  fake.blocked = null
  const renewed = page.waitForRequest('**/result-pages/quotes')
  await accept('Fertig')
  assert.deepEqual((await renewed).postDataJSON(), before?.body)
  await dialog
    .getByText(/^18,40\s*€$/)
    .first()
    .waitFor()
  await dialog
    .getByRole('button', { name: /^Für höchstens/ })
    .and(page.locator(':enabled'))
    .waitFor()
  assert.equal(fake.ordered.length, orders)
  await dialog.getByRole('button', { name: 'Abbrechen' }).click()

  // The bar of a selection floats above, nothing below it moves. Removed phrases come back.
  const still = await boxes()
  const pick = (phrase: string) => list.getByRole('checkbox', { name: phrase + ' auswählen' }).check()
  await pick('hochbeet kaufen')
  await pick('hochbeet bausatz')
  const bar = page.getByRole('region', { name: 'Ausgewählte Phrasen' })
  await bar.getByText('2 ausgewählt').first().waitFor()
  assert.deepEqual(await boxes(), still, 'the selection moves nothing')
  await accessibility(page)
  await shot(page, 'auswahl-1440-hell', false)
  const file = page.waitForEvent('download')
  await bar.getByRole('button', { name: 'Als Datei' }).click()
  assert.match((await file).suggestedFilename(), /result-pages\.csv$/)
  await bar.getByRole('button', { name: 'In den Papierkorb' }).click()
  await page.getByText('2 Phrasen liegen im Papierkorb.').waitFor()
  await list.getByRole('link', { name: 'hochbeet kaufen', exact: true }).waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Rückgängig' }).click()
  await list.getByRole('link', { name: 'hochbeet kaufen', exact: true }).waitFor()
  // Phrases of another place cannot be bought together, and the bar says why.
  await pick('hochbeet kaufen')
  await pick('gartencenter münchen')
  const again = bar.getByRole('button', { name: 'Erneut nachschlagen' })
  assert.ok(await again.isDisabled())
  assert.equal(
    await again.getAttribute('title'),
    'Geht nur für Phrasen mit gleichem Land, Ort und Gerät',
  )
  await bar.getByRole('button', { name: 'Auswahl aufheben' }).click()

  // A phrase from elsewhere that nobody looked up stands first and says what to do.
  await page.goto(base + '/results/regentonne?kwMarket=DE&kwLanguage=de&kwDevice=desktop')
  await headed('regentonne')
  await reading.getByText('Diese Phrase ist noch nicht nachgeschlagen').waitFor()
  assert.equal(await list.locator('.srp-row').first().getAttribute('class'), 'srp-row on')
  await shot(page, 'neu-1440-hell', false)

  // A phone shows the phrases or one page, never a page that changes below the list.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(base + '/results')
  await list.getByRole('link', { name: 'hochbeet kaufen', exact: true }).waitFor()
  assert.ok(!(await reading.isVisible()))
  await verifyLayout(page, 'phone list')
  await accessibility(page)
  await shot(page, 'liste-390-hell', false)
  await open('hochbeet kaufen')
  await headed('hochbeet kaufen')
  await reading.locator('.srp-hits > li').nth(9).waitFor()
  assert.ok(!(await list.isVisible()))
  await verifyLayout(page, 'phone page')
  await accessibility(page)
  await shot(page, 'lesen-390-hell')
  await theme(page, true)
  await shot(page, 'lesen-390-dunkel')
  await theme(page, false)
  await reading.getByRole('link', { name: 'Alle Phrasen' }).click()
  await list.getByRole('link', { name: 'hochbeet kaufen', exact: true }).waitFor()

  // Without any phrase one sentence and one button.
  await page.setViewportSize({ width: 1440, height: 940 })
  fake.kept.length = 0
  await page.goto(base + '/results')
  await main.getByText('Sieh nach, wer bei einer Suche vorne steht').waitFor()
  await verifyLayout(page, 'empty')
  await accessibility(page)
  await shot(page, 'leer-1440-hell', false)
  p.clean()
})
