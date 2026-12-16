import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Capabilities } from '@crawlfoundry/contracts/session'
import { Library, MutationResult } from '@crawlfoundry/contracts/keywords'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'

await test('empty keyword library keeps the labelled reference separate, including details, rankings and CSV', async () => {
  await using p = await product()
  const { page, click, visible, screens } = p
  const actions: string[] = []
  page.on('request', (req) => {
    if (req.url().includes('/keywords/') && !req.url().endsWith('/keywords/search'))
      actions.push(req.url())
  })
  const rows = page.locator('main tbody tr')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await click('Keyword-Datenbank')
  await visible('Beispiel · alpenrad.de')
  await visible('192.390')
  assert.equal(await rows.count(), 20)
  await screens('kw-library-examples')
  await page.setViewportSize({ width: 375, height: 815 })
  await click('Details zu e-bike kaufen')
  await page.locator('.kl-more').getByText('Veröffentlicht', { exact: true }).waitFor()
  await click('Details zu e-bike kaufen')
  await page.setViewportSize({ width: 1440, height: 940 })
  await page.getByRole('combobox', { name: 'Alle Listen' }).selectOption({ label: 'E-Bike Leasing' })
  assert.equal(await rows.count(), 10)
  await page
    .getByRole('combobox', { name: 'Filter', exact: true })
    .selectOption({ label: 'Geplant oder in Arbeit' })
  assert.equal(await rows.count(), 2)
  await click('Sprache wechseln · EN')
  await visible('2 of 2 keywords')
  await click('Change language · DE')
  await visible('2 von 2 Keywords')
  await click('Filter zurücksetzen')
  const search = page.getByRole('searchbox', { name: 'Keywords suchen' })
  await search.fill('Leasing Rechner')
  assert.equal(await rows.count(), 1)
  await click('Potenzial')
  await visible('ca. 726')
  assert.doesNotMatch(page.url(), /leasing/i)
  await page.getByRole('checkbox', { name: 'Seite auswählen' }).check()
  assert.equal(await button('Zur Liste hinzufügen').count(), 0)
  assert.equal(await button('Zum Tracking hinzufügen').count(), 0)
  const pending = page.waitForEvent('download')
  await click('Auswahl exportieren')
  const download = await pending
  assert.match(download.suggestedFilename(), /^example-alpenrad-/)
  const stream = await download.createReadStream()
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(chunk as Buffer)
  const csv = Buffer.concat(chunks).toString('utf8')
  assert.match(csv, /e-bike leasing rechner/)
  assert.match(csv, /Beispiel · alpenrad.de/)
  assert.doesNotMatch(csv, /garten\.example|e-bike kaufen/)
  await click('Auswahl aufheben')
  await click('e-bike leasing rechner')
  await visible('Klickpotenzial nach Position')
  assert.match(page.url(), /term=example-k6/)
  assert.equal(await button('Suchergebnisse eintragen').count(), 0)
  assert.equal(await button('Messwerte eintragen').count(), 0)
  await screens('kw-library-detail')
  await click('Position 1')
  await visible('ca. 1.822')
  await page.reload()
  await visible('ca. 1.822')
  await click('Beispielergebnisse anzeigen')
  await visible('dienstrad-kompass.de')
  assert.match(await rows.nth(4).innerText(), /alpenrad\.de/)
  assert.equal(await rows.count(), 10)
  await screens('kw-library-results')
  await click('Platz 5 in den Rankings')
  await visible('8 von 12 Keywords stehen in den Top 10.')
  await screens('kw-rank-example')
  await click('Gewinner 6')
  await visible('6 von 6 Keywords')
  await page.getByRole('searchbox', { name: 'Keyword oder URL filtern' }).fill('/werkstatt/')
  await visible('e-bike akku reparatur')
  assert.equal(await rows.count(), 1)
  assert.doesNotMatch(page.url(), /werkstatt/i)
  await click('Filter zurücksetzen')
  await click('Neu 1')
  await visible('1 von 1 Keywords')
  await click('Dunkle Darstellung')
  await click('Sprache wechseln · EN')
  await visible('Example · alpenrad.de')
  await click('All 12')
  await visible('12 of 12 keywords')
  await screens('kw-rank-example-en-dark')
  await click('e-bike leasing rechner')
  await visible('Click potential by position')
  await click('Show sample results')
  await screens('kw-library-detail-en-dark')
  await click('Keyword database')
  await visible('192,390')
  await screens('kw-library-examples-en-dark')
  await page.getByRole('button', { name: /Show my keywords/ }).click()
  await visible('No keywords saved yet')
  assert.equal(await rows.count(), 0)
  await click('View example data')
  await visible('e-bike kaufen')
  assert.deepEqual(actions, [])
  p.clean()
})

await test('stored rankings preserve zeroes, compare scoped readings, filter by latest URL and respect reader access', async () => {
  await using p = await product()
  const { page, site, context, click, visible, screens, accept } = p
  const owner = await featureClient(site, 'owner')
  const root = site.origin + '/#/datenbank?site=' + site.fixture.a
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const main = page.getByRole('main')
  const input = {
    market: 'DE',
    language: 'de',
    device: 'desktop',
    engine: 'google',
    location: null,
    source: 'manual',
    list: 'Frühjahr',
    tracked: true,
    maximumCents: 0,
  }
  const phrases = ['Rosen schneiden', 'Kompost anlegen', 'Rasen säen']
  const result = MutationResult.parse(
    await ok(
      await owner.call('keywords/import', {
        ...input,
        entries: phrases.map((phrase, index) => ({
          phrase,
          topic: 'Pflege',
          metrics: {
            kind: 'metrics',
            source: 'manual',
            costCents: 0,
            observedAt: Date.now() - 4000,
            value: {
              volume: [1200, 0, 1800][index],
              difficulty: [40, 30, 50][index],
              intent: 'informational',
              competition: null,
              cpc: null,
              trend:
                index === 0
                  ? [
                      { month: '2025-01-01', volume: 710 },
                      { month: '2025-02-01', volume: 0 },
                      { month: '2025-04-01', volume: 1200 },
                    ]
                  : [],
            },
          },
        })),
      }),
    ),
  )
  await ok(
    await owner.call('keywords/import', {
      ...input,
      list: null,
      tracked: false,
      entries: Array.from({ length: 19 }, (_, i) => ({ phrase: 'Beet ' + i, topic: null })),
    }),
  )
  async function reading(index: number, rank: number | null, slug: string, old = false) {
    await ok(
      await owner.call('keywords/readings', {
        id: result.ids[index],
        reading: {
          source: 'manual',
          costCents: 0,
          kind: 'serp',
          observedAt: Date.now() - 1000 - (old ? 86400000 : 0),
          value: {
            depth: 3,
            results: [
              { absolute: 1, organic: null, url: 'https://nachbar.example/anzeige', title: 'Hinweis' },
              ...[1, 2, 3].map((organic) => ({
                absolute: organic + 1,
                organic,
                url:
                  rank === organic
                    ? 'https://garten.example/' + slug + '/'
                    : 'https://nachbar.example/' + organic,
                title: rank === organic ? 'Unser Garten' : null,
              })),
            ],
          },
        },
      }),
    )
  }
  await reading(0, 3, 'alt', true)
  await reading(0, 1, 'rosen')
  await reading(1, null, 'alt', true)
  await reading(1, 2, 'kompost')
  await reading(2, 1, 'alt', true)
  await reading(2, 3, 'rasen')
  // Reuse the local authenticated fixture while rendering the regular installation controls.
  await page.route(site.origin + '/api/v1/capabilities', async (route) => {
    const response = await route.fetch({ maxRedirects: 0 })
    const capabilities = Capabilities.parse(await response.json())
    await route.fulfill({ response, json: { ...capabilities, sample: false } })
  })
  await page.goto(root)
  await page.reload()
  await visible('20 von 22 Keywords')
  await visible('3.000')
  await page.getByRole('cell', { name: '0', exact: true }).first().waitFor()
  assert.doesNotMatch(await main.innerText(), /alpenrad|e-bike/)
  const searchEndpoint = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/keywords/search'
  const downloads: string[] = []
  page.on('download', (download) => downloads.push(download.suggestedFilename()))
  await click('Exportieren')
  await page.route(searchEndpoint, async (route) => {
    const response = await route.fetch({ maxRedirects: 0 })
    const part = Library.parse(await response.json())
    await route.fulfill({
      response,
      json: part.page === 2 ? { ...part, workspaceId: site.fixture.b } : part,
    })
  })
  await accept('Alle Treffer · 22')
  await visible('Dafür fehlt dir die Berechtigung.')
  assert.deepEqual(downloads, [])
  await page.unroute(searchEndpoint)
  // A workspace mismatch invalidates the authorized view. Reload before trying a new snapshot.
  await page.reload()
  await visible('20 von 22 Keywords')
  await click('Exportieren')
  await page.route(searchEndpoint, async (route) => {
    const response = await route.fetch({ maxRedirects: 0 })
    const part = Library.parse(await response.json())
    await route.fulfill({
      response,
      json: part.page === 2 ? { ...part, revision: part.revision + 1 } : part,
    })
  })
  await accept('Alle Treffer · 22')
  await visible('Die Anfrage hat sich geändert. Bitte öffne die Website erneut.')
  assert.deepEqual(downloads, [])
  await page.unroute(searchEndpoint)
  const pending = page.waitForEvent('download')
  await accept('Alle Treffer · 22')
  const download = await pending
  const stream = await download.createReadStream()
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(chunk as Buffer)
  const csv = Buffer.concat(chunks).toString('utf8')
  assert.equal(csv.trim().split('\r\n').length, 23)
  assert.match(csv, /Rosen schneiden/)
  assert.match(csv, /Beet 18/)
  assert.doesNotMatch(csv, /alpenrad|e-bike/)
  await click('Nächste Seite')
  await visible('Seite 2 von 2')
  await visible('2 von 22 Keywords')
  await click('Vorherige Seite')
  await visible('20 von 22 Keywords')
  const filter = page.getByRole('combobox', { name: 'Filter', exact: true })
  await filter.selectOption('missing')
  await visible('19 von 19 Keywords')
  await filter.selectOption('easy')
  await visible('2 von 2 Keywords')
  await visible('Kompost anlegen')
  await visible('Rosen schneiden')
  assert.equal(await button('Rasen säen').count(), 0)
  await click('Filter zurücksetzen')
  const find = page.getByRole('searchbox', { name: 'Keywords suchen' })
  await find.fill('Kein Ergebnis')
  await visible('Keine Treffer für diese Filter')
  assert.doesNotMatch(await main.innerText(), /alpenrad|e-bike/)
  await find.fill('Rosen')
  await visible('1 von 1 Keywords')
  await page.getByRole('checkbox', { name: 'Seite auswählen' }).check()
  await click('Zur Liste hinzufügen')
  await p.dialog.getByRole('textbox', { name: 'Name der Liste' }).fill('Privater Plan')
  await accept('Speichern')
  await page.getByRole('cell').filter({ hasText: 'Privater Plan' }).waitFor()
  assert.doesNotMatch(page.url(), /Rosen|Privater/)
  await click('Rosen schneiden')
  await visible('https://garten.example/rosen/')
  await visible('ca. 132')
  assert.equal(await button('Suchergebnisse eintragen').count(), 0)
  assert.equal(await button('Messwerte eintragen').count(), 0)
  await click('Eigene Messung eintragen')
  await accept('Messwerte eintragen')
  await p.dialog.getByRole('textbox', { name: 'Suchvolumen', exact: true }).waitFor()
  await accept('Abbrechen')
  await click('Weitere Elemente')
  await visible('Hinweis')
  assert.equal(await page.getByText('https://garten.example/rosen/', { exact: true }).count(), 0)
  await click('Organisch')
  await visible('https://garten.example/rosen/')
  await page.getByRole('searchbox', { name: 'Titel oder URL suchen' }).fill('Unser Garten')
  assert.equal(await page.locator('.kl-results tbody tr').count(), 1)
  await screens('kw-library-recorded-results')
  await page.locator('.kl-bread').getByRole('button', { name: 'Keyword-Datenbank' }).click()
  await visible('1 von 1 Keywords')
  assert.equal(await find.inputValue(), 'Rosen')
  await find.fill('Beet 18')
  await visible('Beet 18')
  await page.getByRole('checkbox', { name: 'Seite auswählen' }).check()
  await click('Zur Liste hinzufügen')
  await p.dialog.getByRole('combobox', { name: 'Alle Listen' }).selectOption({ label: 'Privater Plan' })
  await accept('Speichern')
  await page.getByRole('cell').filter({ hasText: 'Privater Plan' }).waitFor()
  await find.clear()
  await page.getByRole('combobox', { name: 'Alle Listen' }).selectOption({ label: 'Privater Plan' })
  await visible('2 von 2 Keywords')
  await visible('Rosen schneiden')
  await visible('Beet 18')
  assert.doesNotMatch(page.url(), /Rosen|Beet|Privater/)
  await click('Rankings')
  await visible('3 von 3 Keywords stehen in den Top 10.')
  await visible('https://garten.example/rosen/')
  await visible('Neu 1')
  await screens('kw-ranks-recorded')
  await click('Gewinner 1')
  await visible('1 von 1 Keywords')
  await visible('Rosen schneiden')
  await click('Neu 1')
  await visible('Kompost anlegen')
  await click('Verlierer 1')
  await visible('Rasen säen')
  await click('Alle 3')
  await visible('3 von 3 Keywords')
  const url = page.getByRole('searchbox', { name: 'Ziel-URL filtern' })
  await url.fill('/alt/')
  await visible('Keine Treffer für diese Filter')
  await url.fill('/ROSEN/')
  await visible('1 von 1 Keywords')
  await visible('Rosen schneiden')
  assert.doesNotMatch(page.url(), /rosen/i)
  await page.goto(site.origin + '/#/keyword?site=' + site.fixture.a + '&term=example-k6')
  await visible('Datenbank öffnen')
  assert.doesNotMatch(await main.innerText(), /alpenrad|e-bike/)
  const reader = await context.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'reader' },
  })
  assert.ok(reader.ok())
  await page.goto(root)
  await page.reload()
  await visible('Rosen schneiden')
  await page.getByRole('checkbox', { name: 'Seite auswählen' }).check()
  for (const name of [
    'Keywords hinzufügen',
    'Zur Liste hinzufügen',
    'Zum Tracking hinzufügen',
    'Löschen',
  ])
    assert.equal(await button(name).count(), 0)
  await click('Rosen schneiden')
  await visible('https://garten.example/rosen/')
  for (const name of [
    'Beobachtung beenden',
    'Eigene Messung eintragen',
    'Messwerte eintragen',
    'Suchergebnisse eintragen',
  ])
    assert.equal(await button(name).count(), 0)
  p.clean()
})
