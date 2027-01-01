import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { WorkspaceNumbers } from '@crawlfoundry/contracts/addresses'
import { Browse, Index, Stored } from '@crawlfoundry/contracts/documents'
import { MarketQuote } from '@crawlfoundry/contracts/market-orders'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'
import { switchLanguage } from './language.ts'

await test('only proven global links travel with the selected market, including detail, reuse and export', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: { manual: true } })
  const { site, page, click, accept, visible, dialog } = p
  const owner = await featureClient(site, 'owner')
  const domain = 'shop.example'
  const from = 'https://magazin.example/rosen'
  const date = new Date(Date.now() - 86400000).toISOString().slice(0, 10)
  const market = { market: 'DE', language: 'de', engine: 'google', device: 'mobile', location: 'Berlin' }
  const original = randomUUID()
  await ok(
    await owner.call('documents/save', {
      id: original,
      title: 'Linkindex',
      version: null,
      maximumCents: 0,
      body: {
        kind: 'marketLinks',
        domain,
        market,
        source: 'Backlinks · global',
        date,
        partial: true,
        total: 10,
        origin: 'snapshot',
        links: [
          {
            from,
            to: 'https://shop.example/beet',
            anchor: 'Rosen',
            first: null,
            lost: null,
            follow: true,
          },
        ],
      },
    }),
  )

  // Simulate the server projection of a verified native purchase alongside a real
  // local import with the same source label. Neither requires a supplier call.
  const { body, ...item } = Stored.parse(await ok(await owner.call('documents/marketLinks/' + original)))
  assert.ok(item.snapshot && body.kind === 'marketLinks')
  const coverage = { delivery: 'purchase', globalLinks: true } as const
  const saved = { ...item, id: randomUUID(), snapshot: { ...item.snapshot, ...coverage } }
  const api = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/documents/'
  const base =
    site.origin +
    '/#/backlinks?site=' +
    site.fixture.a +
    '&term=' +
    domain +
    '&kwMarket=DE&kwLanguage=de&kwDevice=mobile&kwLocation=Berlin&zeit=60'
  const commands: string[] = []
  page.on('request', (req) => {
    if (/\/documents\/(?:buy-market|take-market|fetch-market|quote-market|save)$/.test(req.url()))
      commands.push(req.url())
  })
  await page.route(api + 'browse', async (route) => {
    const request = Browse.parse(route.request().postDataJSON())
    if (request.kind !== 'marketLinks' || request.domain !== domain) return route.fallback()
    const response = await route.fetch({ maxRedirects: 0 })
    const index = Index.parse(await response.json())
    const items = [saved, ...index.items.filter((row) => row.id !== saved.id)]
    await route.fulfill({ response, json: { ...index, items, total: items.length } })
  })
  await page.route(api + 'marketLinks/' + saved.id, async (route) => {
    const response = await route.fetch({ url: api + 'marketLinks/' + original, maxRedirects: 0 })
    await route.fulfill({ response, json: Stored.parse({ ...saved, body: { ...body, ...coverage } }) })
  })
  await page.route(api + 'quote-market', async (route) => {
    const response = await route.fetch({ maxRedirects: 0 })
    const quote = MarketQuote.parse(await response.json())
    await route.fulfill({
      response,
      json: { ...quote, maximumCents: 0, documentId: saved.id, globalLinks: true },
    })
  })
  const picker = page.getByRole('combobox', { name: 'Link-Messstand' })
  // Real paths carry the view state in the query (ADR 0010).
  const query = () => new URL(page.url()).searchParams
  async function austria() {
    await page.getByRole('button', { name: /^Markt auswählen/ }).click()
    await dialog.getByRole('combobox', { name: 'Suchmarkt' }).selectOption('AT')
    await accept('Markt übernehmen')
    await page.waitForURL(/kwMarket=AT/)
    assert.equal(query().get('kwLocation'), null)
  }
  await page.goto(base + '&linkDoc=' + original)
  await visible('1 von 1 Links')
  await austria()
  assert.ok(new URL(page.url()).pathname.endsWith('/backlinks'))
  assert.equal(query().get('linkDoc'), null)
  await picker.locator('option[value="' + saved.id + '"]').waitFor({ state: 'attached' })
  assert.equal(await picker.locator('option[value="' + original + '"]').count(), 0)
  await picker.selectOption(saved.id)
  await visible('1 von 1 Links')
  assert.match(await picker.locator('option:checked').innerText(), /Weltweit/)
  await click(from)
  await dialog.getByText('Weltweit', { exact: true }).waitFor()
  assert.doesNotMatch(await dialog.innerText(), /Berlin/)
  await page.keyboard.press('Escape')
  const files: string[] = []
  page.on('download', (file) => files.push(file.suggestedFilename()))
  async function exportLinks(allowed: boolean) {
    const decision = page.waitForResponse(new URL('../domain-profile/export', api).href)
    await click('CSV exportieren')
    const response = await decision
    assert.deepEqual(response.request().postDataJSON(), {
      kind: 'links',
      id: saved.id,
      revision: saved.version,
    })
    assert.deepEqual(await response.json(), { allowed })
  }
  // The projection alone cannot authorize an export. Give the same document a
  // real local backing record before retrying the unchanged permission check.
  await exportLinks(false)
  await visible('Dafür fehlt dir die Berechtigung.')
  assert.deepEqual(files, [])
  const refreshed = page.waitForResponse(site.origin + '/api/v1/dashboard')
  await ok(
    await owner.call('documents/save', {
      id: saved.id,
      title: saved.title,
      version: null,
      maximumCents: 0,
      body,
    }),
  )
  await (await refreshed).finished()
  const download = page.waitForEvent('download')
  await exportLinks(true)
  const csv = await readFile(await (await download).path(), 'utf8')
  assert.equal(files.length, 1)
  assert.match(csv, /Weltweit/)
  assert.doesNotMatch(csv, /Berlin|mobile/)

  // The domain overview opens for the linked domain in the chosen market and keeps the
  // global list for the way back. Its own views are covered by the domain overview tests.
  const { documents } = WorkspaceNumbers.parse(await ok(await owner.call('numbers')))
  const number = documents.find(([id]) => id === saved.id)?.[1]
  assert.ok(number)
  const analysis = '/backlinks/analyses/' + number
  await click('Domain-Übersicht · shop.example')
  await page.waitForURL(
    (url) => url.pathname.endsWith('/domain') && url.searchParams.get('linkDoc') === String(number),
  )
  await visible('shop.example')
  assert.equal(query().get('term'), 'shop.example')
  assert.equal(query().get('kwMarket'), 'AT')
  await page.goBack()
  await visible('1 von 1 Links')
  await click('Linktexte')
  await page.waitForURL(/report=anchor/)
  assert.equal(query().get('kwMarket'), 'AT')
  assert.ok(new URL(page.url()).pathname.endsWith(analysis))
  assert.equal(await picker.inputValue(), saved.id)
  await page.goto(base + '&linkDoc=' + saved.id)
  await visible('1 von 1 Links')
  await austria()
  assert.ok(new URL(page.url()).pathname.endsWith(analysis))
  assert.equal(await picker.inputValue(), saved.id)
  await page.reload()
  await visible('1 von 1 Links')
  assert.deepEqual(commands, [])
  await click('Linkdaten abrufen')
  await accept('Preis prüfen')
  await dialog.getByText(/weltweiten Index/).waitFor()
  await accept('Gespeicherten Stand öffnen')
  await visible('1 von 1 Links')
  await switchLanguage(page, 'EN')
  await page.getByText(/links come from a worldwide index/).waitFor()
  assert.deepEqual(commands, [api + 'quote-market'])
  p.clean()
})
