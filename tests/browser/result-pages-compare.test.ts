// The own page beside the first ten results: choosing which page, watching it being read, what is
// usual among pages of the same kind and among all, and nothing that moves on the way.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from 'playwright'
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

await test('result pages: the own page beside the first ten results', async () => {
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
  const place = '?kwMarket=DE&kwLanguage=de&kwDevice=desktop'
  const asked = (path: string) => fake.asked.filter((entry) => entry.path === path)
  await page.setViewportSize({ width: 1440, height: 940 })

  // From the head of a result page. The page that ranks is taken, nothing has to be entered.
  await page.goto(base + '/hochbeet%20kaufen' + place)
  await main.locator('.srp-page').getByRole('link', { name: 'Vergleich', exact: true }).click()
  await main.getByText('Sieh, was die ersten zehn Treffer gemeinsam haben').waitFor()
  const address = new URL(page.url())
  assert.ok(decodeURIComponent(address.pathname).endsWith('/keywords/results/hochbeet kaufen/compare'))
  await main.getByText('Verglichen wird /hochbeete/ auf Platz 4. Kostenlos').waitFor()
  await verifyLayout(page, 'nothing compared')
  await accessibility(page)
  await shot(page, 'vergleich-leer-1440-hell', false)

  // While the pages are read, each says how far it is.
  fake.pace = 4
  await main.getByRole('button', { name: 'Vergleichen', exact: true }).click()
  const reading = main.locator('.srp-reading')
  await reading.getByText('Die Seiten werden gelesen').waitFor()
  assert.equal(await reading.getByRole('listitem').count(), 10)
  await reading.getByText('4 von 10 Seiten gelesen').waitFor()
  const height = async () => (await reading.boundingBox())?.height
  const before = await height()
  await verifyLayout(page, 'pages being read')
  await accessibility(page)
  await shot(page, 'vergleich-laeuft-1440-hell', false)
  await reading.getByText('8 von 10 Seiten gelesen').waitFor()
  await reading.getByText('Lesen per robots.txt verboten').waitFor()
  assert.equal(await height(), before)
  const card = main.locator('.srp-scales')
  await card.waitFor()
  assert.partialDeepStrictEqual(asked('comparison/start')[0]?.body, { fresh: false })

  // Shop pages alone say what is usual for a shop page.
  const lead = main.locator('.srp-lead')
  const basis = main.getByRole('group', { name: 'Womit vergleichen' })
  const same = basis.getByRole('button', { name: 'Nur Produktseiten (5)' })
  const all = basis.getByRole('button', { name: 'Alle (8)' })
  assert.equal(await same.getAttribute('aria-pressed'), 'true')
  const words = card.getByRole('img', { name: /^Wörter: deine Seite 640, üblich 1\.390,/ })
  await words.waitFor()
  // Guides stay in sight but do not count.
  assert.equal(await words.locator('.srp-mark').count(), 8)
  assert.equal(await words.locator('.srp-mark.out').count(), 3)
  const table = main.locator('.srp-table')
  const usual = table.locator('tfoot')
  assert.match((await usual.textContent()) ?? '', /Üblich bei Produktseiten1\.390/)
  // Why a page is what it is stands beside its kind.
  const row = (host: string) => table.getByRole('row').filter({ hasText: host })
  await row('gartenratgeber.example').getByText('Als Artikel ausgezeichnet').waitFor()
  await row('beetundbalkon.example').getByText('Viele Preise').waitFor()
  await row('terrassenbau-sued.example').getByText('Lesen per robots.txt verboten').waitFor()

  // No mark covers another, and nothing moves with another basis, outline or order.
  const marks = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.srp-scale svg')].map((scale) => {
        const at = [...scale.querySelectorAll('.srp-mark circle')].map((c) => {
          const { left, right } = c.getBoundingClientRect()
          return { left, right }
        })
        const { left, right } = scale.getBoundingClientRect()
        return {
          apart: at.every((mark, i) => !i || mark.left >= (at[i - 1]?.right ?? 0) - 0.5),
          inside: at.every((mark) => mark.left >= left - 1 && mark.right <= right + 1),
        }
      }),
    )
  const boxes = () =>
    page.evaluate(() => ({
      parts: [
        ...document.querySelectorAll(
          '.srp-compared > *, .srp-scale, .srp-topics > *, .srp-outlines ol, .srp-table tr, .srp-table th, .srp-compared .segment .btn',
        ),
      ].map((part) => {
        const box = part.getBoundingClientRect()
        return [box.x, box.y, box.width, box.height].map((v) => Math.round(v))
      }),
      page: [document.documentElement.scrollHeight, document.documentElement.clientWidth],
    }))
  const outline = main.getByRole('combobox', { name: 'Gliederung eines Treffers' })
  for (const width of [1440, 1280, 1100, 900, 390]) {
    await page.setViewportSize({ width, height: 940 })
    await page.waitForTimeout(150)
    await same.dispatchEvent('click')
    const still = await boxes()
    for (const scale of await marks()) assert.deepEqual(scale, { apart: true, inside: true })
    await all.dispatchEvent('click')
    assert.equal(await words.count(), 0)
    assert.deepEqual(await boxes(), still, `${width}: another basis moves something`)
    for (const scale of await marks()) assert.deepEqual(scale, { apart: true, inside: true })
    await outline.selectOption('6')
    assert.deepEqual(await boxes(), still, `${width}: another outline moves something`)
    await outline.selectOption('1')
    await verifyLayout(page, 'comparison ' + width)
    if (width < 1440 && width > 390) await shot(page, `vergleich-${width}-hell`)
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  await page.waitForTimeout(150)
  assert.match((await usual.textContent()) ?? '', /Üblicher Wert/)
  await shot(page, 'vergleich-alle-1440-hell')
  await same.click()
  await lead.getByText('Deine Seite liegt in 4 Punkten unter dem Üblichen.').waitFor()
  await accessibility(page)
  await shot(page, 'vergleich-1440-hell')
  await theme(page, true)
  await accessibility(page)
  await shot(page, 'vergleich-1440-dunkel')
  await theme(page, false)

  // Sorted in the head, what is usual stays the last row.
  await table.getByRole('button', { name: 'Wörter', exact: true }).click()
  // The most words first, the page nobody could read at the end.
  const sorted = await table.locator('tbody tr').allTextContents()
  assert.match(sorted[0] ?? '', /testurteil\.example/)
  assert.match(sorted[8] ?? '', /640/)
  assert.match(sorted[9] ?? '', /terrassenbau-sued\.example/)
  assert.match((await table.locator('tr').last().textContent()) ?? '', /Üblich bei/)

  // Another own page, found by a word or typed, starts a comparison of its own.
  fake.pace = 11
  await main.getByRole('button', { name: 'Andere Seite' }).click()
  await dialog.getByText('/ratgeber/hochbeet-befuellen/', { exact: true }).waitFor()
  const size = async () => {
    const box = await dialog.boundingBox()
    return [box?.width, box?.height]
  }
  const open = await size()
  await shot(page, 'vergleich-seite-1440-hell', false)
  const field = dialog.getByRole('searchbox', { name: 'Titel oder Adresse' })
  await field.fill('laerche')
  await dialog.getByText('/ratgeber/hochbeet-befuellen/', { exact: true }).waitFor({ state: 'detached' })
  assert.deepEqual(await size(), open, 'fewer suggestions, the same window')
  await field.fill('/magazin/')
  await dialog.getByRole('button', { name: 'Vergleichen · /magazin/' }).waitFor()
  assert.deepEqual(await size(), open)
  await accessibility(page)
  await field.fill('ratgeber')
  await dialog.getByRole('button', { name: 'Vergleichen · /ratgeber/hochbeet-befuellen/' }).click()
  await dialog.waitFor({ state: 'detached' })
  assert.partialDeepStrictEqual(asked('comparison/start').at(-1)?.body, {
    ...{ url: 'https://garten.example/ratgeber/hochbeet-befuellen/', fresh: true },
  })
  // Only three guides are among them, enough to say what is usual for a guide.
  await basis.getByRole('button', { name: 'Nur Ratgeber (3)' }).waitFor()

  // A page of no clear kind is compared with all, and the reason stands beside it.
  fake.compare('hochbeet kaufen', { kind: 'other' })
  await page.reload()
  await main.getByText('Es zählen alle, weil die Art deiner Seite nicht eindeutig ist.').waitFor()
  assert.equal(await basis.count(), 0)
  await row('garten.example').getByText('Widersprüchliche Merkmale').first().waitFor()
  await shot(page, 'vergleich-sonstiges-1440-hell')

  // What is missing becomes a task. One that was dismissed stays dismissed.
  fake.task = 'dismissed'
  await main.getByRole('button', { name: 'Als Aufgabe übernehmen' }).click()
  await page.getByText('Diese Aufgabe wurde schon verworfen.').waitFor()
  assert.partialDeepStrictEqual(asked('comparison/task')[0]?.body, { basis: 'all', locale: 'de' })
  fake.task = 'created'
  await main.getByRole('button', { name: 'Als Aufgabe übernehmen' }).click()
  await page.waitForURL(/[?/]/)
  await page.waitForURL((url) => !url.pathname.includes('/keywords/'))

  // No own page among the results: it is chosen right here.
  await page.goto(base + '/hochbeet%20bausatz/compare' + place)
  await main.getByText('Welche Seite vergleichen?').waitFor()
  await main.getByRole('button', { name: 'Seite wählen' }).click()
  const own = dialog.getByRole('button', { name: 'Vergleichen · /hochbeete/', exact: true })
  await own.waitFor()
  await windowEverywhere(page, 'own page')
  await own.click()
  await main.getByText('Deine Seite, kein Platz gefunden').waitFor()
  assert.equal(await table.locator('tbody tr').last().getAttribute('class'), 'row-marked')

  // Nothing looked up yet: the purchase with its price comes first.
  await page.goto(base + '/balkonkasten%20bepflanzen/compare' + place)
  await main.getByText('Zuerst die Treffer nachschlagen').waitFor()
  await main.getByRole('button', { name: 'Nachschlagen' }).click()
  await dialog.waitFor()
  assert.equal(asked('orders').length, 0)
  await dialog.getByRole('button', { name: 'Abbrechen' }).click()

  // Phone, and English.
  fake.compare('hochbeet kaufen')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(base + '/hochbeet%20kaufen/compare' + place)
  await card.waitFor()
  await verifyLayout(page, 'phone comparison')
  await accessibility(page)
  await shot(page, 'vergleich-390-hell')
  await theme(page, true)
  await shot(page, 'vergleich-390-dunkel')
  await page.setViewportSize({ width: 1440, height: 940 })
  await page.evaluate(() => localStorage.setItem('cf.lang', 'en'))
  await page.reload()
  await main.getByRole('heading', { name: 'Every result with its values' }).waitFor()
  await verifyLayout(page, 'English comparison')
  await shot(page, 'vergleich-1440-englisch')
  p.clean()
})
