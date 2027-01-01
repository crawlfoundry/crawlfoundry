// The hint above the order list: it names what is missing, orders it again at the
// price shown and disappears as soon as nothing is missing.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { OrderId } from '@crawlfoundry/contracts/keyword-orders'
import { ConfirmMarket, type OrderBundle } from '@crawlfoundry/contracts/market-orders'
import { startSiteCrawl, policy } from '@crawlfoundry/core'
import { simulatedMarket } from '@crawlfoundry/core/market-supplier'
import { openDatabase, work } from '@crawlfoundry/database'
import { order, pass, row, rows, run } from '../db/market-dispatch-fixture.ts'
import { exampleRates, orderFixture } from '../keyword-orders.ts'
import { deliver, refusing } from '../ranking-gap.ts'
import { product } from './product.ts'

async function started() {
  const handles = new AsyncDisposableStack()
  try {
    const p = handles.use(
      await product(undefined, undefined, undefined, { marketPurchases: { manual: true } }),
    )
    const { site, page } = p
    const config = site.marketSupplier
    assert.ok(config)
    const admin = new Client({ connectionString: site.urls.migrate })
    await admin.connect()
    handles.defer(() => admin.end())
    const { urls, epoch } = site
    const worker = await openDatabase({ url: urls.worker, role: 'worker', epoch, policy })
    handles.defer(() => worker.close())
    const main = page.getByRole('main')
    return {
      ...p,
      admin,
      worker,
      config,
      main,
      hint: main.getByRole('region', { name: 'Das fehlt noch' }),
      list: main.locator('.db-registry'),
      dialog: page.getByRole('dialog'),
      buy: (domain: string, bundle?: OrderBundle) =>
        order({ app: site.db, fixture: site.fixture }, config, domain, bundle),
      // The gateway accepts an order first and hands the report over on the next check.
      async deliver(id: string) {
        // Reads the rates at this moment, a test may have changed them.
        const processor = run(worker, config, simulatedMarket(config))
        for (let i = 0; i < 4 && (await row({ admin }, id))?.state !== 'complete'; i++) {
          await admin.query(
            'UPDATE jobs.market_order SET next_check_at=1 WHERE id=$1 AND settled_at IS NULL',
            [id],
          )
          await processor.processOrder(id)
        }
        assert.equal((await row({ admin }, id))?.state, 'complete')
      },
      async expire() {
        await pass({ admin }, 2 * 86400000)
        // An order waits as long as its account is approved. That ended here.
        await admin.query(
          'UPDATE jobs.market_order SET expires_at=accepted_at+1 WHERE settled_at IS NULL AND accepted_at IS NOT NULL',
        )
        await run(worker, config, simulatedMarket(config)).tick()
      },
      async open() {
        await page.goto(site.origin + '/#/dashboard?ansicht=jobs')
        await page.getByRole('heading', { name: 'Alle Aufträge', exact: true }).waitFor()
        await page.waitForLoadState('networkidle')
      },
      [Symbol.asyncDispose]: () => handles.disposeAsync(),
    }
  } catch (error) {
    await handles.disposeAsync()
    throw error
  }
}

await test('missing reports are bought again at the shown price, counted and then gone', async () => {
  await using s = await started()
  const { page, hint, list, dialog, config } = s
  await s.open()
  assert.equal(await hint.count(), 0)

  const domains = ['one.example', 'two.example', 'three.example']
  for (const domain of domains) await s.buy(domain)
  await s.expire()
  assert.ok((await rows(s)).every((row) => row.failure === 'expired'))
  await s.open()
  await hint.getByRole('button', { name: '3 Berichte fehlen' }).waitFor()
  await hint.getByText(/wurden nie an den Anbieter gesendet/).waitFor()
  await hint.getByText('Nichts berechnet', { exact: true }).waitFor()
  // The list below keeps every order.
  await list.getByText('3 Aufträge', { exact: true }).waitFor()
  await list.getByText('one.example').first().waitFor()
  await s.screens('orders-missing')
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
  await page.screenshot({ path: '.agent-work/staging/browser/orders-missing-dark.png' })
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))

  const buys: ConfirmMarket[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/documents/buy-market'))
      buys.push(ConfirmMarket.parse(request.postDataJSON()))
  })
  const fetch = hint.getByRole('button', { name: 'Fehlende abrufen' })
  const confirm = dialog.getByRole('button', { name: /^Für höchstens .* abrufen$/ })
  await fetch.click()
  await dialog.getByText('three.example').waitFor()
  assert.match(await confirm.innerText(), /0,51/)
  await dialog.getByText('0 von 3 Berichten sind da').waitFor()
  await s.screens('orders-missing-dialog')
  // A dialog that is closed again has bought nothing.
  await dialog.getByRole('button', { name: 'Schließen' }).last().click()
  assert.equal(buys.length, 0)

  // A price changed in the meantime is never accepted silently.
  const rate = config.domainSnapshot
  assert.ok(rate)
  await fetch.click()
  await confirm.waitFor()
  rate.maximumCents = 18
  await confirm.click()
  await dialog.getByText(/Der Preis hat sich geändert\. 0 von 3 sind bestellt/).waitFor()
  assert.equal(buys.length, 0)
  await dialog.getByRole('button', { name: /0,54/ }).click()
  // Three orders one after the other, then the fresh list.
  await dialog.waitFor({ state: 'hidden', timeout: 30000 })
  assert.deepEqual(
    buys.map((consent) => consent.maximumCents),
    [18, 18, 18],
  )
  await hint.getByText('3 Berichte werden abgerufen').waitFor()
  await hint.getByText('0 von 3', { exact: true }).waitFor()
  assert.equal(await fetch.count(), 0)

  const [first, ...rest] = buys.map((consent) => consent.id)
  assert.ok(first)
  await s.deliver(first)
  await hint.getByText('1 von 3', { exact: true }).waitFor({ timeout: 30000 })
  await page.screenshot({ path: '.agent-work/staging/browser/orders-missing-running.png' })
  for (const id of rest) await s.deliver(id)
  await hint.waitFor({ state: 'detached', timeout: 30000 })
  // Three failed and three delivered orders, none bought twice.
  assert.equal((await rows(s)).length, 6)
  assert.equal((await rows(s)).filter((row) => row.state === 'complete').length, 3)
  s.clean()
})

await test('one click is one line that names what is missing and fetches only that', async () => {
  await using s = await started()
  const { list, dialog, hint, admin } = s
  const bundle: OrderBundle = { id: randomUUID(), kind: 'competitors' }
  const first = await s.buy('one.example', bundle)
  await s.deliver(first)
  for (const domain of ['two.example', 'three.example']) await s.buy(domain, bundle)
  await s.expire()
  await s.open()
  await list.getByText('1 Auftrag', { exact: true }).waitFor()
  await hint.getByRole('button', { name: '2 Berichte fehlen' }).waitFor()
  await s.screens('orders-bundle')
  await list
    .getByRole('button', { name: /Wettbewerbsanalyse/ })
    .first()
    .click()
  await dialog.getByText('1 von 3 Berichten geliefert').waitFor()
  await dialog.getByText(/nicht rechtzeitig gesendet. Es wurde nichts berechnet/).waitFor()
  for (const domain of ['one.example', 'two.example', 'three.example'])
    await dialog.getByRole('button', { name: new RegExp(domain) }).waitFor()
  await s.screens('orders-bundle-dialog')
  await dialog.getByRole('button', { name: /^Für höchstens .* abrufen$/ }).click()
  await dialog.waitFor({ state: 'hidden', timeout: 30000 })
  const waiting = await admin.query<{ id: string }>(
    'SELECT id FROM jobs.market_order WHERE accepted_at IS NOT NULL AND settled_at IS NULL',
  )
  assert.equal(waiting.rows.length, 2)
  for (const { id } of waiting.rows) await s.deliver(id)
  await s.open()
  await list.getByText('1 Auftrag', { exact: true }).waitFor()
  assert.equal(await hint.count(), 0)
  await list
    .getByRole('button', { name: /Wettbewerbsanalyse/ })
    .first()
    .click()
  await dialog.getByText('3 von 3 Berichten geliefert').waitFor()
  s.clean()
})

await test('an interrupted crawl starts again with one click and no costs', async () => {
  await using s = await started()
  const { site, admin, hint, page } = s
  const { a, owner } = site.fixture
  await admin.query("UPDATE app.workspace SET offline=true,domain='garten.auditfixture' WHERE id=$1", [
    a,
  ])
  await work.markSiteCrawl(s.worker, true)
  const { operationId } = await startSiteCrawl(site.db, owner, a, randomUUID(), {
    pageLimit: 40,
    rendering: 'off',
  })
  await admin.query("UPDATE jobs.operation SET status='failed',reason='interrupted' WHERE id=$1", [
    operationId,
  ])
  await s.open()
  await hint.getByRole('button', { name: 'Crawl nicht abgeschlossen' }).waitFor()
  await hint.getByText('Kostenlos', { exact: true }).waitFor()
  await page.screenshot({ path: '.agent-work/staging/browser/orders-missing-crawl.png' })
  await hint.getByRole('button', { name: 'Neu starten' }).click()
  await hint.getByText('Crawl läuft erneut').waitFor()
  const found = await admin.query<{ status: string; input: { pageLimit?: number } }>(
    'SELECT status,input FROM jobs.operation WHERE workspace_id=$1 AND id<>$2 ORDER BY created_at DESC LIMIT 1',
    [a, operationId],
  )
  assert.equal(found.rows[0]?.status, 'queued')
  s.clean()
})

await test('a keyword without a ranking is measured alone and never the whole order again', async () => {
  const rates = exampleRates()
  await using p = await product({ keywordRates: rates })
  const { site, page, dialog } = p
  await using t = await orderFixture(rates, site)
  const worker = await t.worker()
  const targets = await t.add(['beete pflegen', 'hecke schneiden'])
  const first = await t.offer(targets, { kind: 'tracking', depth: 10, fresh: true })
  assert.equal((await t.order(first)).status, 202)
  await deliver(t, worker, first.id, refusing('hecke'))

  await page.goto(site.origin + '/#/dashboard?ansicht=jobs')
  const hint = page.getByRole('main').getByRole('region', { name: 'Das fehlt noch' })
  await hint.getByRole('button', { name: '1 Keyword ohne Ranking' }).waitFor()
  await hint.getByText(/ berechnet$/).waitFor()
  await hint.getByRole('button', { name: 'Erneut messen' }).click()
  await dialog.getByText('hecke schneiden').waitFor()
  assert.equal(await dialog.getByText('beete pflegen').count(), 0)
  // What is there, what was charged and that a new measurement costs extra stand before the purchase.
  await dialog.getByText('1 von 2 Keywords ist da').waitFor()
  await dialog.getByText('1 fehlt', { exact: true }).waitFor()
  await dialog.getByText('Bisher berechnet', { exact: true }).waitFor()
  await dialog.getByText('Kommt dazu', { exact: true }).waitFor()
  const confirm = dialog.getByRole('button', { name: /^Für höchstens .* messen$/ })
  await confirm.waitFor()
  await p.screens('orders-missing-rankings')
  await confirm.click()
  await dialog.waitFor({ state: 'hidden', timeout: 30000 })
  await hint.getByText('1 Keyword wird gemessen').waitFor()
  const orders = await t.db.query<{ id: string; count: number }>(
    `SELECT id,jsonb_array_length(plan#>'{quote,items}') AS count FROM jobs.keyword_order
     WHERE accepted_at IS NOT NULL ORDER BY accepted_at`,
  )
  assert.deepEqual(
    orders.rows.map((row) => row.count),
    [2, 1],
  )
  await deliver(t, worker, OrderId.parse(orders.rows[1]?.id))
  await hint.waitFor({ state: 'detached', timeout: 30000 })
  p.clean()
})
