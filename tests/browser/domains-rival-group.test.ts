import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DomainSnapshot } from '@crawlfoundry/contracts/documents'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'
import { switchLanguage, switchTheme } from './language.ts'

await test('an organic comparison group keeps market, source, coverage and exact changes on both pages', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { page, site, click, visible, screens } = p
  const owner = await featureClient(site, 'owner')
  const day = (days: number) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10)
  const shop = { position: 1, url: 'https://shop.example/neu' }
  const garden = { position: 2, url: 'https://garten.example/' }
  const guide = { position: 3, url: 'https://ratgeber.example/rat' }
  const snapshot = DomainSnapshot.parse({
    kind: 'domainSnapshot',
    domain: 'shop.example',
    market: { engine: 'google', market: 'AT', language: 'de', device: 'mobile', location: 'Wien' },
    date: day(0),
    source: 'Testindex',
    origin: 'snapshot',
    partial: false,
    depth: 4,
    rows: [
      {
        phrase: 'Rosen',
        organic: [shop, garden, guide, { position: 4, url: 'https://pflege.example/' }],
      },
      { phrase: 'Tulpen', organic: [shop] },
      { phrase: 'Ohne Treffer', organic: [] },
      { phrase: 'Anzeige', paid: [{ position: 1, url: 'https://anzeigen.example/' }] },
    ],
  })
  async function save(body: DomainSnapshot) {
    const id = crypto.randomUUID()
    await ok(
      await owner.call('documents/save', {
        id,
        version: null,
        title: 'Testindex ' + body.date,
        body,
        maximumCents: 0,
      }),
    )
    return id
  }
  await save({
    ...snapshot,
    date: day(4),
    rows: [
      { phrase: 'ROSEN', organic: [garden, { position: 4, url: 'https://shop.example/alt' }] },
      { phrase: 'Tulpen', organic: [shop, garden] },
      { phrase: 'Ohne Treffer', organic: [guide] },
    ],
  })
  const id = await save(snapshot)
  const writes: string[] = []
  page.on('request', (req) => {
    if (/\/keywords\/|\/documents\/save/.test(req.url())) writes.push(req.url())
  })
  await page.goto(
    site.origin +
      '/#/domain?site=' +
      site.fixture.a +
      '&term=shop.example&kwMarket=AT&kwLanguage=de&kwDevice=mobile&kwLocation=Wien&zeit=7&marketDoc=' +
      id,
  )
  const chart = page.getByRole('img', { name: /Streudiagramm.*garten\.example/ })
  await chart.waitFor()
  const rivals = page.getByRole('table', { name: 'Weitere Domains in den Suchergebnissen' })
  await rivals
    .getByRole('row', { name: /shop\.example/ })
    .getByText('1 / 1')
    .waitFor()
  assert.equal(await rivals.getByText('anzeigen.example').count(), 0)
  assert.equal(await chart.locator('.dm-point').count(), 2)
  for (const host of ['shop.example', 'ratgeber.example'])
    await rivals.getByRole('checkbox', { name: host + ' in die Gruppe aufnehmen' }).check()
  await screens('domains-rivals')
  await click('Auswahl vergleichen · 2')
  await visible('Marktdaten für shop.example')
  // The address names the saved snapshot by its readable number (ADR 0010).
  const params = new URL(page.url()).searchParams
  for (const [key, value] of Object.entries({
    marketDoc: '2',
    kwMarket: 'AT',
    kwLanguage: 'de',
    kwDevice: 'mobile',
    kwLocation: 'Wien',
    period: '7',
    rivals: 'shop.example,ratgeber.example',
  }))
    assert.equal(params.get(key), value)
  assert.doesNotMatch(page.url(), /Rosen|Tulpen|Testindex/)
  await page.reload()
  await visible('Marktdaten für shop.example')
  const direct = page.getByRole('table', { name: 'Domains im Direktvergleich' })
  await direct.getByText('ratgeber.example', { exact: true }).waitFor()
  assert.equal(await direct.getByRole('row').count(), 4)
  await click('Streudiagramm')
  await chart.waitFor()
  await click('Zeitmatrix')
  const matrix = page.getByRole('table', { name: 'Zeitmatrix' })
  await matrix.getByText('Rosen', { exact: true }).waitFor()
  await matrix.getByText('Testindex · Einzelmessung', { exact: true }).first().waitFor()
  assert.equal(await matrix.getByText('Eigene CSV-Datei').count(), 0)
  const tulip = matrix.getByRole('row', { name: /Tulpen/ })
  await tulip.getByText('Ergebnis offen', { exact: true }).first().waitFor({ state: 'attached' })
  assert.equal(await tulip.getByText('Seitenwechsel').count(), 0)
  await matrix.getByText('Seitenwechsel', { exact: true }).click()
  for (const path of ['alt', 'neu']) {
    const url = 'https://shop.example/' + path
    const link = matrix.getByRole('link', { name: url })
    assert.equal(await link.getAttribute('href'), url)
    assert.equal(await link.getAttribute('rel'), 'noopener noreferrer')
  }
  await click('Nur Seitenwechsel')
  assert.equal(await matrix.getByRole('row').count(), 2)
  await screens('domains-matrix')
  await page.setViewportSize({ width: 375, height: 900 })
  const region = page.getByRole('region', { name: 'Zeitmatrix' })
  assert.equal(await region.evaluate((node) => node.scrollWidth - node.clientWidth), 0)
  const proof = region.locator('td:has(details[open])')
  assert.ok(await proof.evaluate((node) => node.scrollHeight <= node.clientHeight + 1))
  await page.setViewportSize({ width: 1440, height: 940 })
  await click('Bezahlte Treffer')
  assert.equal(await page.getByRole('button', { name: 'Streudiagramm' }).count(), 0)
  await click('Zeitmatrix')
  await visible('Noch keine vergleichbaren Messungen')
  await click('Organisch')
  await switchTheme(page, 'dark')
  await switchLanguage(page, 'EN')
  await click('Scatter plot')
  await page.getByRole('img', { name: /Scatter plot.*garten\.example/ }).waitFor()
  await screens('domains-rivals-dark')
  await click('Remove ratgeber.example from comparison')
  await page.waitForURL((u) => u.searchParams.get('rivals') === 'shop.example')
  await switchLanguage(page, 'DE')
  await page.reload()
  await visible('Marktdaten für shop.example')
  assert.equal(await page.getByRole('button', { name: 'Mit ratgeber.example vergleichen' }).count(), 0)
  await page.getByRole('searchbox', { name: 'Weitere Domain vergleichen' }).fill('pflege.example')
  await click('Domain hinzufügen')
  await page.waitForURL((u) => u.searchParams.get('rivals') === 'shop.example,pflege.example')
  await visible('garten.example im Vergleich mit pflege.example')
  assert.deepEqual(writes, [])
  p.clean()
})
