import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MarketQuote } from '@crawlfoundry/contracts/market-orders'
import { ok } from '../features.ts'
import { orderFixture } from '../keyword-orders.ts'
import { product } from './product.ts'
import { switchLanguage } from './language.ts'

await test('all jobs filter real demo purchases and open the matching receipts and saved result', async () => {
  await using p = await product(undefined, undefined, undefined, {
    marketPurchases: true,
    simulateKeywords: true,
  })
  const { site, page, dialog, accept } = p
  await using t = await orderFixture(undefined, site)
  const metrics = await t.offer(await t.add(['gartenmöbel']))
  assert.equal((await t.order(metrics)).status, 202)
  const { id, maximumCents, priceVersion } = MarketQuote.parse(
    await ok(
      await t.user.call('documents/quote-market', {
        refresh: false,
        selection: {
          kind: 'domainSnapshot',
          domain: 'shop.example',
          market: { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null },
          from: '2025-11-01',
          to: '2025-11-30',
          page: 1,
        },
      }),
    ),
  )
  await ok(
    await t.user.call('documents/buy-market', { id, maximumCents, priceVersion, confirmed: true }),
  )

  await page.goto(page.url())
  await page.getByRole('link', { name: 'Alle Aufträge', exact: true }).first().click()
  const main = page.getByRole('main')
  const select = (name: string) => main.getByRole('combobox', { name, exact: true })
  const rows = main.getByRole('table', { name: 'Aufträge' }).locator('tbody tr')
  const keyword = rows.filter({ hasText: 'Keyword-Kenndaten' })
  const domain = rows.filter({ hasText: 'Domain-Daten' })
  await keyword.getByText('Erledigt', { exact: true }).waitFor()
  await domain.getByText('Erledigt', { exact: true }).waitFor()
  assert.match(await keyword.innerText(), /0,03\s*€/)
  assert.match(await domain.innerText(), /0,17\s*€/)
  const duration = await keyword.getByText(/^Dauer /).innerText()
  assert.match(duration, /^Dauer [\d.,]+ (?:ms|s|min \d+ s)$/)
  await p.screens('orders-mixed')
  const source = select('Ausgelöst von')
  await source.selectOption('connection')
  await keyword.waitFor({ state: 'hidden' })
  assert.equal(new URL(page.url()).searchParams.get('orderAgent'), 'connection')
  await page.reload()
  await source.waitFor()
  assert.equal(await source.inputValue(), 'connection')
  await source.selectOption('')
  await keyword.waitFor()

  const search = main.getByRole('searchbox')
  await search.fill('shop.example')
  await keyword.waitFor({ state: 'hidden' })
  await domain.waitFor()
  await search.fill('')
  await keyword.waitFor()
  await select('Status').selectOption('completed')
  await select('Auslöser').selectOption('manual')
  await select('Zuständigkeit').selectOption('mine')
  await select('Dienst').selectOption('metrics')
  await domain.waitFor({ state: 'hidden' })
  await keyword.getByRole('button', { name: /^Keyword-Kenndaten/ }).click()
  await dialog.getByText('Auftragsbeleg · Keyword-Kenndaten').waitFor()
  await dialog.getByText(metrics.id, { exact: true }).waitFor()
  await dialog.getByRole('button', { name: /gartenmöbel/ }).waitFor()
  await dialog.getByText('Neu geliefert', { exact: true }).waitFor()
  await dialog.getByText('Dauer inkl. Wartezeit', { exact: true }).waitFor()
  await dialog.getByText(duration.slice('Dauer '.length), { exact: true }).waitFor()
  assert.match(await dialog.innerText(), /0,03\s*€/)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })

  await select('Dienst').selectOption('domainSnapshot')
  await main.getByRole('button', { name: /^Domain-Daten/ }).waitFor()
  await switchLanguage(page, 'EN')
  await main.getByRole('button', { name: /^Domain data/ }).click()
  await dialog.getByText('Job receipt · Domain data').waitFor()
  await dialog.getByText(id, { exact: true }).waitFor()
  await dialog.getByText('shop.example', { exact: true }).waitFor()
  await dialog.getByText('Duration including wait time', { exact: true }).waitFor()
  assert.match(await dialog.innerText(), /0\.17/)
  await accept('Open result')
  await page.waitForURL(/marketDoc=/)
  assert.match(page.url(), /term=shop\.example/)
  p.clean()
})
