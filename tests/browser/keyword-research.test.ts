import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Library, MutationResult } from '@crawlfoundry/contracts/keywords'
import { OAuthStart } from '@crawlfoundry/contracts/google'
import { ConnectResult } from '@crawlfoundry/contracts/sources'
import { googleFixture } from '../google.ts'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'

await test('keyword research keeps the sample, stored Google queries and keyword evidence separate', async () => {
  const { providers, property, state: fixtureState, calls: googleCalls } = googleFixture()
  fixtureState.related = true
  await using p = await product(providers)
  const { page, site, visible, screens, click, context } = p
  const root = site.origin + '/#/keywords?site=' + site.fixture.a
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const input = page.getByRole('searchbox', { name: 'Suchbegriff oder Thema' })
  const requests: string[] = []
  page.on('request', (req) => {
    if (req.url().includes('/keywords/') || req.url().includes('/sources/')) requests.push(req.url())
  })
  await page.goto(root)
  await visible('Probier eine Suche')
  await visible('Datenbank öffnen')
  await screens('kw-research-start')
  await page
    .getByRole('button', { name: /^e-bike leasing / })
    .first()
    .click()
  await visible('e-bike leasing rechner')
  await visible('14.800')
  await screens('kw-research-sample')
  await page.setViewportSize({ width: 375, height: 815 })
  const calculator = button('e-bike leasing rechner')
  await calculator.press('Enter')
  await visible('Zur Ergebnisliste')
  await page.getByRole('region', { name: 'Details zu e-bike leasing rechner' }).waitFor()
  await visible('alpenrad.de')
  await click('Zur Ergebnisliste')
  await calculator.waitFor()
  await page.waitForFunction(
    () => document.activeElement?.textContent?.trim() === 'e-bike leasing rechner',
  )
  await page.setViewportSize({ width: 1440, height: 940 })
  await click('Thema ansehen')
  await page.locator('summary').filter({ hasText: 'Leasing-Rechner' }).waitFor()
  assert.equal(await page.locator('.kwr-group').count(), 6)
  await click('Fragen')
  await click('KI-erzeugt 4')
  assert.equal(await page.locator('tbody tr').count(), 4)
  assert.equal(await button('In Datenbank speichern').count(), 0)
  assert.equal(
    requests.some((r) => r.endsWith('/import') || r.endsWith('/suggest')),
    false,
  )
  const owner = await featureClient(site, 'owner')
  const start = OAuthStart.parse(
    await ok(await owner.call('google/begin', { provider: 'gsc', label: 'Search', shared: false })),
  )
  const state = new URL(start.url).searchParams.get('state')
  assert.ok(state)
  const auth = await owner.callback(new URLSearchParams({ state, code: 'fixture-gsc' }))
  assert.equal(auth.status, 303)
  const account = new URLSearchParams(auth.headers.get('location')?.split('?')[1]).get('google')
  const connected = ConnectResult.parse(
    await ok(
      await owner.call('sources/connect', {
        request: randomUUID(),
        input: { login: { provider: 'gsc', account }, target: property },
      }),
    ),
  )
  assert.ok(connected.ok)
  const saved = MutationResult.parse(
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
          { phrase: 'Wann Rosen pflanzen?', topic: 'Garten' },
          { phrase: 'Wie lange dauert die Blüte?', topic: null },
          ...Array.from({ length: 22 }, (_, i) => ({ phrase: 'Rosenart ' + i, topic: 'Sorten' })),
        ],
      }),
    ),
  )
  await ok(
    await owner.call('keywords/readings', {
      id: saved.ids[0],
      reading: {
        source: 'manual',
        observedAt: Date.now() - 4000,
        costCents: 0,
        kind: 'metrics',
        value: {
          volume: 0,
          difficulty: 19,
          intent: 'informational',
          trend: [],
          competition: null,
          cpc: null,
        },
      },
    }),
  )
  await page.goto(root)
  await page.reload()
  await page.getByRole('button', { name: /^rosen pflegen/ }).waitFor()
  const beforeSuggestions = googleCalls.length
  await click('Vorschläge ansehen')
  const suggestions = page.locator('.kwr-page-ideas')
  const actual = suggestions.getByRole('checkbox', { name: 'rosen pflegen', exact: true })
  await actual.check()
  await suggestions.getByRole('button', { name: 'In Datenbank speichern' }).click()
  assert.equal(await p.dialog.locator('textarea').inputValue(), 'rosen pflegen')
  await p.accept('Abbrechen')
  await suggestions.getByRole('checkbox', { name: 'Position 8 bis 20' }).check()
  await suggestions.getByText(/Für die Auswahl liegen keine Suchanfragen/).waitFor()
  assert.equal(await actual.count(), 0)
  assert.equal(googleCalls.length, beforeSuggestions)
  await input.fill('Rosen')
  await input.press('Enter')
  await click('Search Console · 1')
  await visible('rosen pflegen')
  await page.getByRole('cell', { name: '210' }).waitFor()
  assert.equal(await page.getByRole('columnheader', { name: /Suchvolumen/ }).count(), 0)
  assert.equal(await page.getByText('e-bike leasing rechner', { exact: true }).count(), 0)
  assert.equal(await button('Autocomplete').count(), 0)
  await screens('kw-research-gsc')
  await page.getByRole('checkbox', { name: 'rosen pflegen auswählen' }).check()
  const pending = page.waitForEvent('download')
  await click('Auswahl exportieren')
  const download = await pending
  const stream = await download.createReadStream()
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(chunk as Buffer)
  const csv = Buffer.concat(chunks).toString('utf8')
  assert.match(csv, /rosen pflegen/)
  assert.match(csv, /Search Console/)
  assert.doesNotMatch(csv, /alpenrad|Rosenart|L[e]asing/)
  await click('Einmalig prüfen')
  const check = page.getByRole('table', { name: 'Einmalig prüfen' })
  await check.getByRole('cell', { name: '210', exact: true }).waitFor()
  await check.getByRole('cell', { name: '19', exact: true }).waitFor()
  assert.equal(await check.getByRole('cell', { name: '–', exact: true }).count(), 2)
  await page.getByRole('main').getByRole('button', { name: 'Keyword-Recherche', exact: true }).click()
  await page.getByRole('cell', { name: '210' }).waitFor()
  const beforeRelated = googleCalls.length
  await click('Verwandte Anfragen · 2')
  await visible('Wie lange dauert die Blüte?')
  await visible('Dünger im Frühjahr')
  await page.getByRole('cell', { name: '82', exact: true }).waitFor()
  await page.locator('.kwr-detail').getByText('Auch in der Datenbank', { exact: true }).waitFor()
  await visible('Gleiche Zielseite wie')
  await visible('https://garten.example/rosen')
  assert.doesNotMatch(
    await page.getByRole('main').innerText(),
    /andere Seite|ohne aktuelle Daten|privat|Suchvolumen/i,
  )
  assert.equal(googleCalls.length, beforeRelated)
  await screens('kw-research-related')
  await page.setViewportSize({ width: 1440, height: 940 })
  await page.getByRole('checkbox', { name: 'Dünger im Frühjahr auswählen' }).check()
  const downloaded = page.waitForEvent('download')
  await click('Auswahl exportieren')
  const rows: Buffer[] = []
  for await (const chunk of await (await downloaded).createReadStream()) rows.push(chunk as Buffer)
  const exported = Buffer.concat(rows).toString('utf8')
  assert.match(exported, /Dünger im Frühjahr/)
  assert.match(exported, /https:\/\/garten\.example\/rosen/)
  assert.match(exported, /rosen pflegen/)
  assert.doesNotMatch(exported, /Wie lange|Andere Seite|Rosenart/)
  await click('In Datenbank speichern')
  await p.accept('Vorschau')
  await p.accept('Auswahl speichern')
  await p.dialog.waitFor({ state: 'hidden' })
  await visible('Ein Keyword wurde gespeichert.')
  await page
    .getByRole('row')
    .filter({ hasText: 'Dünger im Frühjahr' })
    .getByText('Auch in der Datenbank')
    .waitFor()
  assert.equal(googleCalls.length, beforeRelated)
  const stored = Library.parse(
    await ok(
      await owner.call('keywords/search', {
        order: 'changed',
        desc: true,
        page: 1,
        text: 'Dünger im Frühjahr',
      }),
    ),
  )
  assert.equal(stored.total, 1)
  assert.equal(stored.items[0]?.metrics, null)
  assert.equal(stored.items[0]?.position, null)
  assert.ok(requests.every((address) => !address.includes('Rosen') && !address.includes('Bl%C3%BCte')))
  await click('Optionen')
  await page.getByLabel('Verwandte Begriffe einbeziehen').uncheck()
  assert.equal(await button('Verwandte Anfragen · 2').count(), 0)
  await page.getByLabel('Verwandte Begriffe einbeziehen').check()
  await click('Optionen')
  await click('Datenbank · 23')
  await visible('Seite 1 von 2')
  await page
    .getByRole('columnheader', { name: /Keyword/ })
    .getByRole('button')
    .click()
  await click('Nächste Seite')
  await visible('Seite 2 von 2')
  await click('Fragen')
  await visible('Wann Rosen pflanzen?')
  assert.equal(await page.locator('tbody tr').count(), 1)
  await page.getByRole('cell', { name: '0', exact: true }).waitFor()
  assert.equal(page.url().includes('Rosen'), false)
  await click('Themen')
  await page.locator('summary').filter({ hasText: 'Garten' }).waitFor()
  await page.locator('summary').filter({ hasText: 'Sorten' }).click()
  await page.getByRole('table', { name: 'Sorten' }).waitFor()
  await click('Werkzeuge')
  await input.waitFor()
  const count = requests.length
  await input.fill('Rosen')
  await click('Suchen')
  await page.getByRole('checkbox', { name: 'Rosen', exact: true }).waitFor()
  assert.equal(requests.length, count)
  assert.doesNotMatch(
    await page.getByRole('main').innerText(),
    /Rosenart|rosen pflegen|Search Console|Wann Rosen pflanzen/,
  )
  const reader = await context.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'reader' },
  })
  assert.ok(reader.ok())
  await page.goto(root)
  await page.reload()
  await input.fill('Rosen')
  await click('Suchen')
  await visible('Seite 1 von 2')
  await page.getByRole('checkbox', { name: 'Seite auswählen' }).check()
  assert.equal(await button('Zum Tracking hinzufügen').count(), 0)
  assert.equal(await button('In Datenbank speichern').count(), 0)
  p.clean()
})

await test('autocomplete sends only an approved query, handles retry and preselects the exact market when saving', async () => {
  await using p = await product({ suggestionsEnabled: true, suggestionSet: randomUUID() })
  const { page, site, click, accept, dialog, visible, screens } = p
  const root = site.origin + '/#/keywords?site=' + site.fixture.a
  const input = page.getByRole('searchbox', { name: 'Suchbegriff oder Thema' })
  const calls: unknown[] = []
  const late = Promise.withResolvers<void>()
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  assert.ok(release)
  const headers = { 'X-Crawl-Release': release }
  await page.route('**/keywords/suggest', async (route) => {
    const request = route.request()
    assert.equal(request.method(), 'POST')
    calls.push(request.postDataJSON())
    if (calls.length === 1)
      return route.fulfill({
        status: 503,
        headers,
        json: { error: 'unavailable', requestId: randomUUID() },
      })
    if (calls.length === 4) await late.promise
    const question =
      calls.length === 2
        ? 'Wann Rosen pflegen?'
        : calls.length === 4
          ? 'Wann Rosen umtopfen?'
          : 'Wie oft Rosen düngen?'
    await route.fulfill({
      headers,
      json: {
        source: 'autocomplete',
        cached: calls.length === 2,
        fetchedAt: Date.now(),
        suggestions: ['Rosen schneiden', question],
      },
    })
  })
  await page.goto(root)
  await input.fill('Rosen pflegen')
  await click('Fragen')
  await click('Suchen')
  await visible('Keine passenden Treffer')
  assert.equal(await page.getByText('Wie funktioniert Rosen pflegen?').count(), 0)
  assert.equal(calls.length, 0)
  await click('Autocomplete')
  await dialog.getByLabel('Suchmarkt').selectOption('AT')
  await dialog.getByLabel('Suchbereich').selectOption('images')
  await dialog.getByText(/Suchbegriff, Land, Sprache und Suchbereich/).waitFor()
  assert.equal(calls.length, 0)
  await accept('Vorschläge abrufen')
  await dialog
    .getByRole('alert')
    .getByText(/20 Sekunden/)
    .waitFor()
  await accept('Vorschläge abrufen')
  await dialog.waitFor({ state: 'hidden' })
  const expected = { phrase: 'Rosen pflegen', market: 'AT', language: 'de', vertical: 'images' }
  assert.deepEqual(calls, [expected, expected])
  await visible('Wann Rosen pflegen?')
  await page.getByRole('checkbox', { name: 'Wann Rosen pflegen? auswählen' }).check()
  assert.equal(await page.getByText('Rosen schneiden', { exact: true }).count(), 0)
  assert.equal(page.url().includes('Rosen'), false)
  await page.getByText(/Aus dem Zwischenspeicher/).waitFor()
  await click('Vorschläge aktualisieren')
  await accept('Vorschläge aktualisieren')
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(calls[2], { ...expected, fresh: true })
  await page.getByText(/Abgerufen am/).waitFor()
  assert.equal(await page.getByText(/Aus dem Zwischenspeicher/).count(), 0)
  await visible('Wie oft Rosen düngen?')
  assert.equal(
    await page.getByRole('checkbox', { name: 'Wie oft Rosen düngen? auswählen' }).isChecked(),
    false,
  )
  await screens('kw-research-autocomplete')
  await page.getByRole('checkbox', { name: 'Wie oft Rosen düngen? auswählen' }).check()
  await click('In Datenbank speichern')
  assert.equal(await dialog.getByLabel('Suchmarkt').inputValue(), 'AT')
  await accept('Vorschau')
  await accept('Auswahl speichern')
  await dialog.waitFor({ state: 'hidden' })
  await visible('Ein Keyword wurde gespeichert.')
  const owner = await featureClient(site, 'owner')
  const library = Library.parse(
    await ok(await owner.call('keywords/search', { order: 'changed', desc: true, page: 1 })),
  )
  assert.equal(library.total, 1)
  assert.equal(library.items[0]?.phrase, 'Wie oft Rosen düngen?')
  assert.equal(library.items[0]?.market, 'AT')
  assert.equal(library.items[0]?.metrics, null)
  await click('Dunkle Darstellung')
  await click('Sprache wechseln · EN')
  await visible('Refresh suggestions')
  assert.equal(calls.length, 3)
  await screens('kw-research-dark')
  await click('Refresh suggestions')
  const request = page.waitForRequest('**/keywords/suggest')
  await accept('Refresh suggestions')
  await request
  const response = page.waitForResponse('**/keywords/suggest')
  try {
    await dialog.getByText('This request can take up to 20 seconds.').waitFor()
    await page.goto(site.origin + '/#/tools?tool=keywords')
    await visible('Try a search')
  } finally {
    late.resolve()
  }
  await response
  await page.getByRole('searchbox', { name: 'Keyword or topic' }).fill('Private')
  await click('Search')
  await page.getByRole('checkbox', { name: 'Private', exact: true }).waitFor()
  assert.doesNotMatch(
    await page.getByRole('main').innerText(),
    /Rosen umtopfen|Rosen düngen|Rosen pflegen/,
  )
  p.clean()
})
