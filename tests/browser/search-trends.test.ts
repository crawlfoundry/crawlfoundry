// Search trends in the browser with real rows: the table and the schedule show the same phrases
// in the same place, a phrase leads to its keyword, and buying names its price first.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { test } from 'node:test'
import { Client } from 'pg'
import { storeTrend } from '../trend-rows.ts'
import { pictures } from './browser.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { evaluationOrders, places } from './evaluation-orders.ts'
import { switchLanguage } from './language.ts'
import { product } from './product.ts'

const shots = '.agent-work/staging/search-trends/'
const now = new Date().getUTCMonth()
// Searched much more in some months, counted from the current one.
const season = (from: number, length: number, base: number, high: number, growth = 0) => {
  const months = new Map(
    Array.from({ length }, (_, n) => [((now + from + n) % 12) + 1, n === Math.floor(length / 2)]),
  )
  const last = new Date().getUTCFullYear()
  return (month: number, year: number) => {
    const peak = months.get(month)
    const value = peak === undefined ? base : peak ? high : high * 0.72
    return Math.round((value * (1 + growth * (year - last))) / 10) * 10
  }
}
const phrases = [
  ['weihnachtsbaum mit wurzel', season(0, 1, 700, 9900)],
  ['hochbeet', season(3, 4, 14_000, 60_500, 0.12)],
  ['hochbeet bauen', season(3, 3, 5_100, 27_100, 0.05)],
  ['rosen schneiden', season(2, 3, 2_400, 22_200, -0.06)],
  ['rasen vertikutieren', season(4, 2, 1_900, 14_800)],
  ['balkon bepflanzen', season(5, 2, 1_300, 8_100, 0.18)],
  ['gartenschere', season(0, 0, 5_400, 5_400, 0.02)],
  ['gartenplaner', season(0, 0, 1_900, 1_900, -0.11)],
] as const

await test('search trends: table, schedule, details, purchase and layout', async () => {
  await using p = await product()
  const { page, site, dialog, context } = p
  await mkdir(shots, { recursive: true })
  const release = (await page.locator('meta[name=cf-release]').getAttribute('content')) ?? ''
  const shop = await evaluationOrders(context, release, (ask) =>
    ask.kind === 'research.trends'
      ? [{ item: 'search_trend', quantity: ask.phrases.length, unit: 0.0004, fee: 0.05 }]
      : [],
  )
  const nav = page.getByRole('navigation', { name: 'Navigation' }).first()
  const overview = await nav.getByRole('link', { name: 'Übersicht', exact: true }).getAttribute('href')
  const base = site.origin + (overview ?? assert.fail()) + '/keywords'
  const main = page.getByRole('main')
  const theme = (value: 'light' | 'dark') =>
    page.evaluate((name) => (document.documentElement.dataset.theme = name), value)
  const shot = async (name: string) => {
    if (pictures) await page.screenshot({ path: shots + name + '.png' })
  }
  const looks = async (name: string) => {
    for (const mode of ['light', 'dark'] as const) {
      await theme(mode)
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 })
        await verifyLayout(page, `${name} ${mode} ${width}`)
        await shot(`${name}-${width}-${mode === 'dark' ? 'dunkel' : 'hell'}`)
      }
      await accessibility(page)
    }
    await theme('light')
    await page.setViewportSize({ width: 1440, height: 940 })
  }

  // Nothing yet: one field and one button, reached through the tab of the keyword research.
  await page.goto(base)
  await main
    .getByRole('tab', { name: 'Suchtrends' })
    .or(main.getByRole('link', { name: 'Suchtrends' }))
    .first()
    .click()
  await page.waitForURL((url) => url.pathname.endsWith('/keywords/trends'))
  await main.getByText('Sieh, wann danach gesucht wird').waitFor()
  await looks('leer')

  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  try {
    const id = await storeTrend(pg, site.fixture.a, 'einzelmonat', () => 55)
    await pg.query(
      "UPDATE data.search_trend SET months=$2,season='unknown',index='{}',strong='{}',year_change=NULL WHERE id=$1",
      [id, JSON.stringify([{ month: '2025-03', volume: 55 }])],
    )
    await page.reload()
    await main.getByText('55 (1 Monat)').waitFor()
    await main.getByRole('button', { name: 'einzelmonat', exact: true }).click()
    await dialog.getByText('März 2025 · 55 Suchen').waitFor()
    await page.keyboard.press('Escape')
    await pg.query('DELETE FROM data.search_trend WHERE id=$1', [id])
    for (const [phrase, volume] of phrases) await storeTrend(pg, site.fixture.a, phrase, volume)
  } finally {
    await pg.end()
  }
  await page.reload()
  const rows = main.locator('.tr-table tbody tr')
  await rows.nth(phrases.length - 1).waitFor()
  const names = () => main.locator('.tr-table .tr-phrase').allInnerTexts()
  // A running season is first, then what begins next. No season is last.
  const order = await names()
  assert.equal(order.length, phrases.length)
  assert.match(await rows.first().innerText(), /Saison läuft/)
  assert.match(await rows.nth(1).innerText(), /Jetzt vorbereiten/)
  assert.match(await rows.last().innerText(), /Jederzeit/)
  await looks('tabelle')

  // The other view shows the same phrases in the same places.
  const still =
    '.tr-table, .tr-table .bl2-bar, .tr-table .segments, .tr-table tbody tr, .tr-table thead, .pager'
  const before = await places(page, still)
  assert.ok(before.length > phrases.length + 2)
  await main
    .getByRole('radio', { name: 'Zeitplan' })
    .or(main.getByRole('button', { name: 'Zeitplan', exact: true }))
    .first()
    .click()
  await main.locator('.year-plan').first().waitFor()
  assert.deepEqual(await places(page, still), before)
  assert.deepEqual(await names(), order)
  assert.match(page.url(), /as=schedule/)
  await looks('zeitplan')
  await main
    .getByRole('radio', { name: 'Tabelle' })
    .or(main.getByRole('button', { name: 'Tabelle', exact: true }))
    .first()
    .click()
  await main.locator('.year-heat').first().waitFor()
  assert.deepEqual(await places(page, still), before)

  // Sorting in the head and the quick filter are part of the address.
  await main
    .getByRole('button', {
      name: 'Durchschnitt der gemessenen Monate in den letzten zwölf Monaten',
      exact: true,
    })
    .click()
  await page.waitForURL((url) => url.search.includes('average'))
  await assert.doesNotReject(main.locator('.tr-phrase').first().getByText('hochbeet').waitFor())
  const bar = '.tr-table .tr-ask, .tr-table .bl2-bar, .tr-table .segments, .tr-table thead'
  const wide = await places(page, bar)
  await main.getByRole('button', { name: /^Wächst/ }).click()
  await page.waitForURL((url) => url.search.includes('only=growing'))
  await rows.nth(3).waitFor({ state: 'detached' })
  assert.deepEqual(await places(page, bar), wide)
  await main.getByRole('button', { name: /^Alle/ }).click()
  await rows.nth(phrases.length - 1).waitFor()

  // A phrase that is no keyword yet shows its course, and one click saves it.
  await main.getByRole('button', { name: 'rosen schneiden', exact: true }).click()
  await dialog.getByText('Üblicher Verlauf im Jahr').waitFor()
  await dialog.locator('svg').first().waitFor()
  await looks('phrase')
  await dialog.getByRole('button', { name: 'In die Keyword-Datenbank übernehmen' }).click()
  await page.waitForURL((url) => url.pathname.includes('/keywords/k/'))
  await page.getByRole('heading', { name: 'rosen schneiden', level: 1 }).waitFor()
  // From now on the phrase leads there directly.
  await page.goBack()
  await main.getByRole('link', { name: 'rosen schneiden', exact: true }).click()
  await page.waitForURL((url) => url.pathname.includes('/keywords/k/'))
  await page.goBack()

  // Chosen phrases bring the actions for all of them.
  await rows.nth(phrases.length - 1).waitFor()
  const quiet = await places(page, still)
  await main.getByRole('checkbox', { name: 'hochbeet auswählen', exact: true }).check()
  await main.getByRole('checkbox', { name: 'hochbeet bauen auswählen', exact: true }).check()
  await main.getByText('2 ausgewählt').first().waitFor()
  assert.deepEqual(await places(page, still), quiet)
  await looks('auswahl')
  await main.getByRole('button', { name: 'In den Papierkorb' }).click()
  await rows.nth(phrases.length - 2).waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Rückgängig' }).click()
  await rows.nth(phrases.length - 1).waitFor()

  // The table already reads settings for keyword adoption. Fail both reads until the dialog shows why.
  const settings = '**/workspaces/*/settings'
  await page.route(settings, (route) => route.abort())
  await page.reload()
  const deliver = shop.hold()
  await main
    .getByRole('searchbox', { name: /Phrasen/ })
    .fill('gewächshaus, tomaten pflanzen, Gewächshaus')
  await main.getByRole('button', { name: 'Laden', exact: true }).click()
  const problem = dialog.getByRole('alert')
  await problem.getByText('Der Server antwortet nicht.').waitFor()
  await page.unroute(settings)
  await problem.getByRole('button', { name: 'Erneut versuchen' }).click()
  await dialog.getByLabel('Land').waitFor()
  await dialog.getByLabel('Sprache').waitFor()

  // The window has its size before the price arrives, and nothing is ordered without the click.
  const waiting = await places(page, 'dialog[open], dialog[open] .actions')
  await shot('kauf-laedt-1440-hell')
  deliver()
  const buy = dialog.getByRole('button', { name: /^Für höchstens/ })
  await buy.waitFor()
  assert.deepEqual(await places(page, 'dialog[open], dialog[open] .actions'), waiting)
  await looks('kauf')
  const ask = shop.asked.at(-1)
  assert.ok(ask?.kind === 'research.trends')
  assert.deepEqual(
    [ask.phrases, ask.market, ask.language],
    [['Gewächshaus', 'tomaten pflanzen'], 'DE', 'de'],
  )
  assert.equal(shop.bought.length, 0)
  await buy.click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(shop.bought.length, 1)
  await page.locator('.kd-toasts').getByText('Wird geladen').waitFor()
  await shot('laeuft-1440-hell')

  // The same page in English.
  shop.finish()
  await page.goto(site.origin + '/account')
  await switchLanguage(page, 'EN')
  await page.goto(base + '/trends?as=schedule')
  await main.getByText('Season', { exact: true }).first().waitFor()
  await looks('englisch-zeitplan')
  p.clean()
})
