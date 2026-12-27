// Where each website stood for a phrase, month by month: reached from the row, the selection
// bar and the head of a result page, lines switched on and off without anything moving, gaps
// told from months nobody fetched, and missing months with their price before the purchase.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { product } from './product.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { resultPages } from './result-pages-fixture.ts'

const shots = '.agent-work/staging/result-pages/'
const shot = (page: Page, name: string, fullPage = true) =>
  page.screenshot({ path: shots + name + '.png', fullPage })
const theme = (page: Page, dark: boolean) =>
  page.evaluate((d) => {
    document.documentElement.dataset.theme = d ? 'dark' : 'light'
  }, dark)

await test('result pages: the course of a phrase with a line for each website', async () => {
  await using p = await product()
  const { page, context, site, dialog } = p
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  assert.ok(release)
  const fake = resultPages(site.fixture.a, release, 'garten.example')
  await context.route('**/api/v1/workspaces/*/result-pages/**', fake.handle)
  await page.goto(site.origin + '/')
  const nav = page.getByRole('navigation', { name: 'Navigation' }).first()
  const overview = await nav.getByRole('link', { name: 'Übersicht', exact: true }).getAttribute('href')
  assert.ok(overview)
  const base = site.origin + overview + '/keywords/results'
  const main = page.getByRole('main')
  const list = main.locator('.srp-list')
  const panel = main.locator('.srp-course-panel')
  const title = (phrase: string) => main.getByRole('heading', { name: phrase, level: 1 }).waitFor()
  const place = '?kwMarket=DE&kwLanguage=de&kwDevice=desktop'
  await page.setViewportSize({ width: 1440, height: 940 })

  // From the row, and from the head of the page.
  await page.goto(base)
  await list.getByRole('link', { name: 'Verlauf von hochbeet kaufen' }).click()
  await title('hochbeet kaufen')
  const address = new URL(page.url())
  assert.ok(decodeURIComponent(address.pathname).endsWith('/keywords/results/hochbeet kaufen/history'))
  await panel.locator('.ca-line').first().waitFor()
  const views = main.getByRole('navigation', { name: 'Ansichten der Phrase' })
  assert.equal(await views.getByRole('link', { name: 'Verlauf' }).getAttribute('aria-current'), 'page')
  await main.getByRole('link', { name: 'Zurück zu den Treffern' }).click()
  await main.locator('.srp-page').getByRole('link', { name: 'Verlauf', exact: true }).click()
  await panel.locator('.ca-line').first().waitFor()

  // The own website and the five best stand on the chart, each with its name at the end.
  const chips = panel.getByRole('group', { name: 'Websites im Verlauf' })
  const on = () => chips.locator('[aria-pressed=true]').count()
  assert.equal(await on(), 6)
  assert.equal(await panel.locator('.ca-line').count(), 6)
  assert.equal(await panel.locator('.ca-line.own').count(), 1)
  assert.equal(await panel.locator('.ca-end.own').textContent(), 'garten')
  await panel.getByText('Lücke: nicht unter den ersten zehn. Grau: in diesem Monat').waitFor()
  assert.equal(await panel.locator('.ca-blank').count(), 2)
  await main.getByText(/^Stand .* Google Deutschland, Desktop, eine Ergebnisseite je Monat$/).waitFor()

  // Nothing moves, whatever is switched or how long the period is.
  const boxes = () =>
    page.evaluate(() => ({
      parts: ['.srp-course-panel', '.srp-sites', '.srp-course-chart', '.srp-foot', '.ca-plot'].map(
        (part) => {
          const box = (document.querySelector(part) ?? document.body).getBoundingClientRect()
          return [part, box.x, box.y, box.width, box.height].map((v) =>
            typeof v === 'number' ? Math.round(v * 10) / 10 : v,
          )
        },
      ),
      chips: [...document.querySelectorAll('.srp-site')].map((chip) => {
        const { x, y, width } = chip.getBoundingClientRect()
        return [x, y, width].map(Math.round)
      }),
      scale: [...document.querySelectorAll('.ca-grid')].map((line) => line.getAttribute('y1')),
      page: [document.documentElement.scrollHeight, document.documentElement.clientWidth],
    }))
  for (const width of [1440, 1100, 900]) {
    await page.setViewportSize({ width, height: 940 })
    await panel.locator('.ca-line').first().waitFor()
    await page.waitForTimeout(150)
    const before = await boxes()
    const names = await chips.locator('.srp-site').allInnerTexts()
    for (const at of [0, 2, 7, 9, 2, 0, 7, 9]) {
      const name = names[at] ?? ''
      await chips.getByRole('button', { name, exact: true }).dispatchEvent('click')
      assert.deepEqual(await boxes(), before, `${width}: ${name} moves something`)
    }
    assert.equal(await on(), 6)
    await verifyLayout(page, 'course ' + width)
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  await page.waitForTimeout(150)
  const still = await boxes()
  const period = main.getByRole('group', { name: 'Zeitraum' })
  await period.getByRole('button', { name: '3 Monate', exact: true }).click()
  await page.waitForURL(/[?&]range=3m/)
  assert.deepEqual(await boxes(), still, 'a shorter period moves nothing')
  await period.getByRole('button', { name: '12 Monate', exact: true }).click()
  await page.waitForURL((url) => !url.searchParams.has('range'))

  // Ten others at most, and the bar of the chart says why the next one is off.
  const others = chips.locator('.srp-site[aria-pressed=false]')
  for (let i = 0; i < 5; i++) await others.first().dispatchEvent('click')
  assert.equal(await on(), 11)
  assert.ok(await others.first().isDisabled())
  assert.match((await others.first().getAttribute('title')) ?? '', /Höchstens 10 andere/)
  const colours = await panel
    .locator('.ca-line')
    .evaluateAll((lines) => lines.map((line) => line.getAttribute('stroke')))
  assert.equal(new Set(colours).size, 11)
  await page.reload()
  await panel.locator('.ca-line').first().waitFor()
  // The same numbers as a table for everybody who does not see lines.
  const own = panel.getByRole('row', { name: /^garten\.example/ })
  assert.match((await own.textContent()) ?? '', /Nicht abgerufen/)
  await accessibility(page)
  await shot(page, 'verlauf-1440-hell', false)
  await theme(page, true)
  await accessibility(page)
  await shot(page, 'verlauf-1440-dunkel', false)
  await theme(page, false)
  // The hover reads the best first and calls a month without a page by its name.
  const plot = await panel.locator('.ca-plot').boundingBox()
  assert.ok(plot)
  await page.mouse.move(plot.x + plot.width * 0.4, plot.y + 100)
  const archive = 'Aus dem Archiv, ganzes Land, ohne Gerät'
  await panel.locator('.ca-tip').getByText(archive, { exact: false }).waitFor()
  assert.equal(await panel.getByRole('columnheader', { name: new RegExp(archive) }).count(), 6)
  await page.mouse.move(plot.x + plot.width * 0.6, plot.y + 100)
  const places = await panel.locator('.ca-tip span > b').allInnerTexts()
  const known = places.filter((text) => text !== '–').map(Number)
  assert.deepEqual(
    known,
    known.toSorted((a, b) => a - b),
  )
  await shot(page, 'verlauf-zeiger-1440-hell', false)
  await page.mouse.move(0, 0)
  const file = page.waitForEvent('download')
  await panel.getByRole('button', { name: 'Als Datei' }).click()
  assert.match((await file).suggestedFilename(), /result-history\.csv$/)

  // Missing months: a price with its maximum first.
  await panel.getByRole('button', { name: 'Fehlende Monate abrufen' }).click()
  await dialog.getByText('Alles ist aktuell').waitFor()
  await dialog.getByRole('button', { name: 'Abbrechen' }).click()

  // Without any month one sentence and one button.
  await page.goto(base + '/hochbeet%20bausatz/history' + place)
  await main.getByText('Sieh, wer bei dieser Suche auf- und absteigt').waitFor()
  await verifyLayout(page, 'empty course')
  await accessibility(page)
  await shot(page, 'verlauf-leer-1440-hell', false)
  await main.getByRole('button', { name: 'Verlauf abrufen' }).click()
  await dialog.getByText('Verlauf von einer Phrase').waitFor()
  await dialog.getByText(/Ganzes Land .*Deutschland.*ohne Gerät/).waitFor()
  await shot(page, 'verlauf-preis-1440-hell', false)
  assert.equal(fake.asked.filter(({ path }) => path === 'orders').length, 0)
  fake.patience = 2
  await dialog.getByRole('button', { name: /^Für höchstens/ }).click()
  await main.getByText('Der Verlauf wird geholt').waitFor()
  await panel.locator('.ca-line').first().waitFor()
  // The own place came from far behind, and no name at the end covers another.
  const tops = await panel
    .locator('.ca-end')
    .evaluateAll((names) => names.map((name) => name.getBoundingClientRect().top).sort((a, b) => a - b))
  assert.ok(
    tops.every((top, i) => !i || top - (tops[i - 1] ?? 0) >= 13),
    String(tops),
  )
  await shot(page, 'verlauf-weit-hinten-1440-hell', false)
  assert.partialDeepStrictEqual(fake.asked.find(({ path }) => path === 'orders')?.body, {
    ...{ kind: 'serp_history', maximumCents: 1, confirmed: true },
  })

  // Several phrases from the bar: one price for what is missing, then one after the other.
  await page.goto(base)
  const pick = (phrase: string) => list.getByRole('checkbox', { name: phrase + ' auswählen' }).check()
  await pick('hochbeet kaufen')
  await pick('pflanzkübel kaufen')
  await pick('gartencenter münchen')
  const bar = page.getByRole('region', { name: 'Ausgewählte Phrasen' })
  await bar.getByRole('button', { name: 'Verlauf' }).click()
  await title('hochbeet kaufen')
  await dialog.getByText('Verlauf von 2 Phrasen').waitFor()
  await dialog.getByRole('button', { name: 'Ohne Abruf ansehen' }).click()
  const together = main.getByRole('group', { name: 'Ausgewählte Phrasen' })
  await together.getByText('1 von 3').waitFor()
  assert.ok(await together.getByRole('button', { name: 'Vorige Phrase' }).isDisabled())
  await shot(page, 'verlauf-mehrere-1440-hell', false)
  await together.getByRole('link', { name: 'Nächste Phrase' }).click()
  await title('pflanzkübel kaufen')
  await together.getByText('2 von 3').waitFor()
  assert.equal(await dialog.count(), 0, 'the price is asked once')

  // Two devices at one market need just one history. A failed price stays visible.
  const desktop = fake.kept.find((row) => row.phrase === 'pflanzkübel kaufen')!
  fake.kept.push({ ...desktop, device: 'mobile' })
  await page.goto(base)
  const both = list.getByRole('checkbox', { name: desktop.phrase + ' auswählen' })
  await both.nth(0).check()
  await both.nth(1).check()
  const quotes = '**/result-pages/quotes'
  await page.route(quotes, (route) => route.abort(), { times: 1 })
  const asked = page.waitForRequest(quotes)
  await bar.getByRole('button', { name: 'Verlauf' }).click()
  assert.partialDeepStrictEqual((await asked).postDataJSON(), { phrases: [desktop.phrase] })
  await dialog.getByRole('button', { name: 'Erneut versuchen' }).click()
  await dialog.getByText('Verlauf von einer Phrase').waitFor()
  await dialog.getByRole('button', { name: 'Ohne Abruf ansehen' }).click()
  assert.equal(fake.asked.filter(({ path }) => path === 'orders').length, 1)
  fake.kept.pop()

  // Phone, and English.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(base + '/hochbeet%20kaufen/history' + place)
  await panel.locator('.ca-line').first().waitFor()
  await verifyLayout(page, 'phone course')
  await accessibility(page)
  await shot(page, 'verlauf-390-hell')
  await theme(page, true)
  await shot(page, 'verlauf-390-dunkel')
  await page.setViewportSize({ width: 1440, height: 940 })
  await page.evaluate(() => localStorage.setItem('cf.lang', 'en'))
  await page.reload()
  await panel.getByRole('heading', { name: 'Positions by month' }).waitFor()
  await verifyLayout(page, 'English course')
  await shot(page, 'verlauf-1440-englisch', false)
  p.clean()
})
