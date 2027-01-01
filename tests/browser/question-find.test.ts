// Finding questions in the real app: a topic, free questions, questions from Google and their search
// numbers, a list, the filter of the keyword database and watching them from there. The supplier is
// simulated. The way of a reader, a server without the new source and an empty answer follow.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { Page, Route } from 'playwright'
import { Client } from 'pg'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
import { simulateChecks } from '../../packages/core/src/providers/check-simulator.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { overview } from '../db/keyword-discovery-fixture.ts'
import { supplierReplies } from '../live-supplier.ts'
import { accessibility, verifyColumn, verifyLayout, windowFits } from './checks.ts'
import { supplied } from './guide.ts'
import { product } from './product.ts'

const topic = 'Kran mieten'
const strongest = 'was kostet es einen kran zu mieten'
const wording = 'was kostet es kran zu mieten'
const answered = 'wie viel kostet kran mieten'
const place = 'wo kann man einen kran mieten'
// Searches in a month. A question without an entry has none the supplier knows.
const searches: Record<string, number> = {
  [strongest]: 1900,
  [answered]: 880,
  [place]: 590,
  'welcher kran für dachstuhl mieten': 210,
  [wording]: 40,
  'wie kran mieten ohne kranführer': 320,
  'warum kran mieten statt kaufen': 0,
}
const google = [strongest, answered, place, 'welcher kran für dachstuhl mieten']
const free: Record<string, string[]> = {
  kran: ['kran mieten preis', 'kran mieten hamburg'],
  wie: ['wie kran mieten ohne kranführer'],
  was: [wording],
  warum: ['warum kran mieten statt kaufen'],
  wo: ['wo kann man einen bagger mieten'],
}
// What the server answers when a schedule cannot ask one more question.
const refusedBatch = {
  ...{ error: 'limit_reached', status: 409, requestId: '7f1f6a52-3c1e-4c57-9c0b-0d9d5f3a1b20' },
  watching: { by: 'schedule', schedule: 'KI täglich', room: 2 },
}
const season = [0.6, 0.7, 1, 1.3, 1.5, 1.4, 1.2, 1.1, 1, 0.9, 0.7, 0.6]
const months = season.map((share, i) => {
  const date = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 12 + i, 1))
  return { share, year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 }
})

type Answer = {
  cost: number
  tasks: {
    cost: number
    result: { items: { keyword: string; keyword_info: Record<string, unknown> }[] }[]
  }[]
}
function answer(request: ProviderRequest) {
  if (request.url.endsWith('/user_data')) return priceReply()
  const [asked] = JSON.parse(request.body ?? '[]') as { keyword?: string; keywords?: string[] }[]
  const found = asked?.keywords ?? (asked?.keyword === topic ? google : [])
  // Nothing found costs the request alone.
  if (!found.length) return overview(request, []).replaceAll('0.0125', '0.012')
  const reply = JSON.parse(overview(request, found)) as Answer
  for (const { keyword, keyword_info: info } of reply.tasks[0]!.result[0]!.items) {
    const volume = searches[keyword] ?? 0
    info.search_volume = volume
    info.monthly_searches = volume
      ? months.map(({ share, year, month }) => ({
          ...{ year, month },
          search_volume: Math.round((volume * share) / 10) * 10,
        }))
      : []
  }
  return JSON.stringify(reply)
}

// Saving the account asks for its prices, which costs nothing. Questions of AI systems come from a
// played supplier. Nothing else leaves.
const prices = 'GET api.dataforseo.com/v3/appendix/user_data'
const mentions = 'ai_optimization/llm_mentions/'
const root = 'https://api.dataforseo.com/v3/'
const answers = 'POST api.dataforseo.com/v3/' + mentions + 'search_mentions/live'
const markets = 'GET api.dataforseo.com/v3/' + mentions + 'locations_and_languages'
const played = simulateChecks()
const offeredMarkets = () => played({ method: 'GET', url: root + mentions + 'locations_and_languages' })
// One of the delivered questions cannot be read.
const found = async (body = '') => {
  const reply = JSON.parse(
    await played({ method: 'POST', url: root + mentions + 'search_mentions/live', body }),
  ) as { tasks: { result: { items: { answer: string }[] }[] }[] }
  reply.tasks[0]!.result[0]!.items[1]!.answer = ''
  return JSON.stringify(reply)
}
using network = supplierReplies(
  new Map([[prices, priceReply]]),
  new Map([
    [markets, offeredMarkets],
    [answers, found],
  ]),
)

const sizes = [
  [1440, 900],
  [1280, 720],
  [390, 844],
] as const
const demandSizes = [...sizes, [1920, 1080]] as const
type Size = (typeof demandSizes)[number]

async function demandFits(page: Page, width: number) {
  await verifyColumn(page, '.kv-list', '.col-ai')
  const first = page.locator('.kv-list tbody tr').first()
  const estimate = first.locator('.col-ai [title]')
  assert.match((await estimate.getAttribute('title')) ?? '', /^Geschätzte Anfragen bei ChatGPT/)
  assert.match(await estimate.innerText(), /^[1-9][\d.]*$/)
  assert.equal(await first.locator('.col-volume [title]').innerText(), '–')
  if (width !== 390) return
  const labels = await first.locator('.kf-label:visible').allInnerTexts()
  assert.deepEqual(labels, ['Suchen im Monat', 'KI-Anfragen'])
  const question = await first.locator('.col-question').boundingBox()
  const searches = await first.locator('.col-volume').boundingBox()
  const requests = await first.locator('.col-ai').boundingBox()
  assert.ok(question && searches && requests)
  assert.ok(searches.y >= question.y + question.height && searches.x + searches.width <= requests.x)
  assert.equal(searches.y, requests.y)
  const list = page.locator('.kv-list')
  assert.ok(await list.evaluate((node) => node.scrollWidth <= node.clientWidth + 1))
}

async function shots(page: Page, name: string, window = false, on: readonly Size[] = sizes) {
  // Receipts of earlier purchases would cover the tiles on a phone.
  const receipt = page.locator('.kd-toasts').getByRole('button', { name: 'Schließen' })
  while (!window && (await receipt.count())) await receipt.first().click()
  for (const [width, height] of on) {
    await page.setViewportSize({ width, height })
    for (const theme of ['dark', 'light']) {
      await page.evaluate((value) => document.documentElement.setAttribute('data-theme', value), theme)
      const label = name + ' ' + width + ' ' + theme
      if (window) await windowFits(page, label)
      else await verifyLayout(page, label)
      if (name === 'ki-antworten') await demandFits(page, width)
      await page.screenshot({
        path: `.agent-work/staging/browser/fragen-${name}-${String(width)}-${theme}.png`,
        fullPage: !window && width === 390,
      })
    }
  }
  await accessibility(page, window ? 'dialog[open]' : undefined)
  await page.setViewportSize({ width: 1440, height: 940 })
}
// Every tile stands as high as the others of its row and no row leaves a hole.
async function tileRows(page: Page) {
  return page.locator('.kf-sources').evaluate((grid) => {
    const width = grid.getBoundingClientRect().width
    const rows = new Map<number, DOMRect[]>()
    for (const tile of grid.children) {
      const box = tile.getBoundingClientRect()
      rows.set(Math.round(box.top), [...(rows.get(Math.round(box.top)) ?? []), box])
    }
    return [...rows.values()].map((boxes) => {
      const heights = new Set(boxes.map((box) => Math.round(box.height)))
      const span = Math.max(...boxes.map((box) => box.right)) - Math.min(...boxes.map((box) => box.left))
      return heights.size === 1 && Math.abs(span - width) < 2 ? boxes.length : 'uneven'
    })
  })
}

await test('questions from a topic to the keyword database and into AI visibility', async (suite) => {
  const paid: ProviderRequest[] = []
  await using p = await product(undefined, undefined, undefined, {
    open: false,
    discovery: {
      autocomplete: { direct: 'google-web' },
      send: {
        autocomplete: (request) => {
          const asked = new URL(request.url).searchParams.get('q') ?? ''
          const hits = asked.toLowerCase().endsWith(topic.toLowerCase())
            ? (free[asked.split(' ')[0]!.toLowerCase()] ?? [])
            : []
          return Promise.resolve(JSON.stringify([asked, hits]))
        },
        dataforseo: (request) => {
          if (request.method === 'POST') paid.push(request)
          return request.url.includes(mentions) ? played(request) : Promise.resolve(answer(request))
        },
      },
    },
  })
  const { page, context, site, dialog, clean } = p
  const { a, owner } = site.fixture
  await using cleanup = new AsyncDisposableStack()
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  cleanup.defer(() => pg.end())
  await pg.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const main = page.getByRole('main')
  const tile = (name: string) => main.locator('.kf-sources .kd-card').filter({ hasText: name })
  // A source is a button as soon as it can be bought.
  const source = (name: string) => tile(name).and(page.getByRole('button'))
  const row = (phrase: string) =>
    main.getByRole('row').filter({ has: page.getByText(phrase, { exact: true }) })
  const pick = (phrase: string) => row(phrase).getByRole('checkbox').check()
  const bar = page.locator('.floating-selection')
  const home = site.origin + '/#/ki/prompts?site=' + a
  let search = home
  let release = ''
  // Answers the app takes for those of its own server.
  const plays = (route: Route, json: object, more: { status?: number; contentType?: string } = {}) =>
    route.fulfill({ ...more, headers: { 'X-Crawl-Release': release }, json })
  // The steps build on each other, so nothing runs after the first failure.
  let failed = false
  const step = (name: string, run: () => Promise<void>) =>
    suite.test(name, { skip: failed }, async () => {
      failed = true
      await run()
      failed = false
    })

  await step('the start asks for a topic only', async () => {
    await page.goto(home)
    await main.getByRole('button', { name: 'Fragen zu einem Thema finden' }).click()
    await main.getByRole('heading', { name: 'Was fragen Menschen zu deinem Thema?' }).waitFor()
    assert.match(page.url(), /\/ai\/prompts\/find$/)
    await shots(page, 'start')
    // Nothing is chosen without a word.
    assert.equal(await main.getByRole('button', { name: 'Fragen finden' }).isDisabled(), true)
    await main.getByRole('combobox', { name: 'Thema' }).fill(topic)
    await main.getByRole('button', { name: 'Fragen finden' }).click()
    await row('wie kran mieten ohne kranführer').waitFor()
    assert.match(page.url(), /\/ai\/prompts\/find\/1$/)
  })

  await step('without a supplier the free questions stand and the setup is one click away', async () => {
    await tile('Kostenlos')
      .getByText(/\d+ gefunden$/)
      .waitFor()
    await main.getByText('Für Google-Fragen, Suchzahlen und KI-Antworten fehlen Marktdaten').waitFor()
    assert.equal(await tile('Google-Fragen').count(), 0)
    // Without a number for any question there is no column for it.
    assert.equal(await main.getByRole('columnheader', { name: /Suchen/ }).count(), 0)
    await main.getByRole('button', { name: /^Passt vermutlich nicht/ }).waitFor()
    await shots(page, 'ohne-anbieter')
    await supplied(page, site.origin, {
      ...{ login: 'betrieb@garten.example', key: 'nur-fuer-den-test', answers: true },
    })
    // The worker of the sample takes the new account within 15 seconds and starts again for it.
    await delay(17_000)
  })

  await step('questions from Google name their price and are bought with one click', async () => {
    await page.goto(home)
    await main.getByRole('button', { name: 'Fragen zu einem Thema finden' }).click()
    // The earlier search opens again and costs nothing.
    await main.getByRole('heading', { name: 'Frühere Suchen' }).waitFor()
    await shots(page, 'fruehere')
    await main
      .getByRole('link', { name: new RegExp(topic) })
      .first()
      .click()
    await tile('Google-Fragen')
      .getByText(/^höchstens [\d,]+\s€$/)
      .waitFor({ timeout: 40_000 })
    await source('KI-Antworten')
      .getByText(/^höchstens [\d,]+\s€$/)
      .waitFor()
    assert.equal(paid.length, 0)
    assert.deepEqual(await tileRows(page), [4])
    await shots(page, 'kostenlos')
    await source('Google-Fragen').click()
    await dialog.waitFor()
    await shots(page, 'kauf', true)
    assert.match(await dialog.innerText(), /Anbieterkosten, eigener Zugang/)
    assert.equal(paid.length, 0)
    await dialog.getByRole('button', { name: /^Für .*€ laden$/ }).click()
    await row(strongest).waitFor({ timeout: 40_000 })
    await tile('Google-Fragen').getByText('4 gefunden').waitFor()
    assert.equal(paid.length, 1)
    // The strongest wording leads, the other one stays below it with a number of its own.
    const first = main.getByRole('row').nth(1)
    assert.match(await first.innerText(), new RegExp(strongest))
    await first.getByText('1.900', { exact: true }).waitFor()
    assert.equal(await row(wording).count(), 0)
    await first.getByRole('button', { name: '+1 ähnliche' }).click()
    await row(wording).waitFor()
    await first.getByRole('button', { name: '+1 ähnliche' }).click()
    await shots(page, 'gefunden')
    // One more source keeps the row whole, on every width.
    await page.locator('.kf-sources').evaluate((grid) => {
      for (let n = grid.children.length; n < 5; n++) grid.append(grid.lastElementChild!.cloneNode(true))
    })
    assert.deepEqual(await tileRows(page), [5])
    await shots(page, 'fuenf')
    await page.setViewportSize({ width: 1024, height: 900 })
    assert.deepEqual(await tileRows(page), [3, 2])
    await page.setViewportSize({ width: 1440, height: 940 })
    await page.reload()
  })

  await step('the search numbers sort the rest', async () => {
    // Below the limit for small purchases the click on the price is the consent.
    await source('Suchzahlen')
      .getByText(/^höchstens [\d,]+\s€$/)
      .waitFor()
    await source('Suchzahlen').click()
    await tile('Suchzahlen')
      .getByText(/^\d+ geprüft$/)
      .waitFor({ timeout: 40_000 })
    await row('wie kran mieten ohne kranführer').getByText('320', { exact: true }).waitFor()
    const rest = main.getByRole('button', { name: /^Kaum gesucht/ })
    assert.equal(await rest.getAttribute('aria-expanded'), 'false')
    assert.equal(await row('warum kran mieten statt kaufen').count(), 0)
    await rest.click()
    await row('warum kran mieten statt kaufen').waitFor()
    await rest.click()
    await shots(page, 'zahlen')
    await main.getByRole('columnheader', { name: /Frage/ }).getByRole('button').click()
    assert.match(page.url(), /findsort=question/)
    await main
      .getByRole('columnheader', { name: /Suchen/ })
      .getByRole('button')
      .click()
    assert.match(page.url(), /findsort=/)
  })

  await step('one question beside the list says whether it is worth it', async () => {
    await main.getByRole('button', { name: strongest, exact: true }).click()
    const detail = main.locator('.kv-detail')
    await detail.getByText('Danach wird gesucht.').waitFor()
    await detail.getByRole('button', { name: wording, exact: true }).waitFor()
    assert.match(page.url(), /candidate=/)
    await shots(page, 'detail')
    await page.keyboard.press('Escape')
    await detail.waitFor({ state: 'detached' })
    search = page.url().split('?')[0]!
    release = (await page.locator('meta[name=cf-release]').getAttribute('content')) ?? ''
  })

  await step('questions go to a list and one is watched at once', async () => {
    for (const phrase of [strongest, answered, place]) await pick(phrase)
    await bar.getByText('3 ausgewählt').first().waitFor()
    await shots(page, 'auswahl')
    await bar.getByRole('button', { name: 'In Liste speichern' }).click()
    await dialog.getByRole('combobox', { name: 'Liste' }).click()
    await page.getByRole('option', { name: 'Neue Liste …' }).click()
    await dialog.getByRole('textbox', { name: 'Name der neuen Liste' }).fill('Kranfragen')
    await shots(page, 'liste', true)
    await dialog.getByRole('button', { name: '3 speichern' }).click()
    await page.getByText('3 gespeichert, 0 waren schon da.').waitFor()
    await row(strongest).getByRole('img', { name: 'Steht in deiner Keyword-Datenbank' }).waitFor()
    await pick('wie kran mieten ohne kranführer')
    await bar.getByRole('button', { name: 'Beobachten' }).click()
    await page.getByText('Eine Frage wird jetzt beobachtet.').waitFor()
    await row('wie kran mieten ohne kranführer')
      .getByRole('img', { name: 'Beobachtest du in der KI-Sichtbarkeit' })
      .waitFor()
  })

  await step('the keyword database finds the questions and watches them', async () => {
    await page.goto(site.origin + '/#/datenbank?site=' + a)
    await main
      .locator('.table-filter-end')
      .getByRole('button', { name: /Filter/ })
      .click()
    await dialog.getByRole('tab', { name: /^Fragen/ }).click()
    await dialog.getByText('Nur Fragen', { exact: true }).click()
    await dialog.getByRole('button', { name: /Keywords? anzeigen$/ }).click()
    await row(answered).waitFor()
    assert.equal(await row(topic).count(), 0)
    await pick(strongest)
    await pick(answered)
    // Less common than lists and status, so it waits behind "more".
    await bar.getByRole('button', { name: 'Weitere Aktionen' }).click()
    await page.getByRole('menuitem', { name: 'In KI-Sichtbarkeit beobachten' }).click()
    await page.getByText('2 Fragen werden jetzt beobachtet.').first().waitFor()
  })

  await step('the keyword and the watched question name each other', async () => {
    await row(strongest).getByRole('button', { name: strongest, exact: true }).click()
    await page.getByRole('link', { name: 'Beobachtest du in der KI-Sichtbarkeit' }).click()
    const detail = main.locator('.kv-detail')
    await detail.getByText('In der Liste Kranfragen').waitFor()
    await shots(page, 'gegenstueck')
    await detail.getByRole('link', { name: 'Zum Keyword' }).waitFor()
    // A watched question that is no keyword yet goes to a list from here.
    await pick('wie kran mieten ohne kranführer')
    await bar.getByRole('button', { name: 'In Liste speichern' }).click()
    await dialog.getByRole('button', { name: 'Frage speichern' }).click()
    await page.getByText('Eine Frage steht in deiner Keyword-Datenbank.').waitFor()
  })

  await step('without access or a market the tile says why and what helps', async () => {
    const sources = '**/keyword-discovery/question-sources'
    const says = async (reply: object, text: string, way?: string) => {
      await page.route(sources, (route) => plays(route, { googleQuestions: true, ...reply }))
      await page.goto(site.origin)
      await page.goto(search)
      await tile('KI-Antworten').getByText(text).waitFor()
      await tile('KI-Antworten')
        .getByText(way ?? 'Nicht verfügbar', { exact: true })
        .waitFor()
      assert.equal(await source('KI-Antworten').count(), way ? 1 : 0)
      await page.unroute(sources)
    }
    const market = { market: 'US', language: 'en', platforms: ['google'] }
    await says({ aiMarkets: [] }, 'Dafür fehlt der Zugang zu KI-Daten.', 'Einrichten')
    await says(
      { aiMarkets: [market] },
      'Für Deutschland, Deutsch gibt es diese Fragen nicht. Suche oben mit einer anderen Region.',
    )
    await shots(page, 'ki-region')
    await says(
      { aiMarkets: [], aiUnavailable: 'unavailable' },
      'KI-Daten sind gerade nicht erreichbar.',
      'Erneut versuchen',
    )
  })

  await step('questions of AI answers are bought once and keep their numbers apart', async () => {
    await page.goto(site.origin)
    await page.goto(search)
    // Somebody else is buying them already: nothing to pay, and a way to look.
    const quotes = '**/checks/quote'
    await page.route(quotes, (route) => plays(route, { state: 'held', reason: 'running', number: 7 }), {
      times: 1,
    })
    await source('KI-Antworten').click()
    await dialog.getByText(/^Diese Fragen werden gerade für eine andere Suche geholt/).waitFor()
    await dialog.getByRole('button', { name: 'Zur Prüfung' }).waitFor()
    assert.equal(await dialog.getByRole('button', { name: /€/ }).count(), 0)
    await shots(page, 'ki-belegt', true)
    await dialog.getByRole('button', { name: 'Schließen' }).last().click()
    await dialog.waitFor({ state: 'detached' })
    await source('KI-Antworten').click()
    await dialog.getByText(/^Auch ohne Treffer zahlst du bis zu/).waitFor()
    await shots(page, 'ki-kauf', true)
    const asked = network.asked.filter((target) => target === answers).length
    assert.equal(asked, 0)
    await dialog.getByRole('button', { name: /^Für höchstens .*€ prüfen$/ }).click()
    await tile('KI-Antworten')
      .getByText(/^\d+ gefunden$/)
      .waitFor({ timeout: 60_000 })
    assert.equal(network.asked.filter((target) => target === answers).length, 1)
    await tile('KI-Antworten').getByText('Eine Frage war nicht lesbar und fehlt.').waitFor()
    assert.deepEqual(await tileRows(page), [4])
    const head = main.getByRole('columnheader', { name: /KI-Anfragen/ })
    await head.waitFor()
    await head.getByRole('button').click()
    assert.match(page.url(), /findsort=-?ai/)
    await shots(page, 'ki-antworten', false, demandSizes)
    // The strongest question of ChatGPT has no searches at Google, and says so.
    await main
      .getByRole('row')
      .nth(1)
      .getByRole('button', { name: /mieten/ })
      .first()
      .click()
    const detail = main.locator('.kv-detail')
    await detail.getByText('Danach wird ChatGPT gefragt.').waitFor()
    await detail.getByRole('region', { name: 'KI-Antworten' }).getByText('KI-Anfragen').waitFor()
    await shots(page, 'ki-detail')
    await page.keyboard.press('Escape')
    await detail.waitFor({ state: 'detached' })
  })

  await step('a schedule without room says so and leads to its limit', async () => {
    const batch = '**/visibility-questions'
    await page.route(batch, (route) =>
      route.request().method() === 'POST'
        ? plays(route, refusedBatch, { status: 409, contentType: 'application/problem+json' })
        : route.continue(),
    )
    await main.getByRole('row').nth(1).getByRole('checkbox').check()
    await bar.getByRole('button', { name: 'Beobachten' }).click()
    await dialog.getByText('„KI täglich“ hat noch Platz für 2 Fragen').waitFor()
    await shots(page, 'zeitplan-voll', true)
    await dialog.getByRole('button', { name: 'Zum Zeitplan' }).waitFor()
    await dialog.getByRole('button', { name: 'Schließen' }).last().click()
    await page.unroute(batch)
    await bar.getByRole('button', { name: 'Schließen' }).click()
  })

  await step('the keyword database filters AI requests even with the column hidden', async () => {
    await main.getByRole('row').nth(1).getByRole('checkbox').check()
    await bar.getByRole('button', { name: 'In Liste speichern' }).click()
    await dialog.getByRole('button', { name: 'Frage speichern' }).click()
    await page.getByText('1 gespeichert, 0 waren schon da.').waitFor()
    await page.goto(site.origin + '/#/datenbank?site=' + a)
    await main
      .getByRole('columnheader', { name: /Keyword/ })
      .first()
      .waitFor()
    const column = main.getByRole('columnheader', { name: /KI-Anfragen/ })
    await column.waitFor()
    const requests = main.locator('.kt tbody .kt-col-aiRequests')
    await requests
      .getByText(/^[1-9][\d.]*$/)
      .first()
      .waitFor()
    assert.equal(await row(strongest).locator('.kt-col-aiRequests').innerText(), '–')
    await main.getByRole('button', { name: /^Spalten/ }).click()
    await dialog.getByRole('checkbox', { name: 'KI-Anfragen' }).uncheck()
    await dialog.getByRole('button', { name: /^(Anwenden|Übernehmen)$/ }).click()
    await column.waitFor({ state: 'detached' })
    assert.equal(await column.count(), 0)
    await main
      .locator('.table-filter-end')
      .getByRole('button', { name: /Filter/ })
      .click()
    await dialog.getByRole('tab', { name: /^KI-Anfragen/ }).click()
    await dialog.getByRole('button', { name: 'ab 10', exact: true }).click()
    // On a phone the fields are a strip that moves sideways.
    await shots(page, 'ki-filter', true, sizes.slice(0, 2))
    await dialog.getByRole('button', { name: /Keywords? anzeigen$/ }).click()
    assert.match(page.url(), /airequests=10-/)
    await row(strongest).waitFor({ state: 'detached' })
    await main.getByRole('row').nth(1).waitFor()
    await main.getByRole('button', { name: /^Spalten/ }).click()
    await dialog.getByRole('checkbox', { name: 'KI-Anfragen' }).check()
    await dialog.getByRole('button', { name: /^(Anwenden|Übernehmen)$/ }).click()
    await column.waitFor()
    assert.equal(await main.locator('.kt thead tr:first-child th').last().innerText(), 'KI-Anfragen')
    await shots(page, 'ki-datenbank')
  })

  await step('an empty answer names what was searched, its cost and a broader word', async () => {
    await page.goto(home)
    await main.getByRole('button', { name: 'Finden', exact: true }).click()
    await main.getByRole('combobox', { name: 'Thema' }).fill('Kranbrückenträger mieten')
    await main.getByRole('button', { name: 'Fragen finden' }).click()
    await main.getByText('Zu „Kranbrückenträger mieten“ gibt es keine kostenlosen Fragen').waitFor()
    await main.getByText(/Nichts berechnet/).waitFor()
    await source('Google-Fragen').click()
    // The price of an empty answer stands in the window.
    assert.match(await dialog.innerText(), /[Oo]hne Treffer|null Treffer/)
    await dialog.getByRole('button', { name: /^Für .*€ laden$/ }).click()
    await main.getByText('Zu „Kranbrückenträger mieten“ fragt kaum jemand').waitFor({ timeout: 40_000 })
    await page.getByText('Keine neuen Fragen gefunden').waitFor()
    await main.getByRole('button', { name: 'Kranbrückenträger', exact: true }).waitFor()
    await shots(page, 'leer')
  })

  await step('a server without the new source leaves its tile out', async () => {
    const previews = '**/keyword-discovery/**/preview'
    await page.route(previews, async (route) => {
      const asked = route.request().postDataJSON() as { kind: string }
      if (asked.kind !== 'related') return route.continue()
      try {
        const response = await route.fetch()
        const body = (await response.json()) as object
        await route.fulfill({ response, json: { ...body, blocked: 'unavailable' } })
      } catch {
        // The page gave up a price it no longer needs.
      }
    })
    await main.getByRole('combobox', { name: 'Thema' }).fill('Kran mieten Hamburg')
    await main.getByRole('button', { name: 'Fragen finden' }).click()
    await main.getByText('Zu „Kran mieten Hamburg“ gibt es keine kostenlosen Fragen').waitFor()
    await tile('KI-Suchanfragen').or(tile('Suchzahlen')).first().waitFor()
    await tile('Google-Fragen').waitFor({ state: 'detached' })
    await page.unroute(previews)
    await main.getByRole('link', { name: 'Frühere Suchen' }).click()
    await main
      .getByRole('link', { name: new RegExp('^' + topic + '(?! Hamburg)') })
      .first()
      .click()
    await row(strongest).waitFor()
  })

  await step('a reader sees the questions and buys nothing', async () => {
    const address = page.url()
    const reader = await context.request.post(site.origin + '/api/v1/demo', {
      headers: { origin: site.origin },
      data: { profile: 'reader' },
    })
    assert.equal(reader.status(), 200)
    await page.goto(site.origin)
    await page.goto(address)
    await row(strongest).waitFor()
    assert.equal(await main.locator('.kf-sources button').count(), 0)
    await pick(strongest)
    await bar.getByRole('button', { name: 'Kopieren' }).waitFor()
    assert.equal(await bar.getByRole('button', { name: 'Beobachten' }).count(), 0)
    assert.equal(await bar.getByRole('button', { name: 'In Liste speichern' }).count(), 0)
    await shots(page, 'leser')
    await main.getByRole('link', { name: 'Frühere Suchen' }).click()
    await main.getByRole('heading', { name: 'Was fragen Menschen zu deinem Thema?' }).waitFor()
    assert.equal(await main.getByRole('combobox', { name: 'Thema' }).count(), 0)
  })
  assert.deepEqual(new Set(network.asked), new Set([prices, markets, answers]))
  clean()
})
