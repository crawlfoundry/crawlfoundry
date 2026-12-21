import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AccountState } from '@crawlfoundry/contracts/account'
import { MarketOrder, MarketQuote, ConfirmMarket } from '@crawlfoundry/contracts/market-orders'
import { QuoteMarket } from '@crawlfoundry/contracts/market-library'
import { competitorPoolService } from '@crawlfoundry/core/competitors'
import { account as accounts } from '@crawlfoundry/database'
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
