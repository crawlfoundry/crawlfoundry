// Two suppliers of SEO data on the screen: the setup, who delivers first, where a value comes from,
// one price for both, the filter and the choice on the keyword page. With one supplier nothing changes.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import dns from 'node:dns/promises'
import https, { type RequestOptions } from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { keywordSource } from '@crawlfoundry/core/dataforseo'
import { workspaceSupplier, type DataForSeoProfile } from '@crawlfoundry/core/provider-settings'
import { processKeywordOrder } from '@crawlfoundry/core/worker'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
import { priceReply } from '../dataforseo-rates.ts'
import { exampleRates, orderFixture } from '../keyword-orders.ts'
import { metrics, posted } from '../keyword-supplier.ts'
import { seRankingKey } from '../seranking.ts'
import { folder } from './agents.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'

const day = 86400000
const months = Array.from({ length: 12 }, (_, i) => {
  const date = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 12 + i, 1))
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 }
})
const season = [0.4, 0.5, 1.1, 2.2, 1.7, 1.2, 0.9, 0.8, 0.7, 0.6, 0.9, 0.85]

// The figures of the first supplier: volume, difficulty and price. Missing: it had none.
const firsts: Record<string, [number, number, number] | undefined> = {
  'hochbeet kaufen': [33100, 48, 0.78],
  'rasen mähen': [8100, 22, 0.35],
  'kompost anlegen': [2900, 61, 0.2],
}
function answer(request: ProviderRequest) {
  if (request.url.endsWith('/user_data')) return priceReply()
  const count = posted(request)[0]?.keywords?.length ?? 0
  const cost = Number((0.012 + count * 0.00012).toFixed(5))
  const body = JSON.parse(metrics(request, { cost })) as {
    tasks: { result: { items: Item[]; items_count: number }[] }[]
  }
  type Item = {
    keyword: string
    keyword_info: Record<string, unknown>
    keyword_properties: { keyword_difficulty: number }
  }
  const [result] = body.tasks[0]!.result
  result!.items = result!.items.flatMap((item) => {
    const known = firsts[item.keyword]
    if (!known) return []
    const [volume, difficulty, cpc] = known
    Object.assign(item.keyword_info, {
      ...{ search_volume: volume, cpc },
      monthly_searches: months.map((m, i) => ({
        ...m,
        search_volume: Math.round((volume * season[i]!) / 10) * 10,
      })),
    })
    item.keyword_properties.keyword_difficulty = difficulty
    return [item]
  })
  result!.items_count = result!.items.length
  return JSON.stringify(body)
}

// The server uses the saved test account on its own, for the prices of its supplier. No name is
// looked up and no connection opens here, the free price question gets its answer locally
// and an order stays without one.
const prices = 'GET api.dataforseo.com/v3/appendix/user_data'
const order = 'POST api.dataforseo.com/v3/dataforseo_labs/google/keyword_overview/live'
const asked: string[] = []
dns.lookup = (() => Promise.resolve([{ address: '9.9.9.9', family: 4 }])) as never
https.request = ((options: RequestOptions, done: (response: Readable) => void) => {
  const target = `${String(options.method)} ${String(options.servername)}${String(options.path)}`
  asked.push(target)
  const request = new EventEmitter()
  const end = () => {
    if (target === prices)
      done(Object.assign(Readable.from([Buffer.from(priceReply())]), { statusCode: 200, headers: {} }))
    else request.emit('error', new Error('no network in this test'))
  }
  return Object.assign(request, { end: () => setImmediate(end) })
}) as never
syncBuiltinESMExports()

async function shots(page: Page, name: string, selector?: string) {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await verifyLayout(page, name + ' ' + String(width))
    // On a phone the whole page, a window only as it stands.
    const fullPage = width === 390 && !selector
    await page.screenshot({ path: `${folder}anbieter-${name}-${String(width)}.png`, fullPage })
  }
  await accessibility(page, selector)
  await page.setViewportSize({ width: 1440, height: 940 })
}

// The website with its keywords and the figures of the first supplier.
async function world(resources: AsyncDisposableStack) {
  const rates = exampleRates({ channel: 'selfhost', eurPerUsd: '0.9' })
  const p = resources.use(await product({ keywordRates: rates }, undefined, undefined, { open: false }))
  const { site, page } = p
  const t = resources.use(await orderFixture(rates, site))
  const { a, owner } = site.fixture
  await t.db.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  // The account the administrator saved, or the simulated one while there is none.
  const source = async () => {
    const send = (request: ProviderRequest) => Promise.resolve(answer(request))
    const { rows } = await t.db.query<Pick<DataForSeoProfile, 'settings' | 'grantId'> & Bound>(
      `SELECT settings,grant_id AS "grantId",version,price_version AS "priceVersion",valid_until::float8 AS "validUntil"
       FROM app.provider_setting WHERE kind='dataforseo'`,
    )
    if (!rows[0]) return { rates, simulate: send }
    const profile = { ...rows[0], password: 'nur-fuer-den-test', opened: true }
    const { org, customerA } = site.fixture
    return keywordSource(workspaceSupplier(profile, { org, site: a, customer: customerA }), send)
  }
  type Bound = { version: number; priceVersion: number; validUntil: number }
  const measure = async (targets: Awaited<ReturnType<typeof t.add>>) => {
    const quote = await t.offer(targets)
    assert.equal((await t.order(quote)).status, 202)
    const { id, workspaceId, organizationId } = quote
    const job = { v: 1 as const, id, workspaceId, organizationId }
    const outcome = await processKeywordOrder(await t.worker(), job, await source())
    assert.ok(outcome === 'completed' || outcome === 'partial', String(outcome))
  }
  // What the second supplier answered, stored as its worker stores it.
  const second = (id: string, value: object | null, at = Date.now() - 1000) =>
    t.db.query(
      `INSERT INTO data.supplier_metric(workspace_id,keyword_id,supplier,observed_at,value,account_hash)
       VALUES($1,$2,'seranking',$3,$4,$5)`,
      [a, id, at, value && JSON.stringify(value), createHash('sha256').update('test').digest('hex')],
    )
  const figures = (volume: number, difficulty: number | null) => ({
    ...{ volume, difficulty, competition: 41, cpc: null, intent: 'commercial' },
    trend: months.map((m, i) => ({
      month: `${String(m.year)}-${String(m.month).padStart(2, '0')}-01`,
      volume: Math.round((volume * season[i]!) / 10) * 10,
    })),
  })
  // The key never comes back.
  page.on('response', (response) => {
    if (!response.url().includes('/operator/providers')) return
    response.text().then(
      (text) => leaked.push(...(text.includes(seRankingKey) ? [response.url()] : [])),
      () => undefined,
    )
  })
  // The free check would leave the machine, so the test answers it.
  await page.route('**/api/v1/operator/providers/test', async (route) => {
    const { 'x-crawl-session': session = '' } = route.request().headers()
    const reply = await page.request.get(site.origin + '/api/v1/operator/providers', {
      headers: { 'X-Crawl-Session': session },
    })
    const view = (await reply.json()) as {
      items: { kind: string }[]
    }
    await route.fulfill({
      response: reply,
      json: {
        outcome: 'ok',
        settings: {
          ...view,
          items: view.items.map((item) =>
            item.kind === 'seranking' ? { ...item, testOutcome: 'ok', testedAt: Date.now() } : item,
          ),
        },
      },
    })
  })
  return { ...p, ...t, page, site, measure, second, figures }
}

const leaked: string[] = []
const field = (page: Page, name: string) => page.getByRole('dialog').getByLabel(name)

await test('one supplier: only the tip of a value names it, with its day', async () => {
  await using resources = new AsyncDisposableStack()
  const { page, site, add, measure, clean } = await world(resources)
  const [term, ...rest] = await add([
    ...['hochbeet kaufen', 'rasen mähen', 'terrasse bauen', 'gartenhaus'],
  ])
  await measure([term!, ...rest.slice(0, 2)])
  await page.goto(site.origin + '/#/datenbank?site=' + site.fixture.a)
  const table = page.getByRole('table').first()
  await table.getByText('33.100', { exact: true }).first().waitFor()
  await page
    .locator('.kl-price')
    .getByText(/^ca\. |^ohne Kosten$/)
    .waitFor()
  await page.getByRole('button', { name: 'Daten abrufen' }).waitFor()
  assert.equal(await page.locator('.src-v.marked').count(), 0)
  assert.doesNotMatch(await table.innerText(), /SE Ranking|DataForSEO/)
  await table.getByText('33.100', { exact: true }).first().hover()
  const tip = page.getByRole('tooltip')
  await tip.getByText('DataForSEO', { exact: true }).waitFor()
  assert.match(await tip.innerText(), /33\.100\s+\d{2}\.\d{2}\.\d{4}$/)
  await page.mouse.move(0, 0)
  await shots(page, 'einer-tabelle')
  await page.getByRole('button', { name: /^Filter/ }).click()
  await page
    .getByRole('tab', { name: /Volumen/ })
    .first()
    .waitFor()
  assert.equal(await page.getByRole('tab', { name: /Anbieter/ }).count(), 0)
  await page.keyboard.press('Escape')
  await page.goto(`${site.origin}/#/keyword?site=${site.fixture.a}&term=${term!.id}`)
  await page.getByText('33.100', { exact: true }).first().waitFor()
  assert.doesNotMatch(await page.getByRole('main').innerText(), /SE Ranking|DataForSEO/)
  assert.equal(await page.getByRole('button', { name: 'Zum Vergleich weitere Werte holen' }).count(), 0)
  await shots(page, 'einer-keyword')
  clean()
})

await test('both suppliers from the setup to the comparison', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const w = await world(resources)
  const { page, site, add, measure, second, figures, db } = w
  const { a } = site.fixture
  const ids = new Map<string, Awaited<ReturnType<typeof add>>[number]>()
  const phrases = [...Object.keys(firsts), 'terrasse bauen', 'gartenhaus', 'beet anlegen']
  for (const [i, target] of (await add(phrases)).entries()) ids.set(phrases[i]!, target)
  const id = (phrase: string) => ids.get(phrase)!.id
  const main = page.getByRole('main')
  const dialog = page.getByRole('dialog')

  await suite.test('the administrator connects them', async () => {
    await page.goto(site.origin + '/admin/providers')
    await main.getByRole('row').filter({ hasText: 'DataForSEO' }).getByRole('button').first().click()
    await field(page, 'API-Login').fill('betrieb@garten.example')
    await field(page, 'API-Passwort').fill('nur-fuer-den-test')
    await dialog.getByRole('button', { name: 'Speichern' }).click()
    await dialog.getByText('Gespeichert. Die Änderung gilt sofort.').waitFor()
    await page.keyboard.press('Escape')
    // Until the second one is connected there is no table of who delivers first.
    assert.equal(await main.getByText('Zuerst').count(), 0)
    await shots(page, 'admin-einer')
    await main.locator('details.ad-more > summary').click()
    await main.getByRole('listitem').filter({ hasText: 'SE Ranking' }).getByRole('button').click()
    await dialog.locator('summary').click()
    assert.equal(await field(page, 'Preis je 1.000 Punkte').inputValue(), '0,18')
    await shots(page, 'admin-formular', 'dialog[open]')
    await field(page, 'API-Schlüssel').fill(seRankingKey)
    await dialog.getByRole('button', { name: /Speichern|Verbinden/ }).click()
    await dialog.getByText('Verbindung funktioniert').waitFor()
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    await main.getByText('Keyword-Kennzahlen').first().waitFor()
    assert.deepEqual(leaked, [])
    await shots(page, 'admin-tabelle')
    const swap = main.getByRole('button', { name: 'Keyword-Kennzahlen: SE Ranking zuerst' })
    await swap.focus()
    await page.keyboard.press('Enter')
    await page.getByText('Keyword-Kennzahlen kommen ab jetzt zuerst von SE Ranking.').waitFor()
    await main.getByRole('button', { name: 'Keyword-Kennzahlen: DataForSEO zuerst' }).click()
    await page.getByText('Keyword-Kennzahlen kommen ab jetzt zuerst von DataForSEO.').waitFor()
  })

  await measure([...ids.values()].slice(0, 5))
  await second(id('hochbeet kaufen'), figures(27100, 35))
  await second(id('rasen mähen'), figures(8100, 44), Date.now() - 60 * day)
  await second(id('terrasse bauen'), figures(5400, 30))
  await second(id('gartenhaus'), null)

  await suite.test('the table names the source of every value', async () => {
    await page.goto(site.origin + '/#/datenbank?site=' + a)
    const row = (phrase: string) => main.getByRole('row').filter({ hasText: phrase })
    const range = row('hochbeet kaufen').getByText('27.100 bis 33.100')
    await range.waitFor()
    await row('hochbeet kaufen').getByText('35, andere Skala').waitFor()
    await row('gartenhaus').getByText('Keine Daten').waitFor()
    await main.getByRole('button', { name: '1 fehlenden Wert holen' }).waitFor()
    await page
      .locator('.kl-price')
      .getByText(/^höchstens \d+,\d{2}\s€$/)
      .filter({ visible: true })
      .first()
      .waitFor()
    await range.focus()
    const tip = page.getByRole('tooltip')
    await tip.getByText('Suchvolumen im Monat').waitFor()
    assert.deepEqual(await tip.locator('dt').allTextContents(), ['DataForSEO', 'SE Ranking'])
    await shots(page, 'tabelle')
    await page.setViewportSize({ width: 1440, height: 940 })
    await range.hover()
    await tip.waitFor()
    await page.screenshot({ path: folder + 'anbieter-tabelle-tooltip-1440.png' })
    await page.keyboard.press('Escape')
    await tip.waitFor({ state: 'hidden' })
    // A value of the other supplier is reachable by keyboard and says why it is there.
    const filled = row('terrasse bauen').getByText('5.400', { exact: true })
    await filled.hover()
    await tip.getByText('DataForSEO hat für dieses Keyword keinen Wert.').waitFor()
    await page.mouse.move(0, 0)
  })

  await suite.test('the difficulty of the other scale stays behind', async () => {
    const sort = main.getByRole('columnheader', { name: /Schwierigkeit/ }).getByRole('button')
    for (let turn = 0; turn < 2; turn++) {
      await sort.click()
      await main.getByText('Ab hier andere Skala').waitFor()
      const rows = await main.locator('tbody tr').allTextContents()
      const split = rows.findIndex((text) => text.includes('Ab hier andere Skala'))
      assert.ok(split > 0)
      assert.ok(rows[split + 1]?.includes('terrasse bauen'), rows.join('\n'))
    }
    await shots(page, 'sortiert')
  })

  await suite.test('the filter counts for the table, the totals and the export', async () => {
    const pane = async (name: string) => {
      await main.locator('button[title="Filter"]').click()
      await dialog.getByRole('tab', { name: /^Anbieter/ }).click()
      await dialog.getByRole('radio', { name: new RegExp('^' + name) }).check()
    }
    await pane('Nur SE Ranking')
    await dialog.getByText('3 Keywords mit Werten').first().waitFor()
    await shots(page, 'filter', 'dialog[open]')
    await dialog.getByRole('button', { name: /Keywords? anzeigen|Treffer/ }).click()
    await main.getByText('27.100', { exact: true }).first().waitFor()
    assert.match(page.url(), /supplier=seranking/)
    assert.equal(await main.getByText('33.100', { exact: true }).count(), 0)
    assert.equal(await main.locator('.src-v.marked:not(.quiet)').count(), 0)
    await shots(page, 'gefiltert')
    await main.getByRole('button', { name: 'Exportieren' }).click()
    await dialog.waitFor()
    await page.keyboard.press('Escape')
    await pane('Automatisch')
    await dialog.getByRole('button', { name: /Keywords? anzeigen|Treffer/ }).click()
    await main.getByText('27.100 bis 33.100').waitFor()
    assert.doesNotMatch(page.url(), /supplier=/)
  })

  await suite.test('one price for both, bought once', async () => {
    const button = main.getByRole('button', { name: '1 fehlenden Wert holen' })
    await page
      .locator('.kl-price')
      .getByText(/^höchstens/)
      .filter({ visible: true })
      .first()
      .waitFor()
    await button.click()
    await dialog.getByText('Fehlende Werte ergänzen', { exact: false }).first().waitFor()
    await dialog.getByText('Ohne Lücken kostet es nichts.', { exact: false }).waitFor()
    await dialog.getByText('Heute im Tageslimit übrig').waitFor()
    assert.equal(await dialog.getByText(/SE Ranking|DataForSEO/).count(), 0)
    await shots(page, 'vorschau', 'dialog[open]')
    const keys: (string | undefined)[] = []
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/orders/data'))
        keys.push(request.headers()['idempotency-key'])
    })
    await dialog.getByRole('button', { name: /^Holen für höchstens/ }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(keys.length, 1)
    await main.getByRole('button', { name: 'Wird geholt' }).waitFor()
    assert.ok(await main.getByRole('button', { name: 'Wird geholt' }).isDisabled())
    await shots(page, 'laeuft')
    await db.query(
      `UPDATE data.discovery_task SET state='completed',charged_cents=1,held_cents=0,finished_at=$1,
         progress=progress||'{"asked":1,"delivered":0,"reason":null}'::jsonb WHERE kind='supplier_metrics' AND state='queued'`,
      [Date.now()],
    )
    await main.getByRole('button', { name: /^Datenabrufe/ }).click()
    await dialog.getByRole('button', { name: 'Fehlende Werte ergänzt' }).click()
    await dialog.getByText('Über dein Konto bei SE Ranking').waitFor()
    await shots(page, 'beleg', 'dialog[open]')
    await page.keyboard.press('Escape')
  })

  await suite.test('the keyword page compares both', async () => {
    const open = (phrase: string) => page.goto(`${site.origin}/#/keyword?site=${a}&term=${id(phrase)}`)
    await open('kompost anlegen')
    const compare = main.getByRole('button', { name: 'Zum Vergleich weitere Werte holen' })
    await compare.waitFor()
    await page
      .locator('.kl-price')
      .getByText(/^höchstens/)
      .filter({ visible: true })
      .nth(1)
      .waitFor()
    await shots(page, 'keyword-einer')
    await compare.click()
    await dialog.getByText(/^Bleibt erhalten · Werte vom/).waitFor()
    await shots(page, 'keyword-vergleich', 'dialog[open]')
    await page.keyboard.press('Escape')
    await open('hochbeet kaufen')
    await main.getByText('27.100 bis 33.100').waitFor()
    const place = async () =>
      Promise.all(
        [main.locator('.kp-cards'), main.locator('.kp-chart').first()].map((part) => part.boundingBox()),
      )
    // The whole head is there, so the choice itself must not move anything.
    await page.locator('.kp .kl-price:not(.pending)').first().waitFor()
    const before = await place()
    await shots(page, 'keyword-dataforseo')
    await main.getByRole('button', { name: 'SE Ranking', exact: true }).click()
    await main.getByText('27.100', { exact: true }).first().waitFor()
    assert.deepEqual(await place(), before)
    await main.getByRole('button', { name: 'Beide', exact: true }).click()
    await main.locator('.tone-bars-legend').waitFor()
    assert.deepEqual(await place(), before)
    await main.getByText(/^Werte vom .* und vom /).waitFor()
    await shots(page, 'keyword-beide')
    await main.locator('.tone-bar').nth(3).focus()
    await page.screenshot({ path: folder + 'anbieter-keyword-balken-1440.png' })
    await open('rasen mähen')
    await main.getByText(/^8\.100 vom /).waitFor()
  })

  await suite.test('paid from a balance, the price and the receipt say so', async () => {
    const [quotes, orders] = ['**/quotes/data', '**/orders/data']
    type Quote = { second: object }
    for (const [channel, markupPercent, payer] of [
      ['cloud', 50, /^Guthaben von /],
      ['connect', 40, 'Guthaben bei Crawl Foundry'],
    ] as const) {
      await page.route(quotes, async (route) => {
        const response = await route.fetch()
        const quote = (await response.json()) as Quote
        const second = { ...quote.second, channel, markupPercent }
        await route.fulfill({ response, json: { ...quote, second, remainingCents: 1234 } })
      })
      await page.route(orders, async (route) => {
        const response = await route.fetch()
        const { items } = (await response.json()) as { items: object[] }
        await route.fulfill({ response, json: { items: items.map((item) => ({ ...item, channel })) } })
      })
      await page.goto(`${site.origin}/#/keyword?site=${a}&term=${id('kompost anlegen')}`)
      await page.reload()
      await main.getByRole('button', { name: 'Zum Vergleich weitere Werte holen' }).click()
      await dialog.getByText(payer).waitFor()
      await dialog
        .getByText(`Zuzüglich ${String(markupPercent)} % Aufschlag.`, { exact: false })
        .waitFor()
      await dialog.getByText('Aktuell verfügbar').waitFor()
      await dialog.getByText('12,34 €').waitFor()
      assert.equal(await dialog.getByText(/SE Ranking|DataForSEO|Tageslimit/).count(), 0)
      await shots(page, 'vorschau-' + channel, 'dialog[open]')
      await page.keyboard.press('Escape')
      await page.goto(site.origin + '/#/datenbank?site=' + a)
      await main.getByRole('button', { name: /^Datenabrufe/ }).click()
      await dialog.getByRole('button', { name: 'Fehlende Werte ergänzt' }).click()
      await dialog.getByText(payer).waitFor()
      assert.equal(await dialog.getByText('Über dein Konto', { exact: false }).count(), 0)
      await page.keyboard.press('Escape')
      await page.unroute(quotes)
      await page.unroute(orders)
    }
    await page.reload()
  })

  await suite.test('English and the other scheme', async () => {
    await page.getByRole('button', { name: 'Sprache wechseln · EN' }).click()
    await page.goto(site.origin + '/#/datenbank?site=' + a)
    await main.getByText('27,100 to 33,100').waitFor()
    await main.getByText('35, other scale').waitFor()
    await shots(page, 'tabelle-en')
    await page.getByRole('button', { name: 'Dark theme' }).click()
    await page.goto(`${site.origin}/#/keyword?site=${a}&term=${id('hochbeet kaufen')}`)
    await main.getByRole('button', { name: 'Both', exact: true }).click()
    await shots(page, 'keyword-beide-en-dunkel')
  })
  w.clean()
})

await test('outside only the free price question and the one confirmed order were asked', () => {
  const orders = asked.filter((target) => target !== prices)
  assert.ok(orders.length <= 1, orders.join())
  for (const target of orders) assert.equal(target, order)
})
