import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { domainProfileService } from '@crawlfoundry/core/domain-profile'
import { DomainModules, ModulesQuery } from '@crawlfoundry/contracts/domain-profile'
import { gap, save } from '../db/market-lists-fixture.ts'
import type { APIResponse } from 'playwright'
import { AccountState } from '@crawlfoundry/contracts/account'
import { MarketOrder, MarketQuote, ConfirmMarket } from '@crawlfoundry/contracts/market-orders'
import { QuoteMarket } from '@crawlfoundry/contracts/market-library'
import { competitorPoolService } from '@crawlfoundry/core/competitors'
import { account as accounts } from '@crawlfoundry/database'
import { serveBundle } from './bundle.ts'
import { product } from './product.ts'

const simulation = () => product(undefined, undefined, undefined, { marketPurchases: { manual: true } })

async function comparison({ site }: Awaited<ReturnType<typeof simulation>>) {
  const rate = site.marketSupplier?.domainSnapshot
  assert.ok(rate)
  const rival = 'rosenhof.example'
  await competitorPoolService(site.db).change(site.fixture.owner, site.fixture.a, {
    domain: rival,
    state: 'confirmed',
    source: 'analysis',
  })
  return { rival, rate, url: site.origin + '/#/domains?site=' + site.fixture.a + '&zeit=30' }
}

await test('retrying either competitor price check never buys the selection', async () => {
  await using p = await simulation()
  const { page } = p
  const { url } = await comparison(p)
  let orders = 0
  page.on('request', (request) => {
    if (request.url().endsWith('/documents/buy-market')) orders++
  })
  await page.route('**/competitors/prices', (route) => route.abort(), { times: 1 })
  await page.goto(url)
  const retry = page.getByRole('button', { name: 'Preis kostenlos erneut prüfen' })
  await retry.waitFor()
  assert.ok(await page.getByRole('button', { name: 'Marktdaten abrufen', exact: true }).isDisabled())
  await retry.click()
  await page
    .getByRole('button', { name: /^Marktdaten abrufen · / })
    .first()
    .click()
  const dialog = page.getByRole('dialog')
  const buy = dialog.getByRole('button', { name: /^Für .* kaufen$/ })
  await page.route('**/documents/quote-market', (route) => route.abort(), { times: 1 })
  await buy.click()
  await retry.waitFor()
  await dialog.getByRole('alert').first().waitFor()
  assert.ok(await buy.isDisabled())
  await retry.click()
  await dialog
    .locator('.ca-buy-foot button:enabled')
    .filter({ hasText: /kaufen/ })
    .waitFor()
  assert.equal(orders, 0)
  p.clean()
})

await test('competitor matrix checks every selected price before reserving the first cent', async () => {
  await using p = await simulation()
  const { page } = p
  const { rival, rate, url } = await comparison(p)
  const quotes: MarketQuote[] = []
  const buys: ConfirmMarket[] = []
  const headers: (string | undefined)[] = []
  await page.route('**/documents/quote-market', async (route) => {
    const request = QuoteMarket.parse(route.request().postDataJSON())
    if (request.selection.domain === rival) rate.maximumCents = 18
    const response = await route.fetch()
    quotes.push(MarketQuote.parse(await response.json()))
    await route.fulfill({ response })
  })
  page.on('request', (request) => {
    if (request.url().endsWith('/documents/buy-market')) {
      headers.push(request.headers()['x-crawl-quiet-cents'])
      buys.push(ConfirmMarket.parse(request.postDataJSON()))
    }
  })
  await page.goto(url)
  const buy = page.getByRole('button', { name: /^Marktdaten abrufen · / }).first()
  const dialog = page.getByRole('dialog', { name: 'Marktdaten kaufen' })
  const confirm = dialog.getByRole('button', { name: /^Für .* kaufen$/ })
  await buy.click()
  assert.match(await confirm.innerText(), /0,51/)
  await dialog.getByRole('button', { name: 'Abbrechen' }).click()
  assert.equal(quotes.length, 0)
  await buy.click()
  await confirm.click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(quotes.at(-1)?.maximumCents, 18)
  assert.equal(buys.length, 0)
  await page.getByText(/Das Angebot ist nicht mehr gültig/).waitFor()
  assert.deepEqual(
    quotes.map((q) => q.matchesPreview),
    [true, true, false],
  )
  await page
    .getByRole('button', { name: /^Marktdaten abrufen · 0,54/ })
    .first()
    .click()
  assert.match(await confirm.innerText(), /0,54/)
  assert.equal(buys.length, 0)
  const refreshed = page.waitForResponse('**/domain-profile/modules')
  await confirm.click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal((await refreshed).status(), 200)
  assert.equal(quotes.length, 6)
  assert.ok(quotes.slice(3).every((q) => q.matchesPreview && q.simulated))
  assert.deepEqual(
    buys.map((b) => b.id),
    quotes.slice(3).map((q) => q.id),
  )
  assert.deepEqual(
    buys.map((b) => b.maximumCents),
    [18, 18, 18],
  )
  assert.deepEqual(headers, [undefined, undefined, undefined])
  await page.waitForLoadState('networkidle')
  p.clean()
})

await test('a revoked quiet competitor purchase reopens only the unaccepted cells', async () => {
  await using p = await simulation()
  const { page } = p
  const { rate, url } = await comparison(p)
  rate.maximumCents = 3
  const quiet: (string | undefined)[] = []
  const accepted: MarketOrder[] = []
  let accountReads = 0
  page.on('request', (request) => {
    if (request.method() === 'GET' && request.url().endsWith('/api/v1/account')) accountReads++
  })
  await page.route('**/documents/buy-market', async (route) => {
    quiet.push(route.request().headers()['x-crawl-quiet-cents'])
    // Another session lowers the limit to the selection total. Each part
    // individually would still fit, so the original nine cents matter.
    if (quiet.length === 2)
      await accounts.update(p.site.db, p.site.fixture.owner, {
        action: 'purchases',
        purchases: { quiet: true, limitCents: 9 },
      })
    const response = await route.fetch()
    if (quiet.length === 2) assert.equal(response.status(), 409)
    else accepted.push(MarketOrder.parse(await response.json()))
    await route.fulfill({ response })
  })
  const account = page.waitForResponse('**/api/v1/account')
  await page.goto(url)
  await (await account).finished()
  await page
    .getByRole('button', { name: /^Marktdaten abrufen · 0,09/ })
    .first()
    .click()
  const dialog = page.getByRole('dialog', { name: 'Marktdaten kaufen' })
  const confirm = dialog.getByRole('button', { name: /^Für 0,06.* kaufen$/ })
  await confirm.waitFor()
  assert.deepEqual(quiet, ['9', '9'])
  const refreshed = page.waitForResponse('**/domain-profile/modules')
  await confirm.click()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(quiet, ['9', '9', undefined, undefined])
  assert.equal(new Set(accepted.map((o) => [o.domain, o.report?.type].join('|'))).size, 3)
  await (await refreshed).finished()
  await page.waitForLoadState('networkidle')
  assert.equal(accountReads, 1)
  p.clean()
})

await test('a lost confirmation on a nine-cent competitor selection stops the remaining order', async () => {
  await using p = await simulation()
  const { page } = p
  const { rate, url } = await comparison(p)
  rate.maximumCents = 3
  const accepted: MarketOrder[] = []
  await page.route('**/documents/buy-market', async (route) => {
    const response = await route.fetch()
    accepted.push(MarketOrder.parse(await response.json()))
    if (accepted.length === 2) await route.abort()
    else await route.fulfill({ response })
  })
  const account = page.waitForResponse('**/api/v1/account')
  await page.goto(url)
  assert.deepEqual(AccountState.parse(await (await account).json()).purchases, {
    quiet: true,
    limitCents: 10,
  })
  const buy = page.getByRole('button', { name: /^Marktdaten abrufen · 0,09/ }).first()
  await buy.waitFor()
  const refreshed = page.waitForResponse('**/domain-profile/modules')
  await buy.click()
  await page.getByText(/Die Bestätigung ist unklar/).waitFor()
  assert.equal((await refreshed).status(), 200)
  assert.equal(accepted.length, 2)
  assert.equal(new Set(accepted.map((o) => o.id)).size, 2)
  assert.ok(accepted.every((o) => o.maximumCents === 3 && o.simulated && o.state === 'queued'))
  assert.equal(await page.getByRole('dialog').count(), 0)
  await page.waitForLoadState('networkidle')
  p.clean()
})

await test('a price that rises after the first competitor part is confirmed again and no part is bought twice', async () => {
  await using p = await simulation()
  const { page } = p
  const { rate, url } = await comparison(p)
  rate.maximumCents = 3
  const answers: { status: number; order: MarketOrder | undefined }[] = []
  let limited = 0
  let refusal: APIResponse | undefined
  await page.route('**/documents/buy-market', async (route) => {
    if (answers.length + 1 === limited) {
      // The headers of a real refusal, only its reason is the reached limit.
      assert.ok(refusal)
      answers.push({ status: 409, order: undefined })
      return route.fulfill({
        response: refusal,
        json: { error: 'limit_reached', requestId: randomUUID() },
      })
    }
    // The supplier raises its price while the second part is on its way.
    if (answers.length === 1) rate.maximumCents = 4
    const response = await route.fetch()
    const status = response.status()
    if (status === 409) refusal = response
    answers.push({
      status,
      order: status === 200 ? MarketOrder.parse(await response.json()) : undefined,
    })
    await route.fulfill({ response })
  })
  const account = page.waitForResponse('**/api/v1/account')
  await page.goto(url)
  await (await account).finished()
  await page
    .getByRole('button', { name: /^Marktdaten abrufen · 0,09/ })
    .first()
    .click()
  const dialog = page.getByRole('dialog', { name: 'Marktdaten kaufen' })
  const confirm = dialog.getByRole('button', { name: /^Für .* kaufen$/ })
  // The refused part asks again. Its old price no longer holds, so nothing more is sent.
  await confirm.waitFor()
  assert.deepEqual(
    answers.map((a) => a.status),
    [200, 409],
  )
  await confirm.click()
  await page.getByText(/Das Angebot ist nicht mehr gültig/).waitFor()
  assert.equal(answers.length, 2)
  // The list shows the new price. The part already on its way costs nothing again.
  const reopen = async () => {
    await page.reload()
    await page
      .getByRole('button', { name: /^Marktdaten abrufen · 0,12/ })
      .first()
      .click()
    assert.match(await confirm.innerText(), /0,12/)
  }
  limited = 4
  await reopen()
  await confirm.click()
  await dialog.waitFor({ state: 'hidden' })
  await page.getByText(/^Gerade nicht bestellbar/).waitFor()
  assert.deepEqual(
    answers.map((a) => a.status),
    [200, 409, 200, 409],
  )
  await reopen()
  // Ignore the reload's initial read and wait for the last order's own refresh.
  const [refresh] = await Promise.all([
    page.waitForEvent('requestfinished', (request) => {
      const order = answers[4]?.order
      if (!order || request.method() !== 'POST' || !request.url().endsWith('/domain-profile/modules'))
        return false
      return ModulesQuery.parse(request.postDataJSON()).watch?.includes(order.id) === true
    }),
    confirm.click(),
  ])
  assert.equal((await refresh.response())?.status(), 200)
  await dialog.waitFor({ state: 'hidden' })
  const orders = answers.flatMap((a) => (a.order ? [a.order] : []))
  assert.deepEqual(
    orders.map((o) => o.maximumCents),
    [3, 4, 4],
  )
  assert.equal(new Set(orders.map((o) => [o.domain, o.report?.type].join('|'))).size, 3)
  await page.waitForLoadState('networkidle')
  p.clean()
})

// The page rebuilds itself when a right changes. The person still has to learn that
// the rest of the confirmed order was dropped.
await test('a right withdrawn between two parts stops the order with a notice', async () => {
  await using p = await simulation()
  const { site } = p
  const { rate, url } = await comparison(p)
  rate.maximumCents = 3
  const links = site.marketSupplier?.marketLinks
  assert.ok(links)
  links.maximumCents = 1
  const { editor, a } = site.fixture
  const grant = (level: 'edit' | 'read') =>
    p.grant(editor.subject, { role: 'member', scope: 'site', level, billing: false, targets: [a] })
  await grant('edit')
  const browser = p.context.browser()
  assert.ok(browser)
  const context = await browser.newContext({
    viewport: { width: 1440, height: 940 },
    serviceWorkers: 'block',
  })
  try {
    await context.route(
      (target) => target.origin !== site.origin && !['blob:', 'data:'].includes(target.protocol),
      (route) => route.abort('blockedbyclient'),
    )
    await serveBundle(context, site.origin)
    const login = await context.request.post(site.origin + '/api/v1/login', {
      headers: { origin: site.origin },
      data: { email: 'editor@demo.example', password: site.password },
    })
    assert.equal(login.status(), 200)
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    const answers: number[] = []
    await page.route('**/documents/buy-market', async (route) => {
      if (answers.length === 1) await grant('read')
      const response = await route.fetch()
      answers.push(response.status())
      await route.fulfill({ response })
    })
    const account = page.waitForResponse('**/api/v1/account')
    await page.goto(url)
    await (await account).finished()
    await page
      .getByRole('button', { name: /^Marktdaten abrufen · 0,09/ })
      .first()
      .click()
    const confirm = page.getByRole('dialog').getByRole('button', { name: /^Für .* abrufen$/ })
    const notice = page
      .getByRole('alert')
      .filter({ hasText: 'Die weiteren Bereiche wurden nicht bestellt' })
    if (await confirm.isVisible()) await confirm.click()
    await notice.waitFor()
    await notice.getByText('Dafür fehlt dir die Berechtigung.').waitFor()
    assert.deepEqual(answers, [200, 403])
    await notice.getByRole('button', { name: 'Schließen' }).click()
    await notice.waitFor({ state: 'detached' })
  } finally {
    await context.close()
  }
  p.clean()
})

await test('only an outdated report can be renewed and the preview never buys it', async () => {
  await using p = await simulation()
  const { page, site } = p
  const { rival, url } = await comparison(p)
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  const domain = 'garten.example'
  try {
    await save({ admin }, site.fixture.a, 'domainReport', 14, {
      ...gap(rival, [['gartenbank', 2, 400]]),
      partial: true,
      total: 4300,
    })
    await save({ admin }, site.fixture.a, 'domainReport', 0, {
      ...gap('removed.example', [['nicht sichtbar', 2, 400]]),
      partial: true,
      total: 9000,
    })
    for (const [host, days] of [
      [domain, 7],
      [rival, 6],
    ] as const)
      await save({ admin }, site.fixture.a, 'linkReport', days, {
        domain: host,
        delivery: 'purchase',
        report: { type: 'linkTotals', rows: [{ links: 22 }] },
      })
    await save({ admin }, site.fixture.a, 'domainReport', 30, {
      domain: rival,
      delivery: 'purchase',
      report: { type: 'pages', rows: [{ url: 'https://rosenhof.example/', organic: { keywords: 4 } }] },
    })
    await save({ admin }, site.fixture.a, 'domainReport', 29, {
      domain: rival,
      delivery: 'purchase',
      report: { type: 'totals', rows: [{ organic: { keywords: 9 } }] },
    })
    await domainProfileService(site.db).open(site.fixture.owner, site.fixture.a, {
      domain,
      surface: 'competitors',
    })
    const requests: QuoteMarket[] = []
    const buys: ConfirmMarket[] = []
    page.on('request', (r) => {
      if (r.url().endsWith('/quote-market')) requests.push(QuoteMarket.parse(r.postDataJSON()))
      if (r.url().endsWith('/buy-market')) buys.push(ConfirmMarket.parse(r.postDataJSON()))
    })
    await page.goto(url)
    await page
      .getByRole('tab', { name: 'Keywords' })
      .or(page.getByRole('link', { name: 'Keywords' }))
      .first()
      .click()
    const gaps = page.locator('.cg')
    await gaps.getByText(`Von ${rival} sind 1 von 4.300 Keywords gespeichert.`).waitFor()
    await gaps.getByRole('button', { name: 'gartenbank' }).waitFor()
    assert.doesNotMatch(await gaps.innerText(), /removed.example|9\.000/)
    await gaps.getByRole('button', { name: /Marktdaten/ }).click()
    const matrix = page.getByRole('dialog', { name: 'Marktdaten kaufen' })
    await matrix.getByText(/14 Tage alt/).waitFor()
    await matrix.getByText(/30 Tage alt/).waitFor()
    await matrix.getByText(/7 Tage alt/).waitFor()
    assert.doesNotMatch(await matrix.innerText(), /29 Tage alt|6 Tage alt/)
    assert.equal(requests.length, 0)
    await matrix.getByRole('button', { name: 'Vorschau prüfen' }).click()
    const preview = page.getByRole('dialog', { name: 'Neu abrufen' })
    await preview.getByText(/Höchstens gesamt/).waitFor()
    assert.deepEqual(
      requests.map((r) => [r.report?.type, r.report?.rival, r.refresh]),
      [['gap', rival, true]],
    )
    assert.equal(buys.length, 0)
    await preview.getByRole('button', { name: /^Für .* kaufen$/ }).click()
    await preview.waitFor({ state: 'hidden' })
    assert.equal(buys.length, 1)
    assert.equal(requests.length, 1)
  } finally {
    await admin.end()
  }
})

await test('unreadable saved modules never offer a purchase during loading or on failure', async () => {
  await using p = await simulation()
  const { page } = p
  const { url } = await comparison(p)
  const barrier = Promise.withResolvers<void>()
  await page.route('**/domain-profile/modules', async (route) => {
    await barrier.promise
    await route.abort()
  })
  const reading = page.waitForRequest('**/domain-profile/modules')
  await page.goto(url)
  await reading
  await page.waitForLoadState('domcontentloaded')
  const offer = page.getByRole('button', { name: /^Marktdaten abrufen/ })
  assert.equal(await offer.count(), 0)
  assert.equal(await page.getByText('Noch ohne Daten:').count(), 0)
  barrier.resolve()
  const retry = page.getByRole('button', { name: 'Erneut versuchen' }).first()
  await retry.waitFor()
  assert.equal(await offer.count(), 0)
  await page.unroute('**/domain-profile/modules')
  await retry.click()
})

await test('a failed delivery ends the wait with its reason', async () => {
  await using p = await simulation()
  const { page } = p
  const { url, rate } = await comparison(p)
  rate.maximumCents = 3
  const account = page.waitForResponse('**/api/v1/account')
  await page.route('**/domain-profile/modules', async (route) => {
    const { watch } = ModulesQuery.parse(route.request().postDataJSON())
    const response = await route.fetch()
    const data = DomainModules.parse(await response.json())
    data.failures = watch?.map((id) => ({ id, reason: 'unreadable' as const })) ?? []
    await route.fulfill({ response, json: data })
  })
  await page.goto(url)
  await (await account).finished()
  await page
    .getByRole('button', { name: /^Marktdaten abrufen · 0,09/ })
    .first()
    .click()
  await page.getByText(/Die Antwort des Datenanbieters konnte nicht ausgewertet werden/).waitFor()
  assert.equal(await page.getByText(/Abruf läuft seit/).count(), 0)
})
