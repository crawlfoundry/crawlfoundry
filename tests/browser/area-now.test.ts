// Measuring a stored grid from the bar below its map: choice, price, expiry, balance, purchase,
// progress, result and refusal, both maps, both themes and languages, three widths. Whatever the
// bar says, neither it nor anything around it may move.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import type { Page } from 'playwright'
import {
  AreaQuote,
  AreaScheduleResult,
  buildAreaPoints,
  MeasureShown,
  type AreaMeasurement,
  type MapsMeasurement,
} from '@crawlfoundry/contracts/documents'
import { featureClient, ok } from '../features.ts'
import { exampleRates } from '../keyword-orders.ts'
import { mapsFixture, ownPlace, rivalPlace } from '../maps-fixture.ts'
import { storeMaps } from '../maps-store.ts'
import { pictures } from './browser.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'
import { theme } from './ranking-fixture.ts'

const shot = async (page: Page, name: string) => {
  if (pictures)
    await page.screenshot({
      path: `.agent-work/staging/browser/jetzt-messen-${name}.png`,
      fullPage: true,
    })
}
const parts = [
  '.ar-main',
  '.ar-canvas',
  '.ar-summary',
  '.an-frame',
  '.an-row',
  '.ar-table-head',
  '.ar-extras',
]
const boxes = (page: Page) =>
  page.evaluate(
    (selectors) =>
      selectors.map((part) => {
        const box = document.querySelector(part)?.getBoundingClientRect()
        return [part, ...(box ? [box.left, box.top + scrollY, box.width, box.height] : [])].join(' ')
      }),
    parts,
  )

const words = [
  ...['gartencenter', 'pflanzen kaufen', 'gärtnerei', 'blumenerde', 'gartenmöbel', 'hochbeet kaufen'],
  ...['rollrasen', 'obstbäume', 'gartengeräte', 'grabpflege', 'baumschule', 'weihnachtsbaum'],
]
const spot = { center: { lat: 53.55, lon: 9.935 }, radiusM: 2500, grid: '5x5' as const }
const market = { market: 'DE' as const, language: 'de' as const, engine: 'google' as const }
const day = 86_400_000
const ranks = (seed: number) => (index: number) => {
  const value = ((index * 7 + seed * 5) % 23) + 1
  return value > 20 ? null : value
}

function organic(phrase: string, observedAt: number, seed: number): AreaMeasurement {
  const rank = ranks(seed)
  return {
    ...{ kind: 'areaMeasurement', domain: 'garten.example', rivals: ['beet.example'], phrase },
    market: { ...market, device: 'mobile', location: 'Hamburg-Altona' },
    ...{ observedAt, source: 'Local Tracking', sourceVersion: '1', depth: 20 },
    ...{ center: spot.center, radiusM: spot.radiusM },
    points: buildAreaPoints(spot.center, spot.radiusM, spot.grid).map((point, index) => ({
      ...point,
      urls: Array.from({ length: 20 }, (_, n) =>
        n + 1 === rank(index) ? 'https://garten.example/' : `https://beet.example/seite-${n + 1}`,
      ),
    })),
  }
}
function listed(phrase: string, observedAt: number, seed: number): MapsMeasurement {
  const rank = ranks(seed)
  const base = mapsFixture(observedAt)
  return {
    ...base,
    ...{ phrase, ...spot, places: [ownPlace, rivalPlace] },
    market: { ...base.market, location: 'Hamburg-Altona' },
    points: buildAreaPoints(spot.center, spot.radiusM, spot.grid).map((point, index) => ({
      ...point,
      result: { checked: 20, rank: rank(index), places: rank(index) === 1 ? [0, 1] : [1] },
    })),
  }
}

await test('a stored grid is measured from the bar below its map', async () => {
  const rates = exampleRates({ validUntil: Date.now() + 14 * day })
  await using p = await product({ keywordRates: rates }, undefined, undefined, { open: false })
  const { page, site } = p
  await using resources = new AsyncDisposableStack()
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  resources.defer(() => admin.end())
  await admin.query('UPDATE billing.wallet SET balance=2460 WHERE organization_id=$1', [
    site.fixture.org,
  ])
  const owner = await featureClient(site, 'owner')
  const now = Date.now()
  const documents = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/documents/'

  const keep = async (body: AreaMeasurement) => {
    const id = randomUUID()
    const save = { id, version: null, maximumCents: 0, title: 'Hamburg-Altona', body }
    await ok(await owner.call('documents/save', save))
    return id
  }
  const grid = async (more: object = {}) => {
    const config = { location: 'Hamburg-Altona', ...market, ...spot, depth: 20, keywords: words }
    const { item } = AreaScheduleResult.parse(
      await ok(
        await owner.call('documents/change-area-schedule', {
          ...{ action: 'save', cadence: 'weekly', maximumRuns: 12, firstAt: null },
          ...{ capPerRunCents: null, capTotalCents: null },
          config: { ...config, devices: ['mobile', 'desktop'], ...more },
        }),
      ),
    )
    assert.ok(item)
    return item
  }
  // A run as the worker stores it.
  const run = async (schedule: string, state: string, at: number, results: string[] = [], done = 0) => {
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO jobs.area_run(schedule_id,workspace_id,organization_id,customer_id,epoch,approval_hash,
         slot_at,accepted_at,maximum_cents,cost_cents,state,next_check,surface,documents,position_index,sent_index,settled_at)
       SELECT id,workspace_id,organization_id,customer_id,epoch,$2,$3::bigint,$3::bigint,50,
         CASE WHEN $4='running' THEN NULL ELSE 31 END,$4,$3::bigint,coalesce(config->>'surface','organic'),$5::uuid[],$6::int,$6::int,
         CASE WHEN $4='running' THEN NULL ELSE $3::bigint+60000 END FROM jobs.area_schedule WHERE id=$1 RETURNING id`,
      [schedule, 'a'.repeat(64), at, state, results, done],
    )
    return rows[0]!.id
  }
  const last = []
  for (const [index, phrase] of words.entries()) {
    if (index < 3) await keep(organic(phrase, now - 9 * day + index, index))
    last.push(await keep(organic(phrase, now - 2 * day - index * 1000, index + 1)))
  }
  const plan = await grid()
  await run(plan.id, 'ready', now - 2 * day, last)

  // What the browser gets and sends. The shown price is what it confirms.
  let twist = (quote: AreaQuote): AreaQuote => quote
  const quotes: AreaQuote[] = []
  const bought: MeasureShown[] = []
  await page.route(documents + 'preview-area-schedule', async (route) => {
    const response = await route.fetch()
    if (!response.ok()) return route.fulfill({ response })
    const quote = twist(AreaQuote.parse(await response.json()))
    quotes.push(quote)
    return route.fulfill({ response, json: quote })
  })
  page.on('request', (request) => {
    if (request.url() === documents + 'measure-area')
      bought.push(MeasureShown.parse(request.postDataJSON()))
  })
  // The words a customer reads, not those of the simulated account.
  const real = (quote: AreaQuote): AreaQuote => ({ ...quote, simulated: false })
  twist = real

  const bar = page.getByRole('region', { name: 'Jetzt messen' })
  const buy = bar.getByRole('button', { name: /^Für höchstens .* messen$/ })
  const says = (text: string | RegExp) => bar.getByText(text).first().waitFor()
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(site.origin + '/#/gebiet?site=' + site.fixture.a + '&areaDoc=' + last[0])
  await buy.waitFor()
  await says('12 Keywords')
  await says(/^300 × .* · gültig bis /)
  await says(/^Guthaben von /)
  await says('24,60 € verfügbar')
  const before = await boxes(page)
  const still = async (state: string) => assert.deepEqual(await boxes(page), before, state)
  await shot(page, 'preis-1440-hell')
  await accessibility(page)
  await verifyLayout(page, 'measure bar')

  // The price in detail opens above the page.
  await bar.getByRole('button', { name: /gültig bis/ }).click()
  await page
    .getByRole('dialog', { name: 'Preis im Einzelnen' })
    .getByText('Bezahlt aus')
    .or(page.getByRole('dialog', { name: 'Preis im Einzelnen' }).getByText(/^Guthaben von /))
    .first()
    .waitFor()
  await shot(page, 'preis-einzeln-1440-hell')
  await accessibility(page)
  await still('details open')
  await page.keyboard.press('Escape')

  // Five of twelve keywords. The row keeps its place, the price follows the choice.
  const field = bar.getByRole('button', { name: /Keywords?$/ })
  await field.click()
  const menu = page.getByRole('dialog', { name: 'Keywords für diese Messung' })
  await menu.getByRole('button', { name: 'Keine auswählen' }).click()
  await says('Wähle mindestens ein Keyword')
  await still('nothing chosen')
  for (const phrase of words.slice(0, 5)) await menu.getByLabel(phrase, { exact: true }).check()
  await says('5 von 12 Keywords')
  await says(/^125 × /)
  await shot(page, 'auswahl-1440-hell')
  await accessibility(page)
  await still('menu open')
  await page.keyboard.press('Escape')
  await bar.getByRole('button', { name: 'Beide' }).click()
  await says(/^250 × /)
  await bar.getByRole('button', { name: 'Mobil' }).click()
  await says(/^125 × /)
  await still('another device')
  // Going back to a choice uses the offer it already had.
  const known = quotes.length
  await bar.getByRole('button', { name: 'Beide' }).click()
  await says(/^250 × /)
  await bar.getByRole('button', { name: 'Mobil' }).click()
  await says(/^125 × /)
  assert.equal(quotes.length, known)
  await theme(page, true)
  await shot(page, 'preis-1440-dunkel')
  await accessibility(page)
  await theme(page, false)

  // The choice belongs to the grid and stays when another keyword is shown.
  await page.getByRole('button', { name: /^pflanzen kaufen/ }).click()
  await page.locator('.ar-current').getByText('pflanzen kaufen').waitFor()
  await says('5 von 12 Keywords')
  await page.getByRole('button', { name: /^gartencenter/ }).click()
  await page.locator('.ar-current').getByText('gartencenter').waitFor()

  // Not enough balance, no price, and an expired one.
  const choose = async (phrase: string, on: boolean) => {
    await field.click()
    await menu.getByLabel(phrase, { exact: true }).setChecked(on)
    await page.keyboard.press('Escape')
  }
  twist = (quote) => {
    const rest = real(quote)
    return {
      ...{ ...rest, reason: 'balance' },
      availability: rest.availability && {
        ...{ ...rest.availability, reason: 'balance' },
        availableCents: 12 as never,
      },
    }
  }
  await choose('rollrasen', true)
  await says('Das Guthaben reicht nicht')
  await still('short balance')
  await shot(page, 'guthaben-1440-hell')
  await accessibility(page)
  twist = (quote) => ({ ...real(quote), validUntil: 1 })
  await choose('obstbäume', true)
  await says('Der Preis ist abgelaufen')
  await still('expired')
  await shot(page, 'abgelaufen-1440-hell')
  assert.equal(await buy.count(), 0)
  twist = real
  await bar.getByRole('button', { name: 'Preis neu holen' }).click()
  await says(/^175 × /)

  // Somebody changes the grid at the same moment: the server refuses the old price.
  await page.route(
    documents + 'measure-area',
    async (route) => {
      await ok(
        await owner.call('documents/change-area-schedule', {
          ...{ action: 'save', id: plan.id, version: plan.version, cadence: 'weekly', maximumRuns: 11 },
          ...{ firstAt: null, capPerRunCents: null, capTotalCents: null, config: plan.config },
        }),
      )
      await route.continue()
    },
    { times: 1 },
  )
  await buy.click()
  await says('Preis oder Raster haben sich geändert')
  await still('refused')
  await shot(page, 'geaendert-1440-hell')
  await bar.getByRole('button', { name: 'Preis neu holen' }).click()
  await buy.waitFor()
  await choose('rollrasen', false)
  await choose('obstbäume', false)
  await says(/^125 × /)

  // One click buys exactly the price that is shown.
  const shown = quotes.at(-1)!
  await buy.click()
  await says('Messung startet gleich')
  const order = bought.at(-1)!
  assert.deepEqual(
    [order.offerId, order.maximumCents, order.keywords, order.devices, order.confirmed],
    [shown.offerId, shown.maximumCents, words.slice(0, 5), ['mobile'], true],
  )
  await still('waiting')
  await shot(page, 'startet-1440-hell')
  const { rows } = await admin.query<{ id: string }>(
    'SELECT id FROM jobs.area_schedule WHERE source=$1',
    [plan.id],
  )
  const copy = rows[0]!.id
  await admin.query(
    `UPDATE jobs.area_schedule SET state='complete',next_at=NULL,admitted=1 WHERE id=$1`,
    [copy],
  )
  const open = await run(copy, 'running', now, [], 82)
  await says('Messung läuft')
  await says(/^82 von 125 · höchstens /)
  await still('running')
  await shot(page, 'laeuft-1440-hell')
  await accessibility(page)
  await theme(page, true)
  await shot(page, 'laeuft-1440-dunkel')
  await theme(page, false)
  // Leaving the page loses nothing.
  await page.reload()
  await says(/^82 von 125 · höchstens /)
  await says('5 von 12 Keywords')

  // The result is there and opens on the map.
  const fresh: string[] = []
  for (const [index, phrase] of words.slice(0, 5).entries())
    fresh.push(await keep(organic(phrase, Date.now() - index, index + 9)))
  await admin.query(
    `UPDATE jobs.area_run SET state='ready',cost_cents=31,position_index=125,sent_index=125,documents=$2,settled_at=$3 WHERE id=$1`,
    [open, fresh, Date.now()],
  )
  await says('Messung fertig')
  await says(/^Berechnet: 0,31/)
  await still('finished')
  await shot(page, 'fertig-1440-hell')
  await accessibility(page)
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith('/areaMeasurement/' + fresh[0])),
    bar.getByRole('button', { name: 'Ergebnis ansehen' }).click(),
  ])
  await buy.waitFor()
  await still('result shown')

  // A run without a result says so, and measuring again shows the price first.
  const failed = await admin.query<{ id: string }>(
    `INSERT INTO jobs.area_schedule(workspace_id,organization_id,customer_id,epoch,actor,access_stamp,modules_stamp,config,
       points_count,units_per_run,cadence,maximum_runs,source,created_at,updated_at,state,admitted)
     SELECT workspace_id,organization_id,customer_id,epoch,actor,access_stamp,modules_stamp,config,points_count,units_per_run,
       cadence,1,source,created_at+1,updated_at+1,'complete',1 FROM jobs.area_schedule WHERE id=$1 RETURNING id`,
    [copy],
  )
  await run(failed.rows[0]!.id, 'failed', Date.now() + 1000)
  await page.reload()
  await says('Kein Ergebnis')
  await still('failed')
  await shot(page, 'kein-ergebnis-1440-hell')
  await bar.getByRole('button', { name: 'Neu messen' }).click()
  await buy.waitFor()

  // A tablet, a phone and English.
  await page.setViewportSize({ width: 900, height: 1000 })
  await buy.waitFor()
  await verifyLayout(page, 'measure bar 900')
  await shot(page, 'preis-900-hell')
  await page.setViewportSize({ width: 390, height: 844 })
  await buy.scrollIntoViewIfNeeded()
  await verifyLayout(page, 'measure bar 390')
  await shot(page, 'preis-390-hell')
  const phone = await boxes(page)
  await buy.click()
  await says('Messung startet gleich')
  assert.deepEqual(await boxes(page), phone, 'phone, waiting')
  await shot(page, 'startet-390-hell')
  await accessibility(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await admin.query(`DELETE FROM jobs.area_schedule WHERE source=$1 AND state='active'`, [plan.id])

  // A measurement without a stored grid leads to setting one up.
  const alone = await keep({ ...organic('gartenhaus', now - day, 4), source: 'Import' })
  // Its earlier dates arrive late. Neither the map nor the bar moves when they do.
  const late = Promise.withResolvers<void>()
  let held = 0
  const series = '**/api/v1/workspaces/*/**'
  await page.route(series, async (route) => {
    const asked = route.request().url() + (route.request().postData() ?? '')
    if (/areaSeries/.test(asked) && asked.includes(alone)) {
      held++
      await late.promise
    }
    await route.fallback()
  })
  await page.goto(site.origin + '/#/gebiet?site=' + site.fixture.a + '&areaDoc=' + alone)
  await says('Hierzu gibt es kein gespeichertes Raster')
  await still('no grid, dates on their way')
  assert.ok(held > 0, 'the dates were held back')
  late.resolve()
  await page.waitForLoadState('networkidle')
  await still('no grid')
  await page.unroute(series)
  await shot(page, 'ohne-raster-1440-hell')
  await bar.getByRole('button', { name: 'Raster anlegen' }).click()
  await p.dialog.getByLabel('Standort').waitFor()
  await page.keyboard.press('Escape')

  await page.goto(site.origin + '/#/gebiet?site=' + site.fixture.a + '&areaDoc=' + last[2])
  // A run without a result is still named after the page was left.
  await says('Kein Ergebnis')
  await bar.getByRole('button', { name: 'Neu messen' }).click()
  await buy.waitFor()
  await page.getByRole('button', { name: /· EN$/ }).click()
  const english = page.getByRole('region', { name: 'Measure now' })
  await english.getByRole('button', { name: /^Measure for at most / }).waitFor()
  await still('english')
  await shot(page, 'preis-1440-englisch')
  await page.getByRole('button', { name: /· DE$/ }).click()

  // The same bar below Google Maps.
  const business = await ok(
    await owner.call('keywords/businesses', {
      ...{ action: 'save', cid: ownPlace.cid, placeId: ownPlace.placeId, name: ownPlace.name },
      ...{ address: ownPlace.address, position: spot.center },
    }),
  )
  const [own] = (business as { items: { id: string }[] }).items
  assert.ok(own)
  const identity = { id: own.id, cid: ownPlace.cid, placeId: ownPlace.placeId, name: ownPlace.name }
  const maps = await grid({ surface: 'maps', business: identity, keywords: words.slice(0, 5) })
  await storeMaps(
    site.urls,
    site.fixture.a,
    words.slice(0, 5).map((phrase, index) => {
      const body = listed(phrase, now - 2 * day - index * 1000, index + 2)
      return { ...body, business: { ...body.business, ...identity } as typeof body.business }
    }),
  )
  const stored = await admin.query<{ id: string }>(
    `SELECT id FROM data.document WHERE kind='mapsMeasurement' ORDER BY created_at DESC`,
  )
  const places = stored.rows.map((row) => row.id)
  await run(maps.id, 'ready', now - 2 * day, places)
  await page.goto(
    site.origin + '/#/gebiet?site=' + site.fixture.a + '&arSurface=maps&areaDoc=' + places[0],
  )
  await buy.waitFor()
  await says('5 Keywords')
  await shot(page, 'maps-1440-hell')
  await verifyLayout(page, 'maps bar')
  p.clean()
})
