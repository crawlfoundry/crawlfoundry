// The keyword comparison of the competitor analysis against the real server and database: every
// kind in one table, the places and pages of all competitors beside it, missing lists, the
// purchase of the rest and what a reader sees. Nothing around the rows may move.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { Client } from 'pg'
import type { Page } from 'playwright'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { QuoteMarket } from '@crawlfoundry/contracts/market-library'
import { competitorPoolService } from '@crawlfoundry/core/competitors'
import { policy, storeDocument } from '@crawlfoundry/core'
import { simulatedMarket } from '@crawlfoundry/core/market-supplier'
import { openDatabase } from '@crawlfoundry/database'
import { run } from '../db/market-dispatch-fixture.ts'
import { gap, keyword, ranked, save } from '../db/market-lists-fixture.ts'
import { accessibility, verifyLayout, windowEverywhere } from './checks.ts'
import { product } from './product.ts'
import { steady } from './steady.ts'

const shots = process.env.CF_SHOTS
const domain = 'garten.example'
const rivals = ['rosenhof.example', 'pflanzwelt.example', 'gruenzeug.example']
const intents = ['informational', 'commercial', 'transactional', 'navigational'] as const
const around =
  '.cg-tools > .select, .cg-wide, .cg-tools > .field, .cg-tools .table-filter-end .btn, .cg-room, .cg-foot, .cg-stand, .cg-pages'
const frame = around + ', .cg-list thead th'

type App = Awaited<ReturnType<typeof product>>
async function prepared(hosts = rivals) {
  const p = await product(undefined, undefined, undefined, { marketPurchases: { manual: true } })
  const admin = new Client({ connectionString: p.site.urls.migrate })
  await admin.connect()
  const { owner, a } = p.site.fixture
  const pool = competitorPoolService(p.site.db)
  for (const host of hosts)
    await pool.change(owner, a, { domain: host, state: 'confirmed', source: 'analysis' })
  return {
    ...p,
    admin,
    lists: (view = '') => `${p.site.origin}/#/domains?site=${a}&zeit=30&cpView=keywords${view}`,
    async [Symbol.asyncDispose]() {
      await admin.end()
      await p[Symbol.asyncDispose]()
    },
  }
}
const shot = async (page: Page, name: string) => {
  if (!shots) return
  await mkdir(shots, { recursive: true })
  await page.screenshot({ path: `${shots}/${name}.png` })
}
// The three sizes and both themes the product is looked at.
async function looks(page: Page, name: string) {
  for (const [width, height] of [
    [1440, 900],
    [1280, 720],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height })
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((mode) => (document.documentElement.dataset.theme = mode), theme)
      await verifyLayout(page, `${name} ${width} ${theme}`)
      await shot(page, `${name}-${width}-${theme}`)
    }
  }
  await accessibility(page)
  await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
  await page.setViewportSize({ width: 1440, height: 900 })
}

const offered = ['hochbeet idee anlegen', 'hochbeet idee bepflanzen']
// Missing: 24 keywords of two competitors. Shared ones where you are ahead or behind.
async function comparisons({
  admin,
  site,
}: Pick<Awaited<ReturnType<typeof prepared>>, 'admin' | 'site'>) {
  for (const [i, host] of rivals.slice(0, 2).entries()) {
    const words = Array.from({ length: 24 - i * 14 }, (_, n) => n)
    const known = gap(
      host,
      words.map((n) => [
        offered[n] ?? `hochbeet idee ${n + 1}`,
        (n * 3 + i * 5) % 40 || 1,
        2400 - n * 90,
      ]),
    )
    for (const [n, row] of known.report.rows.entries())
      Object.assign(row.stats, { difficulty: 8 + n * 3, intent: intents[n % 4] })
    await save({ admin }, site.fixture.a, 'domainReport', 1, {
      ...known,
      ...{ total: known.report.rows.length, partial: false },
    })
  }
}
// The supplier hands over everything that was bought.
async function deliver({ admin, site }: Pick<Awaited<ReturnType<typeof prepared>>, 'admin' | 'site'>) {
  const config = site.marketSupplier
  assert.ok(config)
  const { urls, epoch } = site
  const worker = await openDatabase({ url: urls.worker, role: 'worker', epoch, policy })
  try {
    const processor = run(worker, config, simulatedMarket(config))
    for (let round = 0; round < 4; round++) {
      const { rows } = await admin.query<{ id: string }>(
        'UPDATE jobs.market_order SET next_check_at=1 WHERE accepted_at IS NOT NULL AND settled_at IS NULL RETURNING id',
      )
      for (const { id } of rows) await processor.processOrder(id)
    }
  } finally {
    await worker.close()
  }
}
async function rankings({ admin, site }: Pick<Awaited<ReturnType<typeof prepared>>, 'admin' | 'site'>) {
  const words = ['rosen schneiden', 'hecke pflanzen', 'rasen düngen', 'beet anlegen']
  const places = {
    [domain]: [3, 8, 14, 30],
    [rivals[0]!]: [9, 2, 5, 12],
    [rivals[1]!]: [21, 40, 2],
  }
  for (const [host, list] of Object.entries(places)) {
    const rows = list.map((place, i) => keyword(words[i]!, place, 300 - i * 40, { host }))
    // Only your own list has this one.
    if (host === domain) rows.push(keyword('nelken im topf', 6, 90, { host }))
    await save({ admin }, site.fixture.a, 'domainSnapshot', 1, ranked(rows, { domain: host }))
  }
}
const parts = ({ page }: Pick<App, 'page'>) => {
  const view = page.locator('.cg')
  const kinds = view.getByRole('group', { name: 'Vergleich', exact: true })
  return {
    view,
    kind: (name: string) => kinds.getByRole('button', { name: new RegExp('^' + name) }),
    rows: view.locator('.cg-list tbody tr'),
    stand: view.locator('.cg-stand'),
    pane: view.locator('.kv-detail'),
    settled: async () => {
      await page.waitForLoadState('networkidle')
      await view.locator('.cg-room:not([aria-busy])').waitFor()
    },
  }
}

await test('the comparison shows every kind in one table and moves nothing around it', async () => {
  await using p = await prepared()
  const { page, admin, site, lists } = p
  await comparisons(p)
  await rankings(p)
  const { view, kind, rows, stand, pane, settled } = parts(p)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(lists())
  await rows.first().waitFor()
  await settled()
  assert.equal(await rows.count(), 10)
  await view.getByText('1 bis 10 von 24').waitFor()
  // One competitor has no comparison yet. The view says so and offers only what is missing.
  await stand.getByText('Für gruenzeug.example fehlt der Vergleich mit deiner Website.').waitFor()
  assert.equal(await stand.getByRole('button').count(), 1)
  await view.getByRole('button', { name: 'Exportieren' }).click()
  const file = page.getByRole('dialog', { name: 'Keyword-Vergleich exportieren' })
  await file.getByText('Für gruenzeug.example fehlt der Vergleich mit deiner Website.').waitFor()
  await file.getByRole('button', { name: 'Abbrechen' }).click()
  await looks(page, 'liste')

  const still = steady(page, frame)
  const choose = async (name: string, count: number) =>
    still(name, async () => {
      await kind(name).click()
      await settled()
      assert.equal(await rows.count(), count, name)
    })
  // The head of the table differs between the kinds, everything around it stays.
  const beside = steady(page, around)
  await beside('Schwächer', async () => {
    await kind('Schwächer').click()
    await settled()
    assert.equal(await rows.count(), 3)
  })
  assert.match(page.url(), /versus=weaker/)
  await looks(page, 'schwaecher')
  await choose('Überschneidung', 4)
  await choose('Stärker', 1)
  // Your own places need every whole list. One is missing, so there is no number and no zero.
  await beside('Nur du', async () => {
    await kind('Nur du').click()
    await settled()
  })
  assert.match(await kind('Nur du').innerText(), /–/)
  await view.getByRole('heading', { name: '„Nur du“ braucht die ganzen Listen' }).waitFor()
  await looks(page, 'nur-du-fehlt')
  await save(
    { admin },
    site.fixture.a,
    'domainSnapshot',
    1,
    ranked([keyword('hecke pflanzen', 4, 100, { host: rivals[2]! })], { domain: rivals[2] }),
  )
  await page.reload()
  await rows.first().waitFor()
  await settled()
  await view.getByRole('button', { name: 'nelken im topf' }).waitFor()
  assert.match(await kind('Nur du').innerText(), /1/)
  await stand.getByText(/^Stand der Listen: /).waitFor()
  await looks(page, 'nur-du')
  await view.getByRole('button', { name: 'nelken im topf' }).click()
  await pane.getByRole('button', { name: 'Seite ansehen' }).click()
  const own = page.getByRole('table', { name: 'Alle rankenden Keywords' })
  const saved = page.getByRole('button', { name: 'Übersicht öffnen · kostenlos' })
  await own.or(saved).first().waitFor()
  if (await saved.isVisible()) await saved.click()
  await own.locator('bdi', { hasText: /^nelken im topf$/ }).waitFor()
  assert.equal(await own.locator('tbody tr').count(), 1)

  // The details lie beside the keywords. The table keeps its columns, the address the choice.
  await page.goto(lists())
  await rows.first().waitFor()
  await settled()
  await still('Details', async () => {
    await view.getByRole('button', { name: 'hochbeet idee 3', exact: true }).click()
    await pane.waitFor()
  })
  assert.match(page.url(), /chosen=/)
  await pane.getByText('Lücke. Konkurrenten stehen in den Top 100, du nicht.').waitFor()
  await pane.getByText('2 von 3 Konkurrenten stehen hier, am besten auf Platz 6.').waitFor()
  const ranks = pane.getByRole('listitem')
  assert.equal(await ranks.count(), 4)
  await ranks.first().getByText('rosenhof.example').waitFor()
  await ranks.first().getByText('/hochbeet-idee-3').waitFor()
  await ranks.filter({ hasText: domain }).getByText('Nicht in den Top 100').waitFor()
  await ranks.filter({ hasText: rivals[2]! }).getByText('Dafür fehlt die Liste').waitFor()
  assert.equal(
    await ranks.first().getByRole('link').getAttribute('href'),
    'https://rosenhof.example/hochbeet-idee-3',
  )
  await looks(page, 'details')
  await still('Andere Zeile', async () => {
    await view.getByRole('button', { name: 'hochbeet idee 5', exact: true }).click()
    await pane.getByText('hochbeet idee 5').waitFor()
  })
  await still('Zu', async () => {
    await pane.getByRole('button', { name: 'Einzelheiten schließen' }).click()
    await pane.waitFor({ state: 'detached' })
  })
  // The keyboard opens a row too, and "back" closes it again.
  await view.getByRole('button', { name: 'hochbeet idee bepflanzen', exact: true }).focus()
  await page.keyboard.press('Enter')
  await pane.waitFor()
  await page.goBack()
  await pane.waitFor({ state: 'detached' })
  // On a phone the details take the place of the list and lead back to it.
  await page.setViewportSize({ width: 390, height: 844 })
  await view.getByRole('button', { name: 'hochbeet idee bepflanzen', exact: true }).click()
  assert.equal(await view.locator('.cg-list').isVisible(), false)
  await pane.getByRole('button', { name: 'Zurück', exact: true }).click()
  await view.locator('.cg-list').waitFor()
  await page.setViewportSize({ width: 1440, height: 900 })

  // Sorting, filtering and turning pages keep the frame.
  await still('Sortiert', async () => {
    await view.getByRole('columnheader', { name: 'Volumen' }).getByRole('button').click()
    await page.waitForURL(/rankedby=volume/)
    await settled()
  })
  await view.getByRole('button', { name: 'hochbeet idee anlegen', exact: true }).waitFor()
  await still('Seite 3', async () => {
    await view.getByRole('button', { name: 'Seite 3' }).click()
    await view.getByText('21 bis 24 von 24').waitFor()
    await settled()
  })
  await still('Filter', async () => {
    await view.getByRole('button', { name: /^Filter/ }).click()
    const menu = page.getByRole('dialog', { name: 'Filter' })
    await menu.getByText(/^Kauf/).click()
    await menu.getByRole('button', { name: 'Anwenden' }).click()
    await page.waitForURL(/intent=/)
    await settled()
  })
  assert.equal(await rows.count(), 6)
  // Without a match the head of the table goes with its rows, the frame stays.
  await steady(page, around)('Leer', async () => {
    await view.getByLabel('Keyword enthält').fill('gibt es nicht')
    await view.getByText('Kein Keyword passt dazu').waitFor()
    await settled()
  })
  await looks(page, 'kein-treffer')
  await view.getByRole('button', { name: 'Filter leeren' }).click()
  await view.getByText('1 bis 10 von 24').waitFor()
  p.clean()
})

await test('details and offers follow the selected rivals, even after hiding a page', async () => {
  await using p = await prepared()
  const { page, lists } = p
  await comparisons(p)
  const { view, pane, stand, rows, settled } = parts(p)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(lists('&cpRivals=rosenhof.example'))
  await view.getByText('1 bis 10 von 24').waitFor()
  await settled()
  assert.equal(await stand.getByRole('button').count(), 0)
  await view.getByRole('button', { name: 'hochbeet idee 3', exact: true }).click()
  await pane.getByText('1 von 1 Konkurrenten steht hier, am besten auf Platz 6.').waitFor()
  assert.equal(await pane.getByRole('listitem').count(), 2)
  const hold = Promise.withResolvers<void>()
  await page.route('**/competitors/gaps', async (route) => {
    await hold.promise
    await route.fallback()
  })
  try {
    await view.getByLabel('Keyword enthält').fill('idee')
    await view.locator('.cg-room[aria-busy=true]').waitFor()
    assert.equal(await pane.count(), 0)
    assert.ok(await view.getByRole('button', { name: 'Exportieren' }).isDisabled())
  } finally {
    hold.resolve()
    await page.unroute('**/competitors/gaps')
  }
  await settled()
  await pane.getByRole('button', { name: 'Einzelheiten schließen' }).click()
  await view.getByRole('button', { name: 'Seite 3' }).click()
  await view.getByText('21 bis 24 von 24').waitFor()
  await settled()
  await view.getByRole('checkbox', { name: 'Alle auf dieser Seite auswählen' }).check()
  const bar = page.getByRole('region', { name: 'Auswahl' })
  await bar.getByRole('button', { name: 'Ausblenden' }).click()
  await view.getByText('11 bis 20 von 20').waitFor()
  assert.equal(await rows.count(), 10)
  await rows.first().getByRole('button').click()
  await pane.waitFor()
  await page.getByRole('button', { name: /^Markt: DE/ }).click()
  const market = page.getByRole('dialog', { name: 'Markt und Gerät' })
  await market.getByRole('combobox', { name: 'Gerät' }).selectOption('mobile')
  await market.getByRole('button', { name: 'Übernehmen' }).click()
  await view.getByText('Dafür brauchen wir den Vergleich mit deinem Konkurrenten.').waitFor()
  assert.doesNotMatch(page.url(), /[?&](chosen|page)=/)
  p.clean()
})

await test('a selection is kept, planned, made a task and hidden, and the file holds every match', async () => {
  await using p = await prepared(rivals.slice(0, 2))
  const { page, lists, site } = p
  await comparisons(p)
  // Only keywords that fit what the website offers become a task.
  await storeDocument(site.db, site.fixture.owner, site.fixture.a, {
    ...{ id: DocumentId.parse(randomUUID()), version: null, title: 'Profil', maximumCents: 0 },
    body: {
      ...{ kind: 'profile', brand: 'Garten Beispiel', audience: 'Gärtner', tone: null, words: [] },
      offer: 'Zu jeder Hochbeet Idee zeigen wir dir das Anlegen und Bepflanzen.',
    },
  })
  const { view, rows, stand, settled } = parts(p)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(lists())
  await rows.first().waitFor()
  await settled()
  await stand.getByText(/^Stand der Listen: /).waitFor()
  const pick = (name: string) => view.getByRole('checkbox', { name: name + ' auswählen', exact: true })
  const still = steady(page, frame)
  const bar = page.getByRole('region', { name: 'Auswahl' })
  await still('Auswahl', async () => {
    await pick('hochbeet idee anlegen').check()
    await pick('hochbeet idee bepflanzen').check()
    await bar.getByText('2 ausgewählt').first().waitFor()
  })
  await looks(page, 'auswahl')
  // One keyword opens the plan of a page, two would have no single address.
  assert.equal(await bar.getByRole('button', { name: 'Inhalt planen' }).count(), 0)
  await bar.getByRole('button', { name: 'Aufgabe', exact: true }).click()
  await page.getByText('2 Aufgaben im Action Center angelegt.').waitFor()
  await bar.waitFor({ state: 'detached' })
  await pick('hochbeet idee anlegen').check()
  await bar.getByRole('button', { name: 'Ausblenden' }).click()
  await page.getByText('1 Keyword ausgeblendet. Im Filter kannst du sie wieder zeigen.').waitFor()
  await view.getByText('1 bis 10 von 23').waitFor()
  assert.equal(await pick('hochbeet idee anlegen').count(), 0)
  await view.getByRole('button', { name: /^Filter/ }).click()
  const menu = page.getByRole('dialog', { name: 'Filter' })
  await menu.getByText('Nur ausgeblendete zeigen').click()
  if (shots) await shot(page, 'filter-1440-light')
  await menu.getByRole('button', { name: 'Anwenden' }).click()
  await page.waitForURL(/hidden=1/)
  await view.getByText('1 bis 1 von 1').waitFor()
  await pick('hochbeet idee anlegen').check()
  await bar.getByRole('button', { name: 'Einblenden' }).click()
  await page.getByText('1 Keyword wieder eingeblendet.').waitFor()
  await view.getByRole('button', { name: 'Filter leeren' }).click()
  await view.getByText('1 bis 10 von 24').waitFor()

  await pick('hochbeet idee 4').check()
  await bar.getByRole('button', { name: /merken|Merken/ }).click()
  await page
    .getByText(/gemerkt|Keyword-Datenbank/)
    .first()
    .waitFor()

  await view.getByRole('button', { name: 'Exportieren' }).click()
  const file = page.getByRole('dialog', { name: 'Keyword-Vergleich exportieren' })
  await file.getByText('Alle 24 Keywords, die jetzt zu deiner Auswahl passen.').waitFor()
  if (shots) await shot(page, 'export-1440-light')
  await file.getByRole('button', { name: 'CSV' }).click()
  const saved = page.waitForEvent('download')
  await file.getByRole('button', { name: 'CSV laden' }).click()
  const content = await readFile(await (await saved).path(), 'utf8')
  assert.equal(content.trim().split('\n').length, 25)
  assert.match(content, /hochbeet idee 24/)
  await file.waitFor({ state: 'detached' })

  // A single keyword leads to its plan.
  await pick('hochbeet idee 6').check()
  await bar.getByRole('button', { name: 'Inhalt planen' }).click()
  await page.waitForURL(/content\/planning/)
  await page.getByText('hochbeet idee 6').first().waitFor()
  p.clean()
})

await test('only you needs the missing competitor list, never a second copy of our excerpt', async () => {
  await using p = await prepared(rivals.slice(0, 1))
  const { page, admin, site, lists } = p
  await comparisons(p)
  await save(
    { admin },
    site.fixture.a,
    'domainSnapshot',
    1,
    ranked([keyword('nelken im topf', 6, 90)], { domain, partial: true, total: 420 }),
  )
  const { view, settled } = parts(p)
  const quotes: string[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/documents/quote-market'))
      quotes.push(QuoteMarket.parse(request.postDataJSON()).selection.domain)
  })
  await page.goto(lists('&cpFrom=lists&cpRel=onlyUs&kwText=nelken'))
  await view.getByRole('heading', { name: '„Nur du“ braucht die ganzen Listen' }).waitFor()
  await settled()
  await view.getByRole('button', { name: 'Listen holen' }).click()
  const dialog = page.getByRole('dialog', { name: 'Listen holen' })
  await dialog.locator('.dv-buy-sum').getByText(/€/).waitFor()
  assert.deepEqual(quotes, [rivals[0]])
  await dialog.getByRole('button', { name: 'Abbrechen' }).click()
  p.clean()
})

await test('the rest of the lists is bought in one window with the price of the server', async () => {
  await using p = await prepared(rivals.slice(0, 2))
  const { page, admin, site, lists } = p
  await comparisons(p)
  const { view, stand, rows, settled } = parts(p)
  await page.setViewportSize({ width: 1440, height: 900 })
  // Your own list is whole, one competitor has a part, the other nothing.
  await save(
    { admin },
    site.fixture.a,
    'domainSnapshot',
    1,
    ranked([keyword('nelken im topf', 6, 90)], { domain }),
  )
  await save(
    { admin },
    site.fixture.a,
    'domainSnapshot',
    1,
    ranked([keyword('hecke pflanzen', 4, 100, { host: rivals[0]! })], {
      domain: rivals[0],
      partial: true,
      total: 420,
    }),
  )
  const quotes: QuoteMarket[] = []
  const buys: string[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/documents/quote-market'))
      quotes.push(QuoteMarket.parse(request.postDataJSON()))
    if (request.url().endsWith('/documents/buy-market')) buys.push(request.url())
  })
  await page.goto(lists('&cpRel=onlyUs'))
  await view.getByRole('heading', { name: '„Nur du“ braucht die ganzen Listen' }).waitFor()
  await view.getByText(/Die Keyword-Liste von pflanzwelt\.example fehlt noch\./).waitFor()
  await settled()
  // Nothing is offered before a click, and no file of an incomplete kind.
  assert.equal(quotes.length, 0)
  assert.equal(await view.getByRole('button', { name: 'Exportieren' }).isDisabled(), true)
  await view.getByRole('button', { name: 'Listen holen' }).click()
  const dialog = page.getByRole('dialog', { name: 'Listen holen' })
  const confirm = dialog.getByRole('button', { name: /Kostenpflichtig abrufen/ })
  await confirm.waitFor()
  await dialog.locator('.dv-buy-sum').getByText(/€/).waitFor()
  assert.equal(await dialog.locator('tbody tr').count(), 2)
  assert.deepEqual(
    quotes.map(({ selection, rows: wanted, refresh }) => [selection.domain, wanted, refresh]),
    [
      [rivals[1], 1000, false],
      [rivals[0], 1000, false],
    ],
  )
  assert.equal(buys.length, 0)

  const total = await dialog.locator('.dv-order-sum strong').last().innerText()
  assert.match(total, /\d+[,.]\d+\s*€/u)
  assert.ok((await confirm.innerText()).includes(total))
  await dialog.locator('.dv-order-terms').getByText('Preis gültig bis').waitFor()
  await windowEverywhere(page, 'wettbewerber-listenkauf')
  assert.equal(buys.length, 0)
  await looks(page, 'listen-holen')
  await confirm.click()
  await dialog.waitFor({ state: 'detached' })
  assert.equal(buys.length, 2)
  await view
    .getByText('Die Listen deiner Konkurrenten werden geholt.', { exact: false })
    .first()
    .waitFor()
  await looks(page, 'laeuft')
  // The supplier delivers. The view fills itself.
  await deliver(p)
  await rows.first().waitFor({ timeout: 30_000 })
  assert.equal(await stand.getByRole('button').count(), 0)
  p.clean()
})

await test('empty, failed and read only views keep the frame and never lure into a purchase', async () => {
  await using p = await prepared(rivals.slice(0, 2))
  const { page, context, site, lists } = p
  const { view, kind, rows, stand, settled } = parts(p)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(lists())
  await view.getByRole('heading', { name: 'Finde Keywords, die dir noch fehlen' }).waitFor()
  await settled()
  assert.match(await kind('Lücke').innerText(), /–/)
  // One button in the empty view, none beside it.
  assert.equal(await view.locator('.cg-front').getByRole('button').count(), 1)
  assert.equal(await stand.getByRole('button').count(), 0)
  await looks(page, 'leer')
  const still = steady(page, around)
  // The tracked keywords are a second source. Without a measurement the way leads there.
  await still('Beobachtete', async () => {
    await view.getByRole('combobox', { name: 'Welche Keywords' }).selectOption('tracked')
    await view.getByRole('button', { name: 'Rankings öffnen' }).waitFor()
    await settled()
  })
  assert.equal(await view.locator('.segment-count').filter({ hasText: '…' }).count(), 0)
  await looks(page, 'beobachtete-leer')

  await comparisons(p)
  await page.route('**/competitors/gaps', (route) => route.abort())
  await page.goto(lists())
  await page.reload()
  await view.getByRole('alert').waitFor()
  await settled()
  // A number that cannot be read is a dash, never a zero or an endless wait.
  assert.deepEqual(
    await view.locator('.cg-wide .segment-count').allInnerTexts(),
    Array.from({ length: 5 }, () => '–'),
  )
  await looks(page, 'fehler')
  await page.unroute('**/competitors/gaps')
  await view.getByRole('button', { name: 'Erneut versuchen' }).click()
  await rows.first().waitFor()

  const reader = await context.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'reader' },
  })
  assert.equal(reader.status(), 200)
  await page.goto(lists('&cpRel=onlyUs'))
  await page.reload()
  await view.getByRole('heading', { name: '„Nur du“ braucht die ganzen Listen' }).waitFor()
  assert.equal(await view.getByRole('button', { name: /holen/ }).count(), 0)
  await kind('Lücke').click()
  await rows.first().waitFor()
  assert.equal(await view.getByRole('checkbox').count(), 0)
  await view.getByRole('button', { name: 'hochbeet idee 3', exact: true }).click()
  await view.locator('.kv-detail').waitFor()
  assert.equal(await view.getByRole('button', { name: 'Inhalt planen' }).count(), 0)
  // Reading includes the file.
  assert.equal(await view.getByRole('button', { name: 'Exportieren' }).isDisabled(), false)
  await looks(page, 'lesen')
})

await test('ten competitors fit beside the keywords, only their list scrolls', async () => {
  const many = Array.from({ length: 10 }, (_, i) => `wettbewerb-nummer-${i + 1}.example`)
  await using p = await prepared(many)
  const { page, admin, site, lists } = p
  for (const [i, host] of many.entries())
    await save({ admin }, site.fixture.a, 'domainReport', 1, {
      ...gap(host, [
        ['hochbeet aus lärchenholz selbst bauen mit rückwand und deckel', i * 4 + 1, 5400],
        [`hochbeet ${i + 1}`, 3, 100],
      ]),
      ...{ total: 2, partial: false },
    })
  const { view, rows, pane, settled } = parts(p)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(lists())
  await rows.first().waitFor()
  await settled()
  await view.getByText('+5').first().waitFor()
  const still = steady(page, frame)
  await still('Details', async () => {
    await rows.first().getByRole('button').click()
    await pane.getByText('10 von 10 Konkurrenten stehen hier, am besten auf Platz 1.').waitFor()
  })
  const list = pane.getByRole('list', { name: 'Plätze' })
  assert.equal(await list.getByRole('listitem').count(), 11)
  assert.ok(await list.evaluate((box) => box.scrollHeight > box.clientHeight))
  const inside = await pane.evaluate(
    (box) =>
      box.getBoundingClientRect().bottom <= box.closest('.cg-room')!.getBoundingClientRect().bottom + 1,
  )
  assert.ok(inside, 'the details stay in the room of the table')
  await looks(page, 'viele')
  p.clean()
})
