import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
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
  const again = async () => {
    await page.reload()
    await page
      .getByRole('button', { name: /^Marktdaten abrufen · 0,12/ })
      .first()
      .click()
    assert.match(await confirm.innerText(), /0,12/)
    await confirm.click()
    await dialog.waitFor({ state: 'hidden' })
  }
  limited = 4
  await again()
  await page.getByText(/^Gerade nicht bestellbar/).waitFor()
  assert.deepEqual(
    answers.map((a) => a.status),
    [200, 409, 200, 409],
  )
  const refreshed = page.waitForResponse('**/domain-profile/modules')
  await again()
  await (await refreshed).finished()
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
for (const tool of ['competitors', 'backlinks'] as const)
  await test(
    'a right withdrawn between two parts stops the ' + tool + ' order with a notice',
    async () => {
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
          // Competitors: the server refuses the second part. Backlinks: the page
          // learns of the lost right before the first answer arrives.
          if (tool === 'competitors' && answers.length === 1) await grant('read')
          const response = await route.fetch()
          answers.push(response.status())
          if (tool === 'backlinks' && answers.length === 1) {
            const rebuilt = page.waitForResponse('**/api/v1/dashboard')
            await grant('read')
            await rebuilt
          }
          await route.fulfill({ response })
        })
        const account = page.waitForResponse('**/api/v1/account')
        await page.goto(tool === 'competitors' ? url : site.origin + '/#/backlinks?site=' + a)
        await (await account).finished()
        const buy = page
          .getByRole('button', {
            name: tool === 'competitors' ? /^Marktdaten abrufen · 0,09/ : /^Prüfen · 0,/,
          })
          .first()
        await buy.click()
        const confirm = page.getByRole('dialog').getByRole('button', { name: /^Für .* abrufen$/ })
        const notice = page
          .getByRole('alert')
          .filter({ hasText: 'Die weiteren Bereiche wurden nicht bestellt' })
        if (tool === 'backlinks') await confirm.or(notice).first().waitFor()
        if (await confirm.isVisible()) await confirm.click()
        await notice.waitFor()
        await notice.getByText('Dafür fehlt dir die Berechtigung.').waitFor()
        assert.deepEqual(answers, tool === 'competitors' ? [200, 403] : [200])
        await notice.getByRole('button', { name: 'Schließen' }).click()
        await notice.waitFor({ state: 'detached' })
      } finally {
        await context.close()
      }
      p.clean()
    },
  )
