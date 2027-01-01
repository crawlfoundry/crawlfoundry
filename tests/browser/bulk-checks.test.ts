// Checks of many domains in the browser with real rows: the table and the plot show the same
// targets, known domains are chosen instead of typed, and buying names its price first.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { test } from 'node:test'
import { Client } from 'pg'
import type { BulkKind } from '@crawlfoundry/contracts/agent/bulk-checks'
import { storeCheck, type CheckedRow } from '../check-rows.ts'
import { pictures } from './browser.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { evaluationOrders, places } from './evaluation-orders.ts'
import { switchLanguage } from './language.ts'
import { product } from './product.ts'

const shots = '.agent-work/staging/bulk-checks/'
const items = {
  search: 'bulk_search',
  authority: 'bulk_authority',
  domains: 'bulk_domains',
  links: 'bulk_links',
  spam: 'bulk_spam',
} as const satisfies Record<BulkKind, string>
const row = (
  target: string,
  ...[traffic, authority, domains, spam, days = 0]: [number, number, number, number, number?]
): CheckedRow => ({
  ...{ target, traffic, authority, domains, spam, days, keywords: Math.round(traffic / 9) },
})
const rivals = [
  row('gartenmagazin.example', 184_000, 61, 3120, 3),
  row('balkonfreunde.example', 41_200, 43, 620, 5),
  row('stadtgarten-blog.example', 12_400, 38, 410, 6),
  row('holzbau-nord.example', 5900, 41, 380, 4),
  row('beete-und-mehr.example', 180, 14, 45, 18),
]
const partners = [
  row('landlust-forum.example', 96_300, 54, 1840, 8),
  row('pflanzenhof.example', 72_800, 58, 1210, 4, 2),
  row('testurteil.example', 38_800, 66, 4050, 2, 2),
  row('gruenkraft.example', 21_700, 26, 240, 11, 7),
  row('wurzelwerk.example', 9800, 35, 330, 7),
  row('mein-hochbeet.example', 8600, 37, 290, 9, 2),
  row('link-verzeichnis24.example', 640, 12, 1960, 71, 2),
  row('gartentipps-kostenlos.example', 310, 9, 870, 64, 7),
  row('https://magazin.example/ratgeber/hochbeet-bauen-und-richtig-befuellen', 2400, 31, 96, 5),
  { target: 'neuer-garten.example' },
]
// Many ordinary ones, so the plot looks like a real one.
const fair = Array.from({ length: 60 }, (_, n) =>
  row(
    `aussteller-${n + 1}.example`,
    Math.round(10 ** (2 + ((n * 37) % 60) / 24 + (n % 7) / 10)),
    4 + ((n * 37) % 60),
    20 + n * 7,
    n % 9 === 0 ? 45 : n % 14,
    3,
  ),
)

await test('bulk checks: table, plot, choosing domains, purchase and layout', async () => {
  await using p = await product()
  const { page, site, dialog, context } = p
  await mkdir(shots, { recursive: true })
  const release = (await page.locator('meta[name=cf-release]').getAttribute('content')) ?? ''
  let fresh = false
  const shop = await evaluationOrders(context, release, (ask) =>
    ask.kind === 'domains.check' && !fresh
      ? (ask.figures ?? []).map((kind) => ({
          ...{ item: items[kind], quantity: ask.targets.length, unit: 0.0002, fee: 0.02 },
        }))
      : [],
  )
  const nav = page.getByRole('navigation', { name: 'Navigation' }).first()
  const overview = await nav.getByRole('link', { name: 'Übersicht', exact: true }).getAttribute('href')
  const base = site.origin + (overview ?? assert.fail()) + '/domain'
  const main = page.getByRole('main')
  const shot = async (name: string) => {
    if (pictures) await page.screenshot({ path: shots + name + '.png' })
  }
  const looks = async (name: string) => {
    for (const mode of ['light', 'dark'] as const) {
      await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), mode)
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 })
        await verifyLayout(page, `${name} ${mode} ${width}`)
        await shot(`${name}-${width}-${mode === 'dark' ? 'dunkel' : 'hell'}`)
      }
      await accessibility(page)
    }
    await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
    await page.setViewportSize({ width: 1440, height: 940 })
  }

  // Nothing yet: one sentence and one button.
  await page.goto(base + '/checks')
  await main.getByText('Viele Domains auf einmal vergleichen').waitFor()
  await looks('leer')

  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  try {
    const at = Date.now()
    for (const [i, { target }] of rivals.entries())
      await pg.query(
        `INSERT INTO data.competitor(workspace_id,host,state,sources,label,keywords,shared,created_at,updated_at,confirmed_at)
         VALUES($1,$2,'confirmed',ARRAY['manual'],NULL,400,$3,$4,$4,$4)`,
        [site.fixture.a, target, 90 - i * 11, at - i * 1000],
      )
    await storeCheck(pg, site.fixture.a, 1, 'Messe-Aussteller', fair)
    await storeCheck(pg, site.fixture.a, 2, 'Wettbewerber', rivals)
    await storeCheck(pg, site.fixture.a, 3, 'Linkpartner', partners)
  } finally {
    await pg.end()
  }
  await page.reload()
  const rows = main.locator('.dc-table tbody tr')
  const quick = main.locator('.dc-table .table-quick')
  await rows.nth(24).waitFor()
  await quick.getByRole('button', { name: /^Alle 75/ }).waitFor()
  const targets = () => main.locator('.dc-table .dc-target').allInnerTexts()
  assert.match((await targets())[0] ?? '', /gartenmagazin\.example/)
  await looks('tabelle')

  // Another list, another order: the head and the tools stay where they are.
  const head = '.dc-table, .dc-table .table-filters, .dc-table .segment, .dc-table thead'
  const place = async () =>
    (await places(page, head)).map((text, i) => (i ? text : text.split(' ').slice(0, 3).join(' ')))
  const still = await place()
  await main.getByRole('button', { name: /^Linkpartner/ }).click()
  await page.waitForURL((url) => url.search.includes('collection=Linkpartner'))
  await rows.nth(partners.length).waitFor({ state: 'detached' })
  assert.equal((await targets()).length, partners.length)
  assert.deepEqual(await place(), still)
  await looks('liste')
  await main
    .getByRole('button', { name: /Autorität/ })
    .first()
    .click()
  await page.waitForURL((url) => url.search.includes('authority'))
  await rows.first().filter({ hasText: 'testurteil.example' }).waitFor()
  assert.deepEqual(await place(), still)

  // The plot keeps the tools in place and shows every target with both figures.
  await main.getByRole('button', { name: 'Punktwolke', exact: true }).click()
  const points = main.getByRole('option')
  await points.nth(8).waitFor()
  assert.equal(await points.count(), 9)
  const tools = '.dc-table .table-filters, .dc-table .segment, .dc-table .table-quick'
  const bar = await places(page, tools)
  await quick.getByRole('button', { name: /^Alle 75/ }).click()
  await points.nth(60).waitFor()
  assert.equal((await places(page, tools)).length, bar.length)
  await main.getByText('Vorschläge').waitFor()
  await looks('wolke')
  const frame = '.dc-cloud, .dc-plot, .dc-side, .cloud svg, .dc-side-actions'
  const sizes = await places(page, frame)
  await main.getByRole('option', { name: /^gartenmagazin\.example/ }).click()
  await main.getByRole('option', { name: /^testurteil\.example/ }).click()
  await main.getByRole('option', { name: /^pflanzenhof\.example/ }).click()
  await main.getByRole('heading', { name: 'Ausgewählt' }).waitFor()
  assert.deepEqual(await places(page, frame), sizes)
  // The keyboard reaches the same points.
  const plot = main.getByRole('listbox')
  await plot.focus()
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await main.locator('.dc-side li').nth(3).waitFor()
  assert.deepEqual(await places(page, frame), sizes)
  await looks('wolke-auswahl')
  await main.getByRole('button', { name: 'Für Linkaufbau merken' }).click()
  await page.locator('.kd-toasts').getByText('4 Domains für Linkaufbau gemerkt').waitFor()
  await main.getByRole('button', { name: 'Nicht mehr merken' }).waitFor()

  // The selection is the same in the table.
  await main.getByRole('button', { name: 'Tabelle', exact: true }).click()
  await rows.nth(20).waitFor()
  await main.getByText('4 ausgewählt').first().waitFor()
  await main.locator('.dc-mark').nth(3).waitFor()
  await looks('auswahl')

  // From a selection the targets are there already. The window has its size from the start.
  const deliver = shop.hold()
  const picked = main.getByRole('region', { name: 'Auswahl' })
  await picked.getByRole('button', { name: /erneut prüfen$/i }).click()
  await dialog.getByText('4 Ziele ausgewählt').waitFor()
  // The list has the first page, the fields and the price share the next one.
  const next = dialog.getByRole('button', { name: 'Weiter' })
  const back = dialog.getByRole('button', { name: 'Zurück' })
  await next.click()
  await dialog.getByLabel('Land').waitFor()
  const size = 'dialog[open], dialog[open] .dc-picker, dialog[open] .actions'
  const waiting = await places(page, size)
  await shot('auswahl-laedt-1440-hell')
  deliver()
  const buy = dialog.getByRole('button', { name: /^Für höchstens/ })
  await buy.waitFor()
  assert.deepEqual(await places(page, size), waiting)
  const first = shop.asked.at(-1)
  assert.ok(first?.kind === 'domains.check')
  assert.deepEqual([first.targets.length, first.name], [4, 'Erneut geprüft'])
  await looks('erneut')
  await back.click()
  await dialog.getByRole('button', { name: 'Abbrechen' }).click()

  // A new check starts from known domains, every source in the same place.
  await main.getByRole('button', { name: 'Neue Prüfung' }).click()
  await dialog.getByText('gartenmagazin.example').waitFor()
  const empty = await places(page, size)
  await dialog.getByLabel('Alle auswählen').check()
  await dialog.getByText('5 Ziele ausgewählt').waitFor()
  await looks('neu')
  await next.click()
  await buy.waitFor()
  assert.deepEqual(await places(page, size), empty)
  await looks('neu-preis')
  await back.click()
  await dialog.getByRole('searchbox', { name: 'Domains suchen' }).fill('holz')
  await dialog.locator('.dc-known li').nth(1).waitFor({ state: 'detached' })
  await dialog.getByLabel('holzbau-nord.example').uncheck()
  await dialog.getByText('4 Ziele ausgewählt').waitFor()
  for (const source of ['Linkpartner', 'Backlinks', 'Keyword-Lücken', 'Ergebnisseiten']) {
    await dialog
      .getByRole('group', { name: 'Woher die Domains kommen' })
      .getByRole('button', { name: source, exact: true })
      .click()
    await dialog.locator('.dc-known, .dc-known-none').first().waitFor()
    assert.deepEqual(await places(page, size), empty, source)
  }
  await dialog.getByRole('button', { name: 'Frühere Prüfungen' }).click()
  await dialog.locator('.dc-known li').nth(5).waitFor()
  assert.deepEqual(await places(page, size), empty)
  // The others follow page by page in the same place.
  await dialog.getByRole('button', { name: 'Nächste Seite' }).click()
  await dialog.locator('.dc-known li').nth(5).waitFor()
  assert.deepEqual(await places(page, size), empty)
  await shot('neu-frueher-1440-hell')
  // Pasting stays possible and says what it cannot read.
  await dialog.getByRole('button', { name: 'Einfügen', exact: true }).click()
  await dialog
    .getByLabel('Domains oder Seiten')
    .fill('https://www.Neu.example/\nneu.example, laden.example/angebot\nkein eintrag')
  await dialog.getByText('6 Ziele ausgewählt').waitFor()
  await dialog.getByText(/2 Einträge sind keine Domain: kein, eintrag/).waitFor()
  assert.deepEqual(await places(page, size), empty)
  await looks('einfuegen')
  await dialog.getByRole('button', { name: /^Ausgewählt/ }).click()
  await dialog.locator('.dc-known.chosen li').nth(5).waitFor()
  await next.click()
  await dialog.getByRole('button', { name: 'Spam-Wert', exact: true }).click()
  await buy.waitFor()
  assert.deepEqual(await places(page, size), empty)
  await looks('gewaehlt')
  const ask = shop.asked.at(-1)
  assert.ok(ask?.kind === 'domains.check')
  assert.deepEqual(ask.targets.slice(-2), ['neu.example', 'https://laden.example/angebot'])
  // Named after where most of them came from.
  assert.deepEqual([ask.name, ask.figures], ['Wettbewerber', ['search', 'authority', 'domains', 'spam']])
  assert.equal(shop.bought.length, 0)
  await buy.click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(shop.bought.length, 1)
  await page.locator('.kd-toasts').getByText('Wird geladen').waitFor()
  shop.finish()

  // All of a list again. While everything is fresh, there is nothing to pay.
  fresh = true
  await main.getByRole('button', { name: /^Wettbewerber/ }).click()
  await rows.nth(rivals.length).waitFor({ state: 'detached' })
  await main.getByRole('button', { name: 'Alle erneut prüfen' }).click()
  await dialog.getByText('5 Ziele ausgewählt').waitFor()
  await next.click()
  await dialog.getByText('Alles ist aktuell').waitFor()
  await looks('aktuell')
  // The page does not know the new check yet, and the whole list is deleted all the same.
  let arrive = () => {}
  const late = new Promise<void>((resolve) => (arrive = resolve))
  await page.route('**/evaluations/checks', async (route) => {
    await late
    // The browser gives up a request that a newer one replaced.
    await route.continue().catch(() => undefined)
  })
  await dialog.getByRole('button', { name: 'Kostenlos als Liste speichern' }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(shop.bought.length, 1)

  // A list goes to the trash and comes back.
  const gone = page.waitForResponse('**/evaluations/trash')
  await main.getByRole('button', { name: 'Liste in den Papierkorb' }).click()
  assert.equal((await gone).status(), 200)
  arrive()
  await quick.getByRole('button', { name: /^Alle 70/ }).waitFor()
  await page.getByRole('button', { name: 'Rückgängig' }).click()
  await quick.getByRole('button', { name: /^Alle 75/ }).waitFor()

  // The same page in English.
  await page.goto(site.origin + '/account')
  await switchLanguage(page, 'EN')
  await page.goto(base + '/checks?display=cloud')
  await main.getByText('Strong and well visited').first().waitFor()
  await looks('englisch-wolke')
  p.clean()
})
