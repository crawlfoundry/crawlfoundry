import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { KeywordOrder, KeywordOrders, KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import { MutationResult } from '@crawlfoundry/contracts/keywords'
import { featureClient, ok } from '../features.ts'
import { confirmation, exampleRates } from '../keyword-orders.ts'
import { product } from './product.ts'
import { windowEverywhere } from './checks.ts'
import { switchLanguage } from './language.ts'

await test('the quote excludes running lookups, confirms only the remainder and rejects charges for pending rows', async () => {
  await using p = await product({ keywordRates: exampleRates({ channel: 'selfhost' }) })
  const { site, page, click, accept, dialog, screens } = p
  const workspace = site.fixture.a
  const owner = await featureClient(site, 'owner')
  const base = site.origin + '/api/v1/workspaces/' + workspace + '/keywords/'
  const {
    ids: [roses, tulips],
  } = MutationResult.parse(
    await ok(
      await owner.call('keywords/import', {
        market: 'DE',
        language: 'de',
        device: 'desktop',
        engine: 'google',
        location: null,
        source: 'manual',
        list: null,
        tracked: true,
        maximumCents: 0,
        entries: ['Rosen', 'Tulpen'].map((phrase) => ({ phrase, topic: null })),
      }),
    ),
  )
  assert.ok(roses && tulips)
  const first = KeywordQuote.parse(
    await ok(
      await owner.call('keywords/quotes', {
        kind: 'metrics',
        depth: null,
        fresh: false,
        targets: [{ id: roses, version: 0 }],
      }),
    ),
  )
  assert.equal(first.simulated, true)
  const response = await owner.call('keywords/orders', confirmation(first), workspace, {
    'Idempotency-Key': randomUUID(),
  })
  assert.equal(response.status, 202)
  const queued = KeywordOrder.parse(await response.json())
  assert.equal(queued.state, 'queued')
  const posts: unknown[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url() === base + 'orders')
      posts.push(request.postDataJSON())
  })
  await page.goto(site.origin + '/#/datenbank?site=' + workspace)
  // The page and the selection preview the same rows on the dialog's endpoint.
  await page.locator('.kl-enrich .kl-price').filter({ visible: true }).first().waitFor()
  await page.getByRole('checkbox', { name: 'Seite auswählen' }).check()
  await page
    .getByRole('region', { name: 'Auswahl' })
    .locator('.kl-price')
    .filter({ visible: true })
    .first()
    .waitFor()
  await click('Daten abrufen')
  const price = async () => {
    const preview = page.waitForResponse(base + 'quotes')
    await accept('Preis prüfen')
    return KeywordQuote.parse(await (await preview).json())
  }
  const checked = await price()
  assert.equal(checked.items.find((item) => item.id === roses)?.pending, true)
  assert.equal(checked.items.find((item) => item.id === tulips)?.unit, tulips)
  assert.equal(checked.externalUsd, first.externalUsd)
  assert.equal(checked.simulated, true)
  // Only the new lookup has a price. What runs already is named and costs nothing.
  const fact = (text: string | RegExp) => dialog.locator('.rk-add-facts > div', { hasText: text })
  // One lookup and its price right behind it. A simulated own account knows no rate, so dollars stay.
  await fact(/^Neue Abfragen · 1unter 0,01 USD$/).waitFor()
  await fact(/^1 in Bearbeitung oder Klärungkostenlos$/).waitFor()
  await dialog.locator('[aria-description*="USD"]').first().waitFor()
  assert.doesNotMatch(await dialog.innerText(), /Bereits vorhanden|Gleichwertig/)
  assert.deepEqual(posts, [])
  // Back in the choice each keyword says what the price covers.
  const status = (phrase: string) => dialog.getByRole('listitem').filter({ hasText: phrase })
  await accept('Zurück')
  await status('Rosen').getByText('In Bearbeitung oder Klärung', { exact: true }).waitFor()
  await status('Tulpen').getByText('Neu abrufen', { exact: true }).waitFor()
  await windowEverywhere(page, 'abruf-zustaende')
  const quote = await price()
  await fact(/^Neue Abfragen · 1unter 0,01 USD$/).waitFor()
  await screens('kw-orders-pending')
  const receipt = page.waitForResponse(
    (r) => r.url() === base + 'orders' && r.request().method() === 'POST',
  )
  await accept('Testabruf bestätigen')
  const order = KeywordOrder.parse(await (await receipt).json())
  assert.equal(order.id, quote.id)
  assert.equal(order.requested, 1)
  assert.equal(order.cached, 0)
  assert.deepEqual(posts, [confirmation(quote)])

  await page.goto(site.origin + '/#/keyword?site=' + workspace + '&term=' + roses)
  await page.locator('.kl-price').filter({ visible: true }).first().waitFor()
  await switchLanguage(page, 'EN')
  await click('Get data')
  await dialog.getByRole('checkbox', { name: /Refresh all/ }).check()
  await accept('Check price')
  await dialog.getByText(/No new request needed/).waitFor()
  await status('Rosen').getByText('In progress or under review', { exact: true }).waitFor()
  assert.doesNotMatch(
    await dialog.innerText(),
    /All selected data is current|Maximum charge|USD|Valid until/,
  )
  assert.equal(await dialog.getByRole('button', { name: /Confirm/ }).count(), 0)
  await accept('Back')
  await page.route(
    base + 'quotes',
    async (route) => {
      const response = await route.fetch({ maxRedirects: 0 })
      const pending = KeywordQuote.parse(await response.json())
      assert.ok(pending.items.every((item) => item.pending))
      await route.fulfill({ response, json: { ...pending, externalUsd: '0.01' } })
    },
    { times: 1 },
  )
  await accept('Check price')
  await dialog.getByText(/This quote is no longer valid/).waitFor()
  assert.equal(await dialog.getByRole('button', { name: /Confirm/ }).count(), 0)
  assert.deepEqual(posts, [confirmation(quote)])
  const history = KeywordOrders.parse(await ok(await owner.call('keywords/orders')))
  assert.deepEqual(history.orders.map((o) => o.id).sort(), [first.id, quote.id].sort())
  p.clean()
})
