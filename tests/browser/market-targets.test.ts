import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { featureClient, ok } from '../features.ts'
import { verifyLayout } from './checks.ts'
import { product } from './product.ts'
import { periodPicker } from './period.ts'

await test('keep link evidence independent of the domain date and scope comparison purchases to the chosen domain and market', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: { manual: true } })
  const { site, page, visible, click, accept, dialog } = p
  const owner = await featureClient(site, 'owner')
  const market = { engine: 'google', market: 'AT', language: 'de', device: 'mobile', location: 'Wien' }
  async function save(domain: string, days: number, links = false) {
    const id = randomUUID()
    const date = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10)
    const url = 'https://' + domain + '/garten'
    const data = links
      ? {
          kind: 'marketLinks',
          links: [
            {
              from: 'https://journal.example/seite',
              to: url,
              anchor: 'Rosen',
              follow: true,
              first: null,
              lost: null,
            },
          ],
        }
      : {
          kind: 'domainSnapshot',
          depth: 10,
          rows: [{ phrase: 'Rosen', organic: [{ position: 1, url }] }],
        }
    await ok(
      await owner.call('documents/save', {
        id,
        title: domain + ' ' + date,
        version: null,
        maximumCents: 0,
        body: { ...data, domain, market, date, source: 'Archiv', origin: 'snapshot', partial: false },
      }),
    )
    return id
  }
  const first = await save('shop.example', 20)
  const link = await save('shop.example', 1, true)
  const second = await save('markt.example', 3)
  const writes: string[] = []
  page.on('request', (req) => {
    if (/\/documents\/(?:buy-market|quote-market|take-market|fetch-market|save)$/.test(req.url()))
      writes.push(req.url())
  })
  // Readable addresses name a document by its number in the workspace, in saving order.
  const numbers = new Map([
    [first, '1'],
    [link, '2'],
    [second, '3'],
  ])
  const query = () => new URL(page.url()).searchParams
  await page.goto(
    site.origin +
      '/#/domain?site=' +
      site.fixture.a +
      '&term=shop.example&ansicht=links&kwMarket=AT&kwLanguage=de&kwDevice=mobile&kwLocation=Wien&zeit=60&marketDoc=' +
      first +
      '&linkDoc=' +
      link,
  )
  const range = periodPicker(page)
  const tabs = page.getByRole('navigation', { name: 'Domain-Übersicht' })
  await visible('Backlinks öffnen')
  await range.choose(7)
  await page.waitForURL(/(?:zeit|period)=7/)
  await visible('Backlinks öffnen')
  assert.equal(await page.getByRole('combobox', { name: 'Link-Messstand' }).inputValue(), link)
  await tabs.getByRole('button', { name: 'Überblick' }).click()
  await page
    .getByRole('status')
    .getByText(/Der Messstand ist für diese Domain/)
    .waitFor()
  await tabs.getByRole('button', { name: 'Backlinks' }).click()
  await visible('Backlinks öffnen')
  await range.choose(90)
  const main = page.getByRole('main')
  await main.getByRole('button', { name: 'Wettbewerbsanalyse', exact: true }).click()
  await visible('Marktdaten für shop.example')
  assert.equal(query().get('linkDoc'), numbers.get(link))
  await main.getByRole('searchbox', { name: 'Weitere Domain vergleichen' }).fill('markt.example')
  await click('Domain hinzufügen')
  const source = main.getByRole('combobox', { name: 'Domain für Messstand und Abruf' })
  await source.selectOption('markt.example')
  await page.waitForURL(/term=markt\.example/)
  assert.equal(query().get('marketDoc'), null)
  assert.equal(query().get('linkDoc'), null)
  await click('Domain-Daten abrufen')
  await dialog.getByText('markt.example', { exact: true }).waitFor()
  await dialog.getByText(/AT · de · .*Wien/).waitFor()
  await page.keyboard.press('Escape')
  await main.getByRole('combobox', { name: 'Domain-Messstand', exact: true }).selectOption(second)
  await visible('Marktdaten für markt.example')
  await page.setViewportSize({ width: 375, height: 900 })
  await verifyLayout(page, 'comparison snapshot target')
  await page.setViewportSize({ width: 1440, height: 940 })
  await source.selectOption('shop.example')
  await visible('Marktdaten für shop.example')
  assert.equal(query().get('marketDoc'), numbers.get(first))
  assert.equal(query().get('linkDoc'), numbers.get(link))
  await source.selectOption('markt.example')
  await visible('Marktdaten für markt.example')
  assert.equal(query().get('marketDoc'), numbers.get(second))
  assert.equal(query().get('linkDoc'), null)
  await source.selectOption('shop.example')
  await visible('Marktdaten für shop.example')
  await main.getByRole('button', { name: /Markt und Gerät/ }).click()
  await dialog.getByRole('combobox', { name: 'Gerät' }).selectOption('desktop')
  await accept('Übernehmen')
  await page.waitForURL(/kwDevice=desktop/)
  assert.equal(query().get('marketDoc'), null)
  assert.equal(query().get('linkDoc'), null)
  assert.equal(query().get('kwLocation'), 'Wien')
  await page.reload()
  assert.equal(await source.inputValue(), 'shop.example')
  await main.getByRole('button', { name: 'Mit markt.example vergleichen' }).waitFor()
  assert.deepEqual(writes, [])
  p.clean()
})
