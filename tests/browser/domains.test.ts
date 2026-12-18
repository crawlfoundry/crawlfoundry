import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ComparisonQuery, MutationResult } from '@crawlfoundry/contracts/keywords'
import { periodWindow, type PeriodStep } from '@crawlfoundry/contracts/monitoring'

const since = (step: PeriodStep) => Date.parse(periodWindow(step, Date.now()).current.from)
import { Index } from '@crawlfoundry/contracts/documents'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'
import { verifyLayout } from './checks.ts'

await test('competitors stay separate from the example and compare actual readings in the exact market only', async () => {
  await using p = await product()
  const { site, page, dialog, visible, click, accept, screens } = p
  const requests: string[] = []
  const issues: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') issues.push(message.text())
  })
  page.on('request', (request) => {
    if (request.url().endsWith('/documents/save') || request.url().endsWith('/keywords/compare'))
      requests.push(request.url())
  })
  const start = site.origin + '/#/domains?site=' + site.fixture.a
  const sample = 'Beispieldaten · alpenrad.de'
  const comparison = () => page.waitForRequest((request) => request.url().endsWith('/keywords/compare'))
  const initial = comparison()
  await page.goto(start)
  await visible(sample)
  assert.equal(
    ComparisonQuery.parse((await initial).postDataJSON()).since,
    // One month is 30 days up to yesterday.
    since(30),
  )
  await screens('domains-start')
  await page.getByRole('button', { name: /radhaus-lindner.de Händler/ }).click()
  await dialog.getByText('e-bike leasing arbeitnehmer').waitFor()
  await dialog.getByText('Position 6').waitFor()
  await page.keyboard.press('Escape')
  const input = page.getByRole('searchbox', { name: /Domain eingeben/ })
  await input.fill('www.garten.example')
  assert.ok(await page.getByRole('button', { name: 'Analysieren' }).isDisabled())
  await input.fill('unbekannt.example')
  await input.press('Enter')
  await visible('Keine passenden Suchergebnisse')
  assert.equal(await page.getByText(sample).count(), 0)
  assert.equal(requests.filter((v) => v.endsWith('/documents/save')).length, 0)
  assert.ok(!page.url().includes('unbekannt.example'))
  const expanded = comparison()
  await click('Letzte 16 Monate prüfen')
  assert.equal(ComparisonQuery.parse((await expanded).postDataJSON()).since, since(480))
  await visible('Keine passenden Suchergebnisse')
  await visible('garten.example im Vergleich mit unbekannt.example')
  assert.equal(await page.getByRole('button', { name: 'Letzte 16 Monate prüfen' }).count(), 0)

  const owner = await featureClient(site, 'owner')
  const now = Date.now() - 4000
  const terms = MutationResult.parse(
    await ok(
      await owner.call('keywords/import', {
        market: 'DE',
        language: 'de',
        device: 'desktop',
        engine: 'google',
        location: null,
        source: 'manual',
        list: null,
        tracked: false,
        maximumCents: 0,
        entries: [
          {
            phrase: 'Rosen schneiden',
            topic: null,
            metrics: {
              kind: 'metrics',
              costCents: 0,
              source: 'manual',
              observedAt: now,
              value: {
                volume: 0,
                intent: 'informational',
                cpc: null,
                difficulty: null,
                competition: null,
                trend: [],
              },
            },
          },
          { phrase: 'Rosen düngen', topic: null },
        ],
      }),
    ),
  )
  async function measure(index: number, domains: string[], at = now) {
    const results = domains.map((name, i) => ({
      absolute: i + 3,
      organic: i + 1,
      url: 'https://' + name + '/guide',
      title: null,
    }))
    await ok(
      await owner.call('keywords/readings', {
        id: terms.ids[index],
        reading: {
          kind: 'serp',
          costCents: 0,
          source: 'manual',
          observedAt: at,
          value: { depth: results.length, results },
        },
      }),
    )
  }
  await measure(0, ['garten.example', 'shop.example'], now - 10 * 86400000)
  await measure(0, ['shop.example', 'www.garten.example'])
  await measure(1, [
    'shop.example',
    'ratgeber.example',
    ...Array.from({ length: 8 }, (_, i) => 'anbieter' + i + '.example'),
  ])
  // The open page may still refresh its own comparison, so wait for the one of this market.
  const localComparison = page.waitForRequest(
    (request) =>
      request.url().endsWith('/keywords/compare') &&
      ComparisonQuery.parse(request.postDataJSON()).location === 'Wien',
  )
  await page.goto(
    start + '&term=SHOP.EXAMPLE&kwMarket=AT&kwLanguage=en&kwDevice=mobile&kwLocation=Wien&zeit=7',
  )
  const local = ComparisonQuery.parse((await localComparison).postDataJSON())
  assert.equal(local.location, 'Wien')
  assert.equal(local.since, since(7))
  await visible('garten.example im Vergleich mit shop.example')
  await visible('Keine passenden Suchergebnisse')
  await page.getByRole('button', { name: /Markt und Gerät/ }).click()
  assert.equal(await dialog.getByRole('combobox', { name: 'Markt' }).inputValue(), 'AT')
  assert.equal(await dialog.getByRole('combobox', { name: 'Sprache' }).inputValue(), 'en')
  assert.equal(await dialog.getByRole('combobox', { name: 'Gerät' }).inputValue(), 'mobile')
  assert.equal(await dialog.getByLabel('Ort oder Region (optional)').inputValue(), 'Wien')
  await page.keyboard.press('Escape')
  const main = page.getByRole('main')
  await main.getByRole('button', { name: 'Domain-Übersicht', exact: true }).click()
  await page.getByRole('heading', { name: 'Domain-Übersicht', exact: true }).waitFor()
  const context = () => new URL(page.url()).searchParams
  for (const [key, value] of Object.entries({
    kwMarket: 'AT',
    kwLanguage: 'en',
    kwDevice: 'mobile',
    kwLocation: 'Wien',
    period: '7',
    term: 'shop.example',
  }))
    assert.equal(context().get(key), value)
  await main.getByRole('button', { name: 'Wettbewerbsanalyse', exact: true }).click()
  await visible('garten.example im Vergleich mit shop.example')
  assert.equal(context().get('kwLocation'), 'Wien')
  assert.equal(context().get('period'), '7')
  await page.goto(start + '&term=shop.example&zeit=7')
  await click('Entwicklung')
  await visible('Noch keine vergleichbaren Messungen')
  await page.goto(start)
  await page.reload()
  await visible('Bei 2 Keywords gefunden')
  assert.equal(await page.getByText(sample).count(), 0)
  await page.getByRole('button', { name: /shop.example Bei 2/ }).click()
  const rows = page.getByRole('table', { name: 'Positionen' })
  await rows.getByText('Rosen schneiden').waitFor()
  await rows.getByText('Nur Wettbewerber').waitFor()
  await rows.getByText('Wettbewerber vorn').waitFor()
  assert.equal(await page.title(), 'Wettbewerbsanalyse · Crawl Foundry')
  assert.match(new URL(page.url()).pathname, /\/competitors$/)
  const table = page.getByRole('table', { name: 'Domains im Direktvergleich' })
  const shop = table.getByRole('row', { name: /shop\.example/ })
  await shop.getByText(/66,7\s*%/).waitFor()
  await shop.getByText('1 → 1').waitFor()
  await page.getByText(/Diese Stichprobe lässt keine Rückschlüsse/).waitFor()
  await screens('domains-results')
  await click('Streudiagramm')
  await page.getByRole('img', { name: /Streudiagramm.*garten\.example/ }).waitFor()
  await page
    .getByRole('table', { name: 'Weitere Domains in den Suchergebnissen' })
    .getByRole('cell', { name: /1 \/ 2.*50/ })
    .waitFor()
  await click('Zeitmatrix')
  const matrix = page.getByRole('table', { name: 'Zeitmatrix' })
  await matrix.getByText('Rosen schneiden', { exact: true }).waitFor()
  assert.equal(await matrix.getByText('Rosen düngen').count(), 0)
  await matrix.getByText('Seitenwechsel', { exact: true }).click()
  await matrix.getByRole('link', { name: 'https://garten.example/guide', exact: true }).waitFor()
  await matrix.getByRole('link', { name: 'https://www.garten.example/guide', exact: true }).waitFor()
  await click('Datenqualität')
  const quality = page.getByRole('table', { name: 'Datenqualität' })
  assert.equal(await quality.getByText('Nicht erfasst').count(), 2)
  await quality
    .getByRole('row', { name: /shop\.example/ })
    .getByText('1 von 2', { exact: true })
    .waitFor()
  await screens('domains-quality')
  await click('Ranggruppen')
  const bands = page.getByRole('table', { name: 'Ranggruppen' })
  const positions = bands.getByRole('row', { name: /shop\.example/ })
  assert.deepEqual(await positions.locator('dd').allTextContents(), [
    '2',
    '0',
    '0',
    '–',
    '–',
    '–',
    '–',
    '–',
  ])
  await screens('domains-ranges')
  await click('Anteile')
  const intent = page.getByRole('combobox', { name: 'Suchabsicht', exact: true })
  await intent.selectOption('informational')
  await rows.getByText('Rosen schneiden').waitFor()
  assert.equal(await rows.getByText('Rosen düngen').count(), 0)
  await intent.selectOption('unknown')
  await page.getByRole('combobox', { name: 'Filter', exact: true }).selectOption('dmOnlyRival')
  assert.equal(await rows.getByText('Rosen schneiden').count(), 0)
  const download = page.waitForEvent('download')
  await click('CSV herunterladen')
  const stream = await (await download).createReadStream()
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Uint8Array))
  const csv = Buffer.concat(chunks).toString('utf8')
  assert.match(csv, /Rosen düngen/)
  assert.match(csv, /Suchabsicht unbekannt/)
  assert.match(csv, /https:\/\/shop\.example\/guide/)
  assert.doesNotMatch(csv, /Rosen schneiden|alpenrad/)
  await intent.selectOption('all')
  await page.getByRole('combobox', { name: 'Filter', exact: true }).selectOption('kwTrackAll')
  await click('Positionsverteilung')
  await page.getByRole('cell', { name: '1–3', exact: true }).waitFor()
  const deep = page
    .getByRole('table', { name: 'Positionsverteilung' })
    .getByRole('row', { name: /51–100/ })
  assert.equal(await deep.getByText('–', { exact: true }).count(), 2)
  await click('Keywords anzeigen · garten.example · 1–3 · 1')
  await rows.getByText('Rosen schneiden').waitFor()
  assert.equal(await rows.getByText('Rosen düngen').count(), 0)
  await click('Du · 1–3')
  await rows.getByText('Rosen düngen').waitFor()
  await click('Entwicklung')
  await visible('1 / 2')
  await visible('2 / 1')
  await click('Positionen')
  await page
    .getByRole('row', { name: /Rosen schneiden/ })
    .getByRole('button', { name: 'Zum Tracking hinzufügen' })
    .click()
  await visible('Beobachtet')
  await page.getByRole('searchbox', { name: 'Weitere Domain vergleichen' }).fill('ratgeber.example')
  await click('Domain hinzufügen')
  await visible('garten.example im Vergleich mit ratgeber.example')
  await table.getByText('ratgeber.example', { exact: true }).waitFor()
  await page.getByRole('combobox', { name: 'Vergleichen mit' }).selectOption('1')
  const guide = table.getByRole('row', { name: /ratgeber\.example/ })
  await guide.getByText(/50\s*%/).waitFor()
  const scope = page.getByRole('combobox', { name: 'Filter', exact: true })
  await scope.selectOption('dmRivalExclusive')
  assert.equal(await rows.getByText('Rosen düngen').count(), 0)
  await scope.selectOption('dmAnyRival')
  await rows.getByText('Rosen düngen').waitFor()
  assert.equal(await rows.getByText('Rosen schneiden').count(), 0)
  assert.equal(await rows.getByRole('link').count(), 2)
  await click('Top-10-Lücken')
  const gaps = page.getByRole('table', { name: 'Top-10-Lücken' })
  await gaps.getByText('Rosen düngen').waitFor()
  await gaps.getByText('shop.example').waitFor()
  await gaps.getByText('ratgeber.example').waitFor()
  const target = gaps.getByRole('link', { name: 'ratgeber.example' })
  assert.equal(await target.getAttribute('href'), 'https://ratgeber.example/guide')
  assert.equal(await target.getAttribute('rel'), 'noopener noreferrer')
  await click('Trefferseiten für Rosen düngen')
  await dialog.getByText('Organisch 2 · Absolut 4').waitFor()
  await dialog.getByRole('link', { name: 'https://ratgeber.example/guide' }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('combobox', { name: 'Filter', exact: true }).selectOption('dmMultiple')
  assert.equal(await gaps.getByRole('row').count(), 2)
  await click('Positionen')
  await screens('domains-direct')
  await table.getByRole('button', { name: 'shop.example', exact: true }).click()
  await visible('garten.example im Vergleich mit shop.example')
  const longDomain = ['a', 'b', 'c', 'd'].map((letter) => letter.repeat(60)).join('.') + '.example'
  const extra = page.getByRole('searchbox', { name: 'Weitere Domain vergleichen' })
  for (const name of [longDomain, 'service.example', 'rival.example']) {
    await extra.fill(name)
    await click('Domain hinzufügen')
    await table.getByText(name, { exact: true }).waitFor()
  }
  // Up to 20 competitors fit, so the field stays.
  assert.equal(await extra.count(), 1)
  assert.equal(await table.getByRole('row').count(), 7)
  await page.setViewportSize({ width: 375, height: 900 })
  await verifyLayout(page, 'five competitors including a long domain')
  await page.setViewportSize({ width: 1440, height: 940 })
  await click('rival.example aus dem Vergleich nehmen')
  await click('service.example aus dem Vergleich nehmen')
  await click(longDomain + ' aus dem Vergleich nehmen')
  await click('Mit shop.example vergleichen')
  assert.deepEqual(issues, [])
  await page.getByRole('button', { name: /Markt und Gerät/ }).click()
  await dialog.getByRole('combobox', { name: 'Gerät' }).selectOption('mobile')
  await accept('Übernehmen')
  await visible('Keine passenden Suchergebnisse')
  assert.equal(await page.getByText(sample).count(), 0)

  await click('Wettbewerber speichern')
  await dialog.getByLabel('Notizen').fill('Gartencenter Nord')
  await accept('Speichern')
  await dialog.waitFor({ state: 'hidden' })
  // The readable address names the saved competitor by its number.
  await page.waitForURL((url) => /\/competitors\/\d+$/.test(url.pathname))
  await visible('Gartencenter Nord')
  const saved = page.url()
  assert.ok(!saved.includes('shop.example'))
  await click('Bearbeiten')
  await dialog.getByLabel('Notizen').fill('Gartencenter Süd')
  await accept('Speichern')
  await dialog.waitFor({ state: 'hidden' })
  await visible('Gartencenter Süd')
  await click('Zur Übersicht')
  await input.fill('SHOP.EXAMPLE')
  await click('Analysieren')
  await click('Wettbewerber speichern')
  await visible('Für diesen Markt hast du die Domain schon gespeichert.')
  assert.ok(await dialog.getByRole('button', { name: 'Speichern', exact: true }).isDisabled())
  await accept('Öffnen')
  await visible('Gartencenter Süd')
  await click('Zur Übersicht')
  await click('shop.example · DE')
  await visible('Gartencenter Süd')
  const list = async (workspace: string) =>
    Index.parse(
      await ok(await owner.call('documents/browse', { page: 1, kind: 'competitor' }, workspace)),
    )
  assert.equal((await list(site.fixture.a)).total, 1)
  assert.equal((await list(site.fixture.b)).total, 0)
  const browser = page.context().browser()
  assert.ok(browser)
  const reader = await browser.newContext()
  try {
    const login = await reader.request.post(site.origin + '/api/v1/login', {
      headers: { origin: site.origin },
      data: { email: 'reader@demo.example', password: site.password },
    })
    assert.equal(login.status(), 200)
    const preview = await reader.newPage()
    preview.setDefaultTimeout(9000)
    await preview.goto(saved)
    await preview.getByText('Gartencenter Süd', { exact: true }).waitFor()
    await preview.getByRole('table', { name: 'Positionen' }).waitFor()
    assert.equal(
      await preview
        .getByRole('button', {
          name: /^(Bearbeiten|Löschen|Wettbewerber speichern|Zum Tracking hinzufügen)$/,
        })
        .count(),
      0,
    )
    await preview.getByRole('button', { name: 'Sprache wechseln · EN', exact: true }).first().click()
    await preview.getByText('Shared keywords', { exact: true }).first().waitFor()
    await preview.getByRole('button', { name: 'Data quality', exact: true }).click()
    await preview
      .getByRole('table', { name: 'Data quality' })
      .getByText('Not measured')
      .first()
      .waitFor()
    const englishIntent = preview.getByRole('combobox', { name: 'Search intent' })
    await englishIntent.selectOption('informational')
    assert.equal(await preview.getByText('Rosen düngen').count(), 0)
    await preview.getByRole('button', { name: 'Changes', exact: true }).click()
    await preview.getByText('1 / 2', { exact: true }).waitFor()
  } finally {
    await reader.close()
  }
  await ok(
    await owner.call('settings/modules', {
      level: 'organization',
      feature: 'keywords',
      version: 0,
      enabled: false,
    }),
  )
  await visible('Keywords und Rankings sind deaktiviert')
  await visible('Gartencenter Süd')
  const before = requests.length
  await page.reload()
  await visible('Keywords und Rankings sind deaktiviert')
  await screens('domains-saved')
  assert.equal(requests.length, before)
  await click('Löschen')
  await accept('Löschen')
  await visible('Noch keine Daten')
  assert.equal((await list(site.fixture.a)).total, 0)
  p.clean()
})
