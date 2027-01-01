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
import { accessibility, verifyLayout, windowEverywhere } from './checks.ts'
import { switchLanguage, switchTheme } from './language.ts'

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
  const { site, page, dialog, click, accept, screens } = p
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
  await page.getByRole('button', { name: /^Datenabrufe/ }).waitFor()
  await page.route(base + 'quotes', (route) => route.abort(), { times: 1 })
  await page.getByRole('checkbox', { name: 'Seite auswählen' }).check()
  const selection = page.getByRole('region', { name: 'Auswahl' })
  const retry = selection.getByRole('button', { name: 'Preis kostenlos erneut prüfen' })
  await retry.waitFor()
  assert.ok(await selection.getByRole('button', { name: 'Daten abrufen' }).isDisabled())
  await retry.click()
  // The price stands next to the button before anyone clicks it.
  await page
    .getByRole('region', { name: 'Auswahl' })
    .locator('.kl-price')
    .getByText(/^ca\. \d+,\d{2}\s*€$|^ohne Kosten$/)
    .filter({ visible: true })
    .waitFor()
  await click('Daten abrufen')
  await dialog.getByText('3 Keywords · Deutschland · Deutsch', { exact: true }).waitFor()
  await windowEverywhere(page, 'abruf-auswahl')
  assert.equal(keys.length, 0)
  const response = page.waitForResponse(base + 'quotes')
  await accept('Preis prüfen')
  const quote = KeywordQuote.parse(await (await response).json())
  assert.equal(quote.items.length, 3)
  assert.equal(quote.maximumCents, 3)
  // The second step names every item, the payer and the end of the price. Nothing is hidden.
  const fact = (text: string | RegExp) => dialog.locator('.rk-add-facts > div', { hasText: text })
  await fact(/^Neue Abfragen · 2\szu\s7,50\s€\sje\s1\.0000,01\s€$/).waitFor()
  await fact(/^Grundpreis0,02\s€$/).waitFor()
  await fact(/^Gleichwertig, nur einmal abgerufen · ein Keywordkostenlos$/).waitFor()
  assert.equal(quote.simulated, true)
  await fact(/^ZahlerTestguthaben von /).waitFor()
  await fact(/^Aktuell verfügbar10,00\s€$/).waitFor()
  await fact(/^Preis gültig bis\d{2}:\d{2} Uhr$/).waitFor()
  assert.match(await dialog.locator('.kd-order').innerText(), /0,03\s*€\s*höchstens/)
  await dialog.getByText(/kein echtes Guthaben/).waitFor()
  assert.equal(keys.length, 0)
  assert.equal((await db.query('SELECT FROM billing.keyword_journal')).rowCount, 0)
  await screens('keyword-orders-review')
  await windowEverywhere(page, 'abruf-kosten')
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

await test('a long selection keeps the window within every screen and survives going back', async () => {
  await using p = await product({ keywordRates: exampleRates() })
  const { site, page, dialog, click, accept, clean } = p
  const { add, library } = await products(site)
  await using resources = new AsyncDisposableStack()
  await fund(site, resources)
  const long = 'hochbeete aus lärchenholz für kleine balkone und dachterrassen günstig online kaufen '
  for (let n = 1; n <= 6; n++)
    await add(long + String(n), true, n > 3 ? { market: 'AT', device: 'desktop' } : {})
  await page.goto(library)
  const kind = dialog.getByRole('combobox').first()
  const depth = dialog.getByRole('combobox').nth(1)
  const rows = dialog.locator('.ko-selection li')
  for (const [name, open, check, back] of [
    ['', 'Daten abrufen', 'Preis prüfen', 'Zurück'],
    ['-en', 'Get data', 'Check price', 'Back'],
  ] as const) {
    if (name) await switchLanguage(page, 'EN')
    await page.getByRole('checkbox', { name: name ? 'Select page' : 'Seite auswählen' }).setChecked(true)
    await click(open)
    await kind.selectOption('serp')
    await depth.selectOption('50')
    assert.equal(await rows.count(), 4)
    await dialog.getByRole('button', { name: name ? 'Next page' : 'Nächste Seite' }).click()
    await windowEverywhere(page, 'abruf-lang-auswahl' + name)
    assert.equal(await rows.count(), 2)
    await accept(check)
    await dialog.locator('.kd-order').waitFor()
    await windowEverywhere(page, 'abruf-lang-kosten' + name)
    await accept(back)
    assert.deepEqual([await kind.inputValue(), await depth.inputValue()], ['serp', '50'])
    // A click beside the window keeps what was chosen.
    await page.mouse.click(5, 5)
    assert.equal(await depth.inputValue(), '50')
    await page.keyboard.press('Escape')
    await click(name ? 'Discard' : 'Verwerfen')
    await dialog.waitFor({ state: 'hidden' })
  }
  clean()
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
  await page.goto(site.origin + '/#/keyword?site=' + site.fixture.a + '&term=' + id)
  // Only the dialog's quote should use the paid profile.
  await page.locator('.kl-price').filter({ visible: true }).first().waitFor()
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
  await click('Daten abrufen')
  await accept('Preis prüfen')
  await dialog
    .getByText('1 Keyword · Deutschland · Deutsch · Mobil', { exact: true })
    .filter({ visible: true })
    .waitFor()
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
  const { site, page, dialog, click, accept } = p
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
  await page.getByRole('button', { name: /^Datenabrufe/ }).waitFor()
  await page.getByRole('checkbox', { name: 'Rosen DE mobile auswählen' }).check()
  await page.getByRole('checkbox', { name: 'Tulpen AT mobile auswählen' }).check()
  await click('Daten abrufen')
  const kind = dialog.getByRole('combobox', { name: 'Daten abrufen' })
  assert.equal(await kind.locator('option[value="tracking"]').count(), 0)
  await kind.selectOption('metrics')
  await dialog.getByText(/demselben Land/).waitFor()
  assert.ok(await dialog.getByRole('button', { name: 'Preis prüfen' }).isDisabled())
  await page.keyboard.press('Escape')
  await click('Verwerfen')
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
  await windowEverywhere(page, 'abruf-aktuell')
  assert.equal(await dialog.getByRole('button', { name: 'Testabruf bestätigen' }).count(), 0)
  await accept('Zurück')
  await dialog.getByRole('checkbox', { name: /Alle neu abrufen/ }).check()
  mode = 'expire'
  await accept('Preis prüfen')
  await dialog.getByText(/Angebot ist abgelaufen/).waitFor()
  await dialog.getByRole('button', { name: 'Preis neu berechnen' }).waitFor()
  assert.equal(requests.at(-1)?.fresh, true)
  assert.equal(await dialog.getByRole('button', { name: 'Testabruf bestätigen' }).count(), 0)
  await accept('Zurück')
  await kind.selectOption('tracking')
  // A ranking check is always new, so there is nothing to choose.
  const fresh = dialog.getByRole('checkbox', { name: /Alle neu abrufen/ })
  assert.ok((await fresh.isChecked()) && (await fresh.isDisabled()))
  await dialog.getByRole('combobox', { name: 'Geprüfte Tiefe' }).selectOption('100')
  mode = 'normal'
  await accept('Preis prüfen')
  // The amounts are in euros, what the supplier invoices in dollars stands in their tip.
  await dialog.locator('[aria-description*="1 USD = 0,95 EUR"]').first().waitFor()
  assert.match(await dialog.innerText(), /0,1\d\s€/)
  assert.doesNotMatch(await dialog.innerText(), /USD/)
  await windowEverywhere(page, 'abruf-eigener-zugang')
  assert.deepEqual(requests.at(-1), {
    kind: 'tracking',
    depth: 100,
    fresh: true,
    targets: [{ id: row, version: 0 }],
  })
  await accessibility(page)
  await page.keyboard.press('Escape')
  await click('Verwerfen')
  await switchLanguage(page, 'EN')
  await switchTheme(page, 'dark')
  await click('Get data')
  await dialog.getByRole('combobox').selectOption('serp')
  await accept('Check price')
  await dialog.locator('[aria-description*="1 USD = 0.95 EUR"]').first().waitFor()
  assert.match(await dialog.innerText(), /€0\.0\d/)
  assert.equal(requests.at(-1)?.depth, 10)
  await page.setViewportSize({ width: 375, height: 845 })
  await verifyLayout(page, 'Keyword order on mobile')
  await accessibility(page)
  // The longest form: an own supplier account with its rate and reservation, in English.
  await windowEverywhere(page, 'abruf-eigener-zugang-en')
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
  assert.equal(await page.getByText(/€0\.0\d/).count(), 0)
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
