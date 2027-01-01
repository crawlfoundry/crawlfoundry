import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DomainSnapshot } from '@crawlfoundry/contracts/documents'
import { rivalLimit } from '@crawlfoundry/contracts/keywords'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'
import { switchLanguage } from './language.ts'

await test('a domain import keeps comparable dates, ad coverage, traffic, brand gaps and ranking links across views', async () => {
  await using p = await product()
  const { site, page, dialog, click, accept, visible, screens } = p
  const owner = await featureClient(site, 'owner')
  const day = (days: number) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10)
  const scale = { name: 'Seitenwert', value: 64, max: 100 }
  const shop = { url: 'https://blog.shop.example/rosen', position: 2, absolute: 4, authority: scale }
  const own = { url: 'https://garten.example/pflege', position: 12, authority: { ...scale, value: 33 } }
  const snapshot = DomainSnapshot.parse({
    kind: 'domainSnapshot',
    domain: 'shop.example',
    market: { engine: 'google', market: 'AT', language: 'de', device: 'mobile', location: 'Wien' },
    source: 'Testindex',
    sourceVersion: '1',
    depth: 20,
    date: day(1),
    origin: 'snapshot',
    partial: false,
    traffic: 94,
    total: 4,
    rows: [
      {
        phrase: 'Rosen schneiden',
        branded: false,
        organic: [shop, own],
        traffic: 7,
        stats: {
          intent: 'informational',
          volume: 50,
          cpc: null,
          competition: null,
          difficulty: null,
          trend: [],
        },
      },
      {
        phrase: 'Markenrosen',
        branded: true,
        organic: [{ ...shop, url: 'https://shop.example/marke' }],
        paid: [],
      },
      {
        phrase: 'Rosen bestellen',
        branded: false,
        paid: [{ position: 1, url: 'https://shop.example/anzeige' }],
      },
      { phrase: 'Pflanzplan', organic: [{ position: 1, url: 'https://ratgeber.example/plan' }] },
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
    date: day(5),
    rows: [{ phrase: 'ROSEN schneiden', organic: [{ ...shop, position: 5, absolute: 8 }, own] }],
    total: 1,
  })
  const partial = await save({ ...snapshot, date: day(2), partial: true, total: 81 })
  const start =
    site.origin +
    '/#/domains?site=' +
    site.fixture.a +
    '&term=shop.example&kwMarket=AT&kwLanguage=de&kwDevice=mobile&kwLocation=Wien&zeit=7'
  // Readable addresses carry the query in the URL, hash routes after the hash (ADR 0010).
  const context = () => {
    const url = new URL(page.url())
    return url.hash ? new URLSearchParams(url.hash.split('?')[1]) : url.searchParams
  }
  const main = page.getByRole('main')
  await page.goto(start)
  await click('Domain-Daten importieren')
  await dialog.getByLabel('Daten einfügen oder Datei auswählen').fill(JSON.stringify(snapshot))
  await accept('Import prüfen')
  await dialog.getByText('4 Keywords · Vollständiger Bestand').waitFor()
  await accept('Messstand speichern')
  await visible('Marktdaten für shop.example')
  const id = context().get('marketDoc')
  assert.ok(id)
  const extra: string[] = []
  page.on('request', (req) => {
    if (/\/(?:keywords|documents\/save)\b/.test(req.url())) extra.push(req.url())
  })
  await page.reload()
  await visible('Organisch · 3 von 4 Keywords geprüft')
  await visible('Organischer Traffic · shop.example · 94')
  const terms = main.getByRole('table', { name: 'Trefferseiten' })
  const cut = terms.getByRole('row', { name: /Rosen schneiden/ })
  await cut.getByText('Vorher · 5').waitFor()
  await cut.getByText('Organischer Traffic · shop.example · 7').waitFor()
  assert.equal(await terms.getByText('Rosen bestellen').count(), 0)
  await screens('domains-import')
  const filter = main.getByRole('combobox', { name: 'Filter', exact: true })
  await filter.selectOption('dmWeakPage')
  await cut.getByText('Seitenwert · 33 / 100').waitFor()
  assert.equal(await terms.getByRole('row').count(), 2)
  await filter.selectOption('dmOnlyRival')
  assert.equal(await terms.getByRole('link').count(), 0)
  await filter.selectOption('dmUncertain')
  await terms.getByText('garten.example · Ergebnis offen').first().waitFor()
  assert.equal(await terms.getByText('Rosen schneiden').count(), 0)
  const gap = terms.getByRole('link', { name: 'https://shop.example/marke' })
  assert.equal(await gap.getAttribute('href'), 'https://shop.example/marke')
  assert.equal(await gap.getAttribute('rel'), 'noopener noreferrer')
  const brand = main.getByRole('combobox', { name: 'Markenbezug' })
  await brand.selectOption('brand')
  await visible('Organisch · 1 von 1 Keywords geprüft')
  await click('Bezahlte Treffer')
  await visible('Bezahlte Treffer · 1 von 1 Keywords geprüft')
  await terms.getByText('Markenrosen').waitFor()
  assert.equal(await terms.getByRole('link').count(), 0)
  await brand.selectOption('all')
  await visible('Bezahlte Treffer · 2 von 4 Keywords geprüft')
  await terms.getByRole('link', { name: 'https://shop.example/anzeige' }).waitFor()
  // Only the independent history control mentions organic traffic on the paid tab.
  assert.deepEqual(await main.getByText(/Organischer Traffic/).allTextContents(), [
    'Organischer Traffic (gesch.)',
  ])
  await click('Datenqualität')
  await main
    .getByRole('table', { name: 'Datenqualität' })
    .getByRole('row', { name: /shop\.example/ })
    .getByText('1 von 2', { exact: true })
    .waitFor()
  await main
    .getByRole('table', { name: 'Datenqualität' })
    .getByRole('row', { name: /garten\.example/ })
    .getByText('0 von 1', { exact: true })
    .waitFor()
  await screens('domains-import-paid')
  await click('Organisch')
  await main.getByRole('combobox', { name: 'Suchabsicht', exact: true }).selectOption('informational')
  await visible('Organisch · 1 von 1 Keywords geprüft')
  await main.getByRole('button', { name: 'Domain-Übersicht', exact: true }).click()
  await page.getByRole('heading', { name: 'Domain-Übersicht', exact: true }).waitFor()
  assert.equal(context().get('marketDoc'), id)
  // The overview reads the domain profile. Back leads to the pinned snapshot.
  await page.goBack()
  await visible('Marktdaten für shop.example')
  for (const [key, value] of Object.entries({
    term: 'shop.example',
    kwMarket: 'AT',
    kwLanguage: 'de',
    kwDevice: 'mobile',
    kwLocation: 'Wien',
    period: '7',
    marketDoc: id,
  }))
    assert.equal(context().get(key), value)
  await main.getByRole('combobox', { name: 'Domain-Messstand', exact: true }).selectOption(partial)
  await visible('Teilstichprobe')
  await visible('Import · 4 von 81 Keywords')
  await visible('Noch keine vergleichbaren Messungen')
  assert.equal(await terms.getByText(/Vorher/).count(), 0)
  await main.getByRole('button', { name: /^ratgeber\.example Bei einem Keyword gefunden/ }).click()
  await visible('garten.example im Vergleich mit ratgeber.example')
  await terms.getByRole('link', { name: 'https://ratgeber.example/plan' }).waitFor()
  const input = main.getByRole('searchbox', { name: 'Weitere Domain vergleichen' })
  // Two competitors are already selected. Fill every remaining slot through the UI.
  const more = Array.from({ length: rivalLimit - 5 }, (_, i) => 'farbe-' + i + '.example')
  for (const name of ['rot.example', 'weiss.example', ...more, 'gelb.example']) {
    await input.fill(name)
    await click('Domain hinzufügen')
    await visible('garten.example im Vergleich mit ' + name)
  }
  assert.equal(await input.count(), 0)
  assert.equal(
    await main.getByRole('table', { name: 'Domains im Direktvergleich' }).getByRole('row').count(),
    rivalLimit + 2,
  )
  await switchLanguage(page, 'EN')
  await visible('Market data for shop.example')
  await click('Paid results')
  await visible('Paid results · 2 of 4 keywords checked')
  await screens('domains-import-five')
  assert.deepEqual(extra, [])
  await main.getByRole('button', { name: /Market and device/ }).click()
  await dialog.getByRole('combobox', { name: 'Device' }).selectOption('desktop')
  await accept('Apply')
  await visible('No matching search results')
  await visible('garten.example compared with gelb.example')
  assert.equal(context().get('marketDoc'), null)
  assert.equal(context().get('kwDevice'), 'desktop')
  assert.equal(await main.getByText('Market data for shop.example').count(), 0)
  p.clean()
})
