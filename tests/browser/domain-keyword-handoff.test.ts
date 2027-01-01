import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DomainSnapshot } from '@crawlfoundry/contracts/documents'
import { Library } from '@crawlfoundry/contracts/keywords'
import { featureClient, ok } from '../features.ts'
import { exampleRates } from '../keyword-orders.ts'
import { product } from './product.ts'

await test('choosing terms from a foreign snapshot never copies its positions or starts a purchase', async () => {
  await using p = await product({ keywordRates: exampleRates() })
  const { site, page, click, accept, dialog, screens, visible } = p
  const owner = await featureClient(site, 'owner')
  const id = crypto.randomUUID()
  const snapshot = DomainSnapshot.parse({
    kind: 'domainSnapshot',
    domain: 'shop.example',
    market: { engine: 'google', market: 'AT', language: 'de', device: 'mobile', location: 'Wien' },
    source: 'Testindex',
    sourceVersion: '1',
    depth: 20,
    date: new Date().toISOString().slice(0, 10),
    origin: 'snapshot',
    partial: false,
    rows: [
      { phrase: 'Rosen', organic: [{ position: 4, url: 'https://shop.example/rosen' }], traffic: 67 },
      { phrase: 'Tulpen', organic: [{ position: 7, url: 'https://shop.example/tulpen' }] },
      { phrase: 'Dahlien', organic: [{ position: 1, url: 'https://andere.example/' }] },
      { phrase: 'Nelken', organic: [] },
    ],
  })
  await ok(
    await owner.call('documents/save', {
      id,
      version: null,
      title: 'Testindex',
      body: snapshot,
      maximumCents: 0,
    }),
  )
  const existing = { phrase: 'Rosen', topic: null }
  await ok(
    await owner.call('keywords/import', {
      ...snapshot.market,
      entries: [existing],
      list: null,
      maximumCents: 0,
      tracked: true,
      source: 'manual',
    }),
  )
  const library = async () =>
    Library.parse(
      await ok(await owner.call('keywords/search', { order: 'changed', desc: true, page: 1 })),
    )
  const previous = (await library()).items[0]
  const writes: string[] = []
  page.on('request', (req) => {
    if (
      req.method() === 'POST' &&
      /\/(?:keywords\/(?:import|modify|readings|quotes|orders|campaigns)|documents\/(?:quote-market|buy-market)|rankings\/measure\/quotes)\b/.test(
        req.url(),
      )
    )
      writes.push(new URL(req.url()).pathname.split('/').at(-1) ?? '')
  })
  const start =
    site.origin +
    '/#/domain?site=' +
    site.fixture.a +
    '&term=shop.example&kwMarket=AT&kwLanguage=de&kwDevice=mobile&kwLocation=Wien&zeit=180&ansicht=daten&marketDoc=' +
    id
  const table = page.getByRole('table', { name: 'Rankings', exact: true })
  // A pinned document outside the selected market must not leak its rows.
  await page.goto(start.replace('kwLocation=Wien', 'kwLocation=Graz'))
  await page
    .getByText(
      'Der Messstand ist für diese Domain, den gewählten Markt oder den Zeitraum nicht verfügbar.',
      { exact: true },
    )
    .filter({ visible: true })
    .waitFor()
  assert.equal(await table.count(), 0)
  assert.equal(await page.getByText('Tulpen', { exact: true }).count(), 0)
  await page.goto(start)
  const choose = (phrase: string) => table.getByRole('checkbox', { name: phrase + ' auswählen' })
  await table
    .getByRole('row', { name: /Dahlien/ })
    .getByText('Ergebnis offen')
    .waitFor()
  await table
    .getByRole('row', { name: /Nelken/ })
    .getByText('Kein Treffer')
    .waitFor()
  const group = page.getByRole('combobox', { name: 'Ranking-Gruppe' })
  await group.selectOption('missing')
  await table.getByText('Nelken', { exact: true }).waitFor()
  assert.equal(await choose('Dahlien').count(), 0)
  await group.selectOption('unknown')
  await table.getByText('Dahlien', { exact: true }).waitFor()
  assert.equal(await choose('Nelken').count(), 0)
  await choose('Dahlien').check()
  await group.selectOption('all')
  // The choice survives another group and a search. Clearing also removes hidden terms.
  assert.equal(await choose('Dahlien').isChecked(), true)
  const find = page.getByRole('searchbox', { name: 'Keyword oder URL suchen' })
  await find.fill('rosen')
  await choose('Rosen').check()
  await visible('2 von 200 Keywords ausgewählt · 1 davon ist gerade ausgeblendet')
  await click('Auswahl aufheben')
  await find.clear()
  assert.equal(await choose('Dahlien').isChecked(), false)
  assert.equal(await choose('Rosen').isChecked(), false)
  await choose('Rosen').check()
  await choose('Tulpen').check()
  await screens('domain-keyword-handoff')
  await click('2 Keywords übernehmen')
  const track = dialog.getByRole('switch', { name: 'Positionen beobachten' })
  assert.equal(await track.isChecked(), false)
  assert.equal(await dialog.getByLabel('Keywords, eins je Zeile').inputValue(), 'Rosen\nTulpen')
  assert.equal(await dialog.getByRole('textbox', { name: 'Ort', exact: true }).inputValue(), 'Wien')
  // Rosen is in the database already, so only Tulpen is left to save.
  await dialog.getByRole('button', { name: '1 schon da' }).waitFor()
  assert.deepEqual(writes, [])
  await accept('1 Keyword speichern')
  await page.waitForURL((url) => url.pathname.endsWith('/keywords/library'))
  await page.getByRole('button', { name: 'Tulpen', exact: true }).waitFor()
  const saved = await library()
  assert.equal(saved.total, 2)
  assert.deepEqual(
    saved.items.find((row) => row.phrase === 'Rosen'),
    previous,
  )
  const added = saved.items.find((row) => row.phrase === 'Tulpen')
  assert.ok(added && !added.tracked && added.location === 'Wien' && added.device === 'mobile')
  assert.equal(added.position, null)
  assert.equal(added.metrics, null)
  await page.goto(start)
  await choose('Tulpen').check()
  await click('Ein Keyword übernehmen')
  await track.click()
  assert.equal(await track.isChecked(), true)
  await accept('1 Keyword speichern')
  await page.waitForURL((url) => url.pathname.endsWith('/rankings'))
  await page.getByRole('button', { name: 'Tulpen', exact: true }).first().waitFor()
  const params = new URL(page.url()).searchParams
  assert.equal(params.get('kwLocation'), 'Wien')
  assert.equal(params.get('device'), 'mobile')
  assert.equal(params.get('view'), 'keywords')
  assert.equal(params.get('period'), '180')
  assert.equal(params.get('range'), '6m')
  assert.equal(params.get('marketDoc'), null)
  assert.equal(page.url().includes('Tulpen'), false)
  const tracked = await library()
  assert.equal(tracked.tracked, 2)
  assert.equal(tracked.withSerp, 0)
  assert.equal(tracked.withMetrics, 0)
  assert.deepEqual(writes, ['import', 'import'])
  p.clean()
})
