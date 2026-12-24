import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { type Market, MutationResult } from '@crawlfoundry/contracts/keywords'
import {
  ConfirmOrder,
  KeywordOrder,
  KeywordOrders,
  KeywordQuote,
  QuoteRequest,
} from '@crawlfoundry/contracts/keyword-orders'
import { exampleRates, confirmation } from '../keyword-orders.ts'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'
import { accessibility, verifyLayout } from './checks.ts'

async function products(site: Awaited<ReturnType<typeof product>>['site']) {
  const owner = await featureClient(site, 'owner')
  const base = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/keywords/'
  const library = site.origin + '/#/datenbank?site=' + site.fixture.a
  const add = async (phrase: string, tracked = true, market: Partial<Market> = {}) => {
    const data = MutationResult.parse(
      await ok(
        await owner.call('keywords/import', {
          market: 'DE',
          language: 'de',
          device: 'mobile',
          engine: 'google',
          location: null,
          ...market,
          source: 'manual',
          list: null,
          maximumCents: 0,
          tracked,
          entries: [{ phrase, topic: null }],
        }),
      ),
    )
    assert.ok(data.ids[0])
    return data.ids[0]
  }
  return { owner, base, library, add }
}

async function fund(site: Awaited<ReturnType<typeof product>>['site'], resources: AsyncDisposableStack) {
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  resources.defer(() => db.end())
  await db.query('UPDATE billing.wallet SET balance=1000 WHERE organization_id=$1', [site.fixture.org])
  return db
}

await test('one explicitly confirmed quote covers grouped saved rows and survives a lost connection and reload', async () => {
  await using p = await product({ keywordRates: exampleRates() })
  const { site, page, dialog, click, visible, accept, screens } = p
  const { add, library, base, owner } = await products(site)
  await using resources = new AsyncDisposableStack()
  const db = await fund(site, resources)
  await add('Rosen')
  await add('Tulpen')
  await add('rosen', true, { device: 'desktop' })
  const keys: string[] = []
  const confirmations: ConfirmOrder[] = []
  await page.route(base + 'orders', async (route) => {
    const request = route.request()
    if (request.method() === 'GET') return route.fallback()
    const key = request.headers()['idempotency-key']
    assert.ok(key)
    keys.push(key)
    confirmations.push(ConfirmOrder.parse(request.postDataJSON()))
    if (keys.length === 1) return route.abort('connectionfailed')
    return route.fallback()
  })
  await page.goto(library)
  await visible('Datenabrufe')
  await page.getByRole('checkbox', { name: 'Seite auswählen' }).check()
  // The price stands next to the button before anyone clicks it.
  await page
    .getByRole('region', { name: 'Auswahl' })
    .locator('.kl-price')
    .getByText(/^ca\. \d+,\d{2}\s*€$|^ohne Kosten$/)
    .filter({ visible: true })
    .waitFor()
  await click('Daten abrufen')
  await dialog.getByText('Testabruf', { exact: true }).waitFor()
  await dialog.screenshot({ path: '.agent-work/staging/browser/keyword-orders-options.png' })
  assert.equal(keys.length, 0)
  const response = page.waitForResponse(base + 'quotes')
  await accept('Preis prüfen')
  const quote = KeywordQuote.parse(await (await response).json())
  assert.equal(quote.items.length, 3)
  assert.equal(quote.maximumCents, 3)
  await dialog.getByText(/2 neue Abfragen/).waitFor()
  await dialog.getByText(/Zahler ·/).waitFor()
  await dialog.getByText(/kein echtes Guthaben/).waitFor()
  await dialog.getByText('Grundpreis', { exact: true }).waitFor()
  await dialog.getByText('0,015 €', { exact: true }).waitFor()
  await dialog.getByText('2 × 0,0075 €', { exact: true }).waitFor()
  await dialog.getByText(/0,03\s*€/).waitFor()
  await dialog.getByText('Gültig bis', { exact: true }).waitFor()
  assert.equal(keys.length, 0)
  assert.equal((await db.query('SELECT FROM billing.keyword_journal')).rowCount, 0)
  await screens('keyword-orders-review')
  const buy = dialog.getByRole('button', { name: 'Testabruf bestätigen' })
  await buy.evaluate((element) => {
    if (element instanceof HTMLButtonElement) {
      element.click()
      element.click()
    }
  })
  await dialog.getByText(/Bestätigung konnte nicht geprüft/).waitFor()
  assert.equal(keys.length, 1)
  const accepted = page.waitForResponse(
    (r) => r.url() === base + 'orders' && r.request().method() === 'POST',
  )
  await accept('Bestätigung erneut senden')
  const order = KeywordOrder.parse(await (await accepted).json())
  assert.equal(order.id, quote.id)
  assert.equal(keys.length, 2)
  assert.equal(keys[0], keys[1])
  assert.deepEqual(confirmations, [confirmation(quote), confirmation(quote)])
  assert.equal((await db.query('SELECT FROM billing.keyword_journal')).rowCount, 1)
  const status = KeywordOrders.parse(await ok(await owner.call('keywords/orders')))
  assert.deepEqual(status.orders, [order])
  await page.reload()
  const history = page.getByRole('button', { name: /Datenabrufe/ })
  await history.click()
  await dialog.getByText('Eingereiht', { exact: true }).waitFor()
  await dialog.getByText('Abrechnung offen', { exact: true }).waitFor()
  await dialog.getByText(order.id, { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await history.evaluate((button) => button === document.activeElement), true)
  p.clean()
})

await test('a price preview cannot survive a profile switch and lost acknowledgement needs no second submission', async () => {
  await using p = await product({ keywordRates: exampleRates() })
  const { site, page, dialog, click, accept } = p
  const { base, add, owner, library } = await products(site)
  await using resources = new AsyncDisposableStack()
  const db = await fund(site, resources)
  const id = await add('Bergsee')
  // Only preview the paid action label. The actual API remains on the
  // isolated test profile and no order can be sent while previewing.
  let preview = true
  let posts = 0
  await page.route(base + 'orders', async (route) => {
    if (route.request().method() === 'GET') {
      if (!preview) return route.fallback()
      const response = await route.fetch({ maxRedirects: 0 })
      const status = KeywordOrders.parse(await response.json())
      assert.equal(status.simulated, true)
      return route.fulfill({ response, json: { ...status, simulated: false } })
    }
    assert.equal(preview, false)
    posts++
    const response = await route.fetch({ maxRedirects: 0 })
    assert.ok(response.ok())
    assert.equal(KeywordOrder.parse(await response.json()).simulated, true)
    // Drop the reply after the disposable database has accepted the order.
    return route.abort('connectionfailed')
  })
  await page.route(
    base + 'quotes',
    async (route) => {
      const response = await route.fetch({ maxRedirects: 0 })
      const quote = KeywordQuote.parse(await response.json())
      assert.equal(quote.simulated, true)
      return route.fulfill({ response, json: { ...quote, simulated: false } })
    },
    { times: 1 },
  )
  await page.goto(site.origin + '/#/keyword?site=' + site.fixture.a + '&term=' + id)
  await click('Daten abrufen')
  await accept('Preis prüfen')
  await dialog.getByText('Deutschland · Deutsch · Mobil', { exact: true }).waitFor()
  const paid = dialog.getByRole('button', { name: /Kostenpflichtig abrufen · max\. 0,\d{2}\s*€/ })
  await paid.waitFor()
  assert.equal(posts, 0)
  assert.equal((await db.query('SELECT FROM billing.keyword_journal')).rowCount, 0)
  preview = false
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await paid.count(), 0)
  await click('Daten abrufen')
  const result = page.waitForResponse(base + 'quotes')
  await accept('Preis prüfen')
  const quote = KeywordQuote.parse(await (await result).json())
  assert.equal(quote.simulated, true)
  // Exercise the receipt fallback before the separate SSE refresh can
  // replace the whole view. The order endpoint stays live throughout.
  const resume = Promise.withResolvers<void>()
  const dashboard = site.origin + '/api/v1/dashboard'
  await page.route(dashboard, async (route) => {
    await resume.promise
    await route.fallback()
  })
  try {
    await accept('Testabruf bestätigen')
    await dialog.getByText('Eingereiht', { exact: true }).waitFor()
    await dialog.locator('summary').click()
    await dialog.getByText(quote.id, { exact: true }).waitFor()
    await page.keyboard.press('Escape')
  } finally {
    resume.resolve()
    await page.unroute(dashboard)
  }
  const status = KeywordOrders.parse(await ok(await owner.call('keywords/orders')))
  assert.equal(status.orders[0]?.id, quote.id)
  assert.equal(posts, 1)
  assert.equal((await db.query('SELECT FROM billing.keyword_journal')).rowCount, 1)
  // The pending charge belongs to the site, even when no saved row remains.
  await ok(
    await owner.call('keywords/modify', {
      targets: [{ id, version: 0 }],
      change: { type: 'delete', confirmed: true },
    }),
  )
  await page.goto(library)
  await p.visible('Noch keine Keywords gespeichert')
  const history = page.getByRole('button', { name: /Datenabrufe.*Eingereiht/ })
  await history.click()
  await dialog.getByText('Abrechnung offen', { exact: true }).waitFor()
  await dialog.getByText(quote.id, { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  assert.equal(posts, 1)
  p.clean()
})

await test('detail applies quote expiry, cached data, depth, scope and own-account pricing before any confirmation', async () => {
  await using p = await product({
    keywordRates: exampleRates({ channel: 'selfhost', serp100: '0.101234' }),
  })
  const { site, page, dialog, click, accept, visible } = p
  const { owner, base, library, add } = await products(site)
  const row = await add('Rosen')
  await add('Tulpen', false, { market: 'AT' })
  await add('Beet', true, { location: 'Dresden' })
  const requests: QuoteRequest[] = []
  let mode: 'normal' | 'expire' | 'cached' | 'hold' = 'normal'
  let confirmations = 0
  const paused = Promise.withResolvers<void>(),
    ready = Promise.withResolvers<void>()
  page.on('request', (req) => {
    if (req.url() === base + 'orders' && req.method() === 'POST') confirmations++
  })
  await page.route(base + 'quotes', async (route) => {
    requests.push(QuoteRequest.parse(route.request().postDataJSON()))
    const response = await route.fetch({ maxRedirects: 0 })
    const quote = KeywordQuote.parse(await response.json())
    if (mode === 'hold') {
      ready.resolve()
      await paused.promise
    }
    if (mode === 'expire') quote.expiresAt = quote.createdAt + 100
    if (mode === 'normal' && quote.availability && quote.depth) {
      quote.availability = KeywordQuote.shape.availability.parse({
        ...quote.availability,
        budget: { maximumCents: quote.depth === 100 ? 10 : 2, eurPerUsd: '0.95' },
      })
    }
    if (mode === 'cached') {
      quote.items = quote.items.map((item) => ({ ...item, unit: null, measuredAt: Date.now() - 3500 }))
      quote.externalUsd = '0'
      assert.equal(quote.maximumCents, 0)
    }
    await route.fulfill({ response, json: quote }).catch(() => undefined)
  })
  // The page asks for a price preview on its own. Let it finish, or it would take
  // the place of the reviewed quote in the handler above.
  const previewed = () => page.locator('.kl-price').filter({ visible: true }).first().waitFor()
  await page.goto(library)
  await visible('Datenabrufe')
  await page.getByRole('checkbox', { name: 'Rosen DE mobile auswählen' }).check()
  await page.getByRole('checkbox', { name: 'Tulpen AT mobile auswählen' }).check()
  await click('Daten abrufen')
  const kind = dialog.getByRole('combobox', { name: 'Daten abrufen' })
  assert.equal(await kind.locator('option[value="tracking"]').count(), 0)
  await kind.selectOption('metrics')
  await dialog.getByText(/demselben Land/).waitFor()
  assert.ok(await dialog.getByRole('button', { name: 'Preis prüfen' }).isDisabled())
  await page.keyboard.press('Escape')
  await click('Beet')
  await click('Daten abrufen')
  await dialog.getByText(/Ortszusatz/).waitFor()
  assert.ok(await dialog.getByRole('button', { name: 'Preis prüfen' }).isDisabled())
  assert.equal(requests.length, 0)
  await page.keyboard.press('Escape')
  await page.goto(site.origin + '/#/keyword?site=' + site.fixture.a + '&term=' + row)
  await previewed()
  await click('Daten abrufen')
  mode = 'cached'
  await accept('Preis prüfen')
  await dialog.getByText(/Alle ausgewählten Daten sind aktuell/).waitFor()
  assert.equal(await dialog.getByRole('button', { name: 'Testabruf bestätigen' }).count(), 0)
  await accept('Zurück')
  await dialog.getByRole('checkbox', { name: /Alle neu abrufen/ }).check()
  mode = 'expire'
  await accept('Preis prüfen')
  await dialog.getByText(/Angebot ist abgelaufen/).waitFor()
  assert.equal(requests.at(-1)?.fresh, true)
  assert.equal(await dialog.getByRole('button', { name: 'Testabruf bestätigen' }).count(), 0)
  await accept('Zurück')
  await kind.selectOption('tracking')
  assert.equal(await dialog.getByRole('checkbox').count(), 0)
  await dialog.getByRole('combobox', { name: 'Geprüfte Tiefe' }).selectOption('100')
  mode = 'normal'
  await accept('Preis prüfen')
  await dialog
    .getByText(/0,11 USD/)
    .first()
    .waitFor()
  await dialog.getByText('1 USD = 0,95 EUR').waitFor()
  await dialog.getByText('Reservierung im Tagesbudget').waitFor()
  assert.deepEqual(requests.at(-1), {
    kind: 'tracking',
    depth: 100,
    fresh: true,
    targets: [{ id: row, version: 0 }],
  })
  await accessibility(page)
  await page.keyboard.press('Escape')
  await click('Sprache wechseln · EN')
  await click('Dark theme')
  await click('Get data')
  await dialog.getByRole('combobox').selectOption('serp')
  await accept('Check price')
  await dialog
    .getByText(/0\.02 USD/)
    .first()
    .waitFor()
  await dialog.getByText('1 USD = 0.95 EUR').waitFor()
  await dialog.getByText('Daily budget reservation').waitFor()
  assert.equal(requests.at(-1)?.depth, 10)
  await page.setViewportSize({ width: 375, height: 845 })
  await verifyLayout(page, 'Keyword order on mobile')
  await accessibility(page)
  await dialog.screenshot({ path: '.agent-work/staging/browser/keyword-orders-selfhost.png' })
  await page.setViewportSize({ width: 1440, height: 940 })
  await page.evaluate(() => {
    document.documentElement.style.zoom = '2'
  })
  await verifyLayout(page, 'Keyword order zoom')
  await page.evaluate(() => {
    document.documentElement.style.zoom = ''
  })
  // An operator may withdraw a profile even when the workspace is still accessible.
  await page.route(
    base + 'orders',
    async (route) => {
      const response = await route.fetch({ maxRedirects: 0 })
      const status = KeywordOrders.parse(await response.json())
      await route.fulfill({ response, json: { ...status, enabled: false } })
    },
    { times: 1 },
  )
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await page.getByText(/0\.02 USD/).count(), 0)
  assert.equal(await page.getByRole('button', { name: 'Get data' }).count(), 0)
  await page.reload()
  await previewed()
  await click('Get data')
  mode = 'hold'
  try {
    await accept('Check price')
    await ready.promise
    await ok(
      await owner.call('settings/modules', {
        level: 'organization',
        feature: 'keywords',
        version: 0,
        enabled: false,
      }),
    )
    await dialog.waitFor({ state: 'hidden' })
  } finally {
    paused.resolve()
  }
  await page.unrouteAll({ behavior: 'wait' })
  assert.equal(await page.getByRole('button', { name: 'Get data' }).count(), 0)
  assert.equal(confirmations, 0)
  p.clean()
})

await test('disabled profiles hide new requests but retain authorised receipts and unresolved charges', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, dialog, accept } = p
  const { add, base, library } = await products(site)
  const actions = page.getByRole('button', { name: /Daten abrufen|Datenabrufe/ })
  let writes = 0
  page.on('request', (req) => {
    if (req.method() === 'POST' && [base + 'quotes', base + 'orders'].includes(req.url())) writes++
  })
  await page.goto(library)
  await page.getByRole('heading', { name: 'Keyword-Datenbank' }).waitFor()
  assert.equal(await actions.count(), 0)
  const id = await add('Frische Kräuter')
  const detail = site.origin + '/#/keyword?site=' + site.fixture.a + '&term=' + id
  const first = page.waitForResponse(base + 'orders')
  await page.goto(detail)
  const disabled = KeywordOrders.parse(await (await first).json())
  assert.equal(disabled.enabled, false)
  assert.deepEqual(disabled.orders, [])
  await page.getByRole('heading', { name: 'Frische Kräuter' }).waitFor()
  assert.equal(await actions.count(), 0)

  // Inject only the history projection. No worker or supplier is involved.
  const now = Date.now()
  const partial = KeywordOrder.parse({
    id: randomUUID(),
    workspaceId: site.fixture.a,
    organizationId: site.fixture.org,
    kind: 'serp',
    depth: 100,
    channel: 'cloud',
    simulated: true,
    priceVersion: 1,
    state: 'partial',
    requested: 3,
    cached: 1,
    delivered: 1,
    maximumCents: 30,
    chargedCents: 15,
    createdAt: now - 40000,
    finishedAt: now - 10000,
    nextCheckAt: null,
    reducedUrls: true,
  })
  const checking = KeywordOrder.parse({
    ...partial,
    id: randomUUID(),
    state: 'acceptance_unknown',
    delivered: 0,
    chargedCents: null,
    nextCheckAt: now + 60000,
    finishedAt: null,
    reducedUrls: false,
  })
  let denied = false
  await page.route(base + 'orders', async (route) => {
    assert.equal(route.request().method(), 'GET')
    const response = await route.fetch({ maxRedirects: 0 })
    const live = KeywordOrders.parse(await response.json())
    await route.fulfill({
      response,
      json: KeywordOrders.parse({
        ...live,
        canOrder: !denied,
        orders: denied ? [] : [partial, checking],
      }),
    })
  })
  await page.reload()
  const history = page.getByRole('button', { name: /Datenabrufe.*Bestätigung wird geprüft/ })
  await history.click()
  assert.equal(await page.getByRole('button', { name: 'Daten abrufen', exact: true }).count(), 0)
  await dialog.getByText('Teilweise geliefert').waitFor()
  // One table row per request, the first one's amounts below without sentences.
  await dialog.getByRole('columnheader', { name: 'Kosten' }).waitFor()
  await dialog
    .getByText(/Abgerechnet.*0,15/)
    .first()
    .waitFor()
  await dialog.getByRole('button', { name: 'ID kopieren' }).waitFor()
  await dialog.locator('.ko-row').nth(1).click()
  await dialog.getByText('Nächste Prüfung', { exact: true }).waitFor()
  assert.equal(await dialog.getByText(/Starte keinen weiteren Abruf/).count(), 0)
  await accessibility(page)
  await dialog.screenshot({ path: '.agent-work/staging/browser/keyword-orders-archive.png' })
  denied = true
  await accept('Status prüfen')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await page.getByText(/Abgerechnet.*0,15/).count(), 0)
  assert.equal(await actions.count(), 0)
  assert.equal(writes, 0)
  p.clean()
})
