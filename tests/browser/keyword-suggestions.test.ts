import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { Client } from 'pg'
import { Suggestions } from '@crawlfoundry/contracts/keywords'
import { expectProblem } from '../client.ts'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'

await test('without an autocomplete source, saved keywords remain searchable and direct requests fail closed', async () => {
  await using p = await product()
  const { page, site, click, accept, visible } = p
  const phrase = 'Kaffeebohnen lagern'
  const input = page.getByRole('searchbox', { name: 'Suchbegriff oder Thema' })
  const lookups: string[] = []
  page.on('request', (req) => {
    if (req.url().endsWith('/keywords/suggest')) lookups.push(req.url())
  })
  await page.goto(site.origin + '/#/keywords?site=' + site.fixture.a)
  await input.fill(phrase)
  await input.press('Enter')
  await page.getByRole('checkbox', { name: phrase, exact: true }).check()
  await click('In Datenbank speichern')
  await accept('Vorschau')
  await accept('Auswahl speichern')
  await visible('Ein Keyword wurde gespeichert.')
  await page.reload()
  await input.fill('Kaffee')
  await input.press('Enter')
  await visible('Datenbank · 1')
  await visible(phrase)
  assert.equal(await page.getByRole('button', { name: 'Autocomplete' }).count(), 0)
  assert.deepEqual(lookups, [])
  const owner = await featureClient(site, 'owner')
  assert.deepEqual(await ok(await owner.call('keywords/suggestions')), { enabled: false })
  await expectProblem(
    await owner.call('keywords/suggest', { phrase, language: 'de', market: 'DE', vertical: 'web' }),
    503,
  )
  p.clean()
})

await test('direct web suggestions identify the recipient before each request and expose only web search', async () => {
  const direct = 'google-web'
  await using p = await product({
    suggestionsEnabled: true,
    suggestionSet: randomUUID(),
    suggestionDirect: direct,
  })
  const { page, site, click, accept, dialog, visible } = p
  const phrase = 'Kaffeebohnen mahlen'
  const result = 'Kaffeebohnen mahlen ohne Mühle'
  const calls: unknown[] = []
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  assert.ok(release)
  await page.route('**/keywords/suggest', async (route) => {
    assert.equal(route.request().method(), 'POST')
    calls.push(route.request().postDataJSON())
    await route.fulfill({
      headers: { 'X-Crawl-Release': release },
      json: { source: 'autocomplete', cached: false, fetchedAt: Date.now(), suggestions: [result] },
    })
  })
  await page.goto(site.origin + '/#/keywords?site=' + site.fixture.a)
  const input = page.getByRole('searchbox', { name: 'Suchbegriff oder Thema' })
  await input.fill(phrase)
  await input.press('Enter')
  await click('Autocomplete')
  await dialog.getByText(/Suchbegriff, das Land und die Sprache direkt an Google/).waitFor()
  await dialog.getByText('Web', { exact: true }).waitFor()
  assert.equal(await dialog.getByLabel('Suchbereich').count(), 0)
  await accept('Abbrechen')
  await click('Autocomplete')
  await dialog.getByLabel('Suchmarkt').selectOption('AT')
  assert.equal(calls.length, 0)
  await accept('Vorschläge abrufen')
  await visible(result)
  const expected = { direct, phrase, market: 'AT', language: 'de', vertical: 'web' }
  assert.deepEqual(calls, [expected])

  await click('Sprache wechseln · EN')
  await click('Refresh suggestions')
  await dialog.getByText(/search term, country and language directly to Google/).waitFor()
  assert.equal(await dialog.getByLabel('Search type').count(), 0)
  assert.equal(calls.length, 1)
  await page.setViewportSize({ width: 375, height: 812 })
  await accept('Refresh suggestions')
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(calls, [expected, { ...expected, fresh: true }])
  p.clean()
})

await test(
  'keyword suggestions travel through the browser, database and worker only after approval',
  { timeout: 90000 },
  async () => {
    const phrase = 'Kaffee mahlen'
    const result = 'Kaffee mahlen ohne Mühle'
    const question = 'Wie fein Kaffee mahlen?'
    const token = randomUUID()
    const calls: unknown[] = []
    let unavailable = false
    await using gateway = createServer((req, res) => {
      if (
        req.method !== 'POST' ||
        req.url !== '/v1/suggest' ||
        req.headers.authorization !== 'Bearer ' + token
      ) {
        calls.push(null)
        res.writeHead(400).end()
        return
      }
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        calls.push(JSON.parse(Buffer.concat(chunks).toString('utf8')))
        if (unavailable) res.writeHead(503).end()
        else
          res.end(
            JSON.stringify({
              ok: true,
              upstreamSource: 'browserless',
              suggestions: [result, 'kaffee  mahlen ohne mühle', question],
            }),
          )
      })
    })
    gateway.listen(0, '127.0.0.1')
    await once(gateway, 'listening')
    const address = gateway.address()
    assert.ok(address && typeof address !== 'string')
    await using p = await product(undefined, undefined, {
      address: 'http://127.0.0.1:' + address.port,
      token,
    })
    const { page, context, site, visible, click, accept, dialog } = p
    let attempts = 0
    page.on('request', (req) => {
      if (req.url().endsWith('/keywords/suggest')) attempts++
    })
    const db = new Client({ connectionString: site.urls.migrate })
    await db.connect()
    await using cleanup = new AsyncDisposableStack()
    cleanup.defer(() => db.end())
    const root = site.origin + '/#/keywords?site=' + site.fixture.a
    const input = page.getByRole('searchbox', { name: 'Suchbegriff oder Thema' })
    const usage = async () => (await db.query('SELECT FROM jobs.suggestion_usage')).rowCount
    const search = async (term: string) => {
      await input.fill(term)
      await input.press('Enter')
    }
    const request = async () => {
      await click('Autocomplete')
      await dialog.getByLabel('Suchmarkt').selectOption('AT')
      await dialog.getByLabel('Suchbereich').selectOption('youtube')
    }
    const submit = async (label: string, status = 200) => {
      const [received] = await Promise.all([page.waitForResponse('**/keywords/suggest'), accept(label)])
      assert.equal(received.status(), status)
      if (status !== 200) {
        await dialog.getByRole('alert').waitFor()
        return
      }
      await dialog.waitFor({ state: 'hidden' })
      return Suggestions.parse(await received.json())
    }
    const get = 'Vorschläge abrufen'
    const refresh = 'Vorschläge aktualisieren'
    const payload = { query: phrase, country: 'at', locale: 'de', vertical: 'youtube' }
    await page.goto(root)
    await search(phrase)
    await visible('Keine passenden Treffer')
    await request()
    await accept('Abbrechen')
    await request()
    assert.deepEqual(calls, [])
    assert.equal(attempts, 0)
    assert.equal(await usage(), 0)
    await context.setOffline(true)
    try {
      await accept(get)
      assert.match(await dialog.getByRole('alert').innerText(), /Der Server antwortet nicht/)
    } finally {
      await context.setOffline(false)
    }
    assert.equal(await usage(), 0)
    const first = await submit(get)
    assert.equal(first?.cached, false)
    assert.ok(first.fetchedAt)
    assert.deepEqual(first.suggestions, [result, question])
    await visible(result)
    await visible(question)
    await page.getByText(/Österreich · Deutsch · YouTube/).waitFor()
    assert.deepEqual(calls, [payload])
    assert.equal(await usage(), 1)

    await click('Fragen')
    await visible(question)
    await page.goto(site.origin + '/#/tools?tool=keywords')
    await visible('Probier eine Suche')
    await page.goto(root)
    await search('  KAFFEE   mahlen  ')
    await request()
    assert.deepEqual(calls, [payload])
    assert.equal(attempts, 2)
    const cached = await submit(get)
    assert.deepEqual(cached, { ...first, cached: true })
    await page.getByText(/Aus dem Zwischenspeicher/).waitFor()
    await visible(result)
    assert.doesNotMatch(page.url(), /kaffee/i)
    assert.equal(await usage(), 1)
    await click(refresh)
    const fresh = await submit(refresh)
    assert.equal(fresh?.cached, false)
    assert.ok(fresh.fetchedAt && fresh.fetchedAt > first.fetchedAt)
    const repeated = { ...payload, query: 'KAFFEE mahlen' }
    assert.deepEqual(calls, [payload, repeated])
    assert.equal(await usage(), 2)

    // A failing market must not show results from another market or be retried automatically.
    unavailable = true
    await click(refresh)
    await dialog.getByLabel('Suchmarkt').selectOption('CH')
    await submit(get, 503)
    assert.match(await dialog.getByRole('alert').innerText(), /Autocomplete ist gerade nicht verfügbar/)
    await accept('Abbrechen')
    await visible(result)
    await page.getByText(/Österreich · Deutsch · YouTube/).waitFor()
    assert.deepEqual(calls, [payload, repeated, { ...repeated, country: 'ch' }])
    assert.equal(await usage(), 3)

    // Reach the real per-user threshold without issuing another 17 gateway requests.
    await db.query(
      `INSERT INTO jobs.suggestion_usage (id, organization_id, actor, created_at)
       SELECT gen_random_uuid(), organization_id, actor, created_at
       FROM (SELECT * FROM jobs.suggestion_usage LIMIT 1) a, generate_series(1, 17)`,
    )
    await click(refresh)
    await submit(refresh, 429)
    await dialog.getByText('Die Grenze für neue Aufträge ist erreicht.').waitFor()
    await accept('Abbrechen')
    await click('Neue Suche')
    await search(phrase)
    await request()
    assert.deepEqual(await submit(get), { ...fresh, cached: true })
    await visible(question)
    assert.equal(attempts, 7)
    assert.equal(calls.length, 3)
    assert.equal(await usage(), 20)

    const reader = await context.request.post(site.origin + '/api/v1/demo', {
      headers: { origin: site.origin },
      data: { profile: 'reader' },
    })
    assert.ok(reader.ok())
    await page.reload()
    await search(phrase)
    await visible('Keine passenden Treffer')
    assert.equal(
      await page.getByRole('button', { name: /Autocomplete|Vorschläge aktualisieren/ }).count(),
      0,
    )
    assert.equal(await page.getByText(question, { exact: true }).count(), 0)
    assert.equal(attempts, 7)
    const query = { phrase, market: 'AT', language: 'de', vertical: 'youtube' }
    for (const [profile, status] of [
      ['reader', 403],
      ['other', 404],
    ] as const) {
      const client = await featureClient(site, profile)
      await expectProblem(await client.call('keywords/suggest', query, site.fixture.a), status)
    }
    assert.equal(calls.length, 3)
    assert.equal(await usage(), 20)
    p.clean()
  },
)
