import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DomainSnapshot, MarketLinks } from '@crawlfoundry/contracts/documents'
import {
  MarketOffers,
  MarketReceipt,
  MarketSelection,
  TakeMarket,
} from '@crawlfoundry/contracts/market-library'
import { product } from './product.ts'
import { switchLanguage } from './language.ts'

const day = (ago: number) => new Date(Date.now() - ago * 86400000).toISOString().slice(0, 10)
const domain = 'shop.example'
const market = { market: 'AT', language: 'de', engine: 'google', device: 'mobile', location: 'Wien' }
const snapshot = DomainSnapshot.parse({
  domain,
  market,
  kind: 'domainSnapshot',
  depth: 20,
  source: 'Marktarchiv',
  sourceVersion: 'v3',
  origin: 'history',
  date: day(1),
  total: 42,
  partial: true,
  rows: [{ phrase: 'Steingarten', organic: [{ position: 8, url: 'https://shop.example/garten' }] }],
})
const empty = DomainSnapshot.parse({
  ...snapshot,
  source: 'Leere Stichprobe',
  date: day(2),
  partial: false,
  total: 0,
  rows: [],
})
const links = MarketLinks.parse({
  domain,
  market,
  kind: 'marketLinks',
  source: 'Linkarchiv',
  origin: 'snapshot',
  date: day(1),
  partial: false,
  links: [
    {
      from: 'https://magazin.example/garten',
      to: 'https://shop.example/garten',
      follow: true,
      anchor: 'Blumen',
      first: null,
      lost: null,
    },
  ],
})
const region = '&term=shop.example&kwMarket=AT&kwLanguage=de&kwDevice=mobile&kwLocation=Wien&zeit=30'

await test('published domain and link data stay opt-in, scoped, reusable and recover a lost save response', async () => {
  const archive = Array.from({ length: 24 }, (_, i) => ({
    ...snapshot,
    date: day(i + 3),
    source: 'Archiv',
  }))
  await using p = await product(undefined, undefined, undefined, {
    marketLibrary: [
      snapshot,
      empty,
      links,
      ...archive,
      { ...snapshot, date: day(80) },
      { ...snapshot, market: { ...snapshot.market, location: 'Graz' } },
    ],
  })
  const { site, page, dialog, click, accept, visible } = p
  const { a, b } = site.fixture
  const base = site.origin + '/#/domains?site=' + a + region
  const docs = (id: string) => site.origin + '/api/v1/workspaces/' + id + '/documents/'
  const off = page.waitForResponse(docs(b) + 'market-offers')
  await page.goto(site.origin + '/#/domains?site=' + b + region)
  assert.equal(MarketOffers.parse(await (await off).json()).enabled, false)
  await page.getByRole('button', { name: 'Domain-Daten importieren' }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Domain-Daten abrufen' }).count(), 0)

  const posted: TakeMarket[] = []
  const unseen: string[] = []
  page.on('request', (req) => {
    if (/\/documents\/save|\/keywords\/(import|orders|quote|readings)$/.test(req.url()))
      unseen.push(req.url())
  })
  let first = true
  let revoked = false
  await page.route(docs(a) + 'market-offers', async (route) => {
    const query = MarketSelection.parse(route.request().postDataJSON())
    assert.equal(query.domain, domain)
    if (first) {
      first = false
      return route.abort('failed')
    }
    if (revoked) {
      const response = await route.fetch({ maxRedirects: 0 })
      return route.fulfill({ response, json: { workspaceId: a, enabled: false, items: [], total: 0 } })
    }
    return route.continue()
  })
  await page.route(docs(a) + 'take-market', async (route) => {
    posted.push(TakeMarket.parse(route.request().postDataJSON()))
    if (posted.length === 1) {
      const response = await route.fetch({ maxRedirects: 0 })
      assert.equal(response.status(), 200)
      return route.abort('failed')
    }
    return route.continue()
  })
  await page.goto(base)
  await page.getByRole('button', { name: 'Bereitgestellte Daten erneut prüfen' }).waitFor()
  await click('Domain-Daten importieren')
  await accept('Abbrechen')
  await click('Bereitgestellte Daten erneut prüfen')
  await click('Domain-Daten abrufen')
  const choose = dialog.getByRole('combobox', { name: 'Messstand auswählen' })
  assert.equal(await choose.inputValue(), '')
  assert.ok(await dialog.getByRole('button', { name: 'Messstand übernehmen' }).isDisabled())
  await accept('Weiter')
  await dialog.getByText('Seite 2 von 2').waitFor()
  assert.equal(await choose.locator('option').count(), 2)
  await choose.selectOption('0')
  await accept('Vorherige Seite')
  await dialog.getByText('Seite 1 von 2').waitFor()
  assert.equal(await choose.inputValue(), '')
  await choose.selectOption('1')
  await dialog.getByText('Keine Einträge', { exact: true }).waitFor()
  await choose.selectOption('0')
  await dialog.getByText('Teilbestand', { exact: true }).waitFor()
  await dialog.getByText('Älterer Stand', { exact: true }).waitFor()
  await dialog.getByText('1 Keyword von 42 insgesamt').waitFor()
  await p.screens('market-library')
  assert.equal(posted.length, 0)
  await accept('Messstand übernehmen')
  await page.waitForURL(/marketDoc=/)
  const catalog = page.getByRole('combobox', { name: 'Domain-Messstand', exact: true })
  await catalog
    .locator('option:checked')
    .filter({ hasText: 'Vom Betreiber bereitgestellt' })
    .waitFor({ state: 'attached' })
  await visible('Vom Betreiber bereitgestellt und ohne Zusatzkosten für diese Website gespeichert.')
  const id = await catalog.inputValue()
  assert.ok(id)
  assert.equal(posted.length, 1)
  assert.deepEqual(posted[0]?.selection.market, market)
  assert.equal(posted[0]?.selection.kind, 'domainSnapshot')
  assert.doesNotMatch(page.url(), /Marktarchiv|Steingarten|[a-f0-9]{64}/)
  await page.goto(base)
  await click('Domain-Daten abrufen')
  await choose.selectOption('0')
  await dialog.getByText('Bereits gespeichert', { exact: true }).waitFor()
  await accept('Gespeicherten Stand öffnen')
  await page.waitForURL(/marketDoc=/)
  await catalog
    .locator('option:checked')
    .filter({ hasText: 'Marktarchiv' })
    .waitFor({ state: 'attached' })
  assert.equal(await catalog.inputValue(), id)
  assert.equal(posted.length, 1)

  await page.goto(site.origin + '/#/backlinks?site=' + a + region)
  await click('Linkdaten abrufen')
  await choose.selectOption('0')
  await dialog.getByText('1 Link', { exact: true }).waitFor()
  await accept('Messstand übernehmen')
  await page.waitForURL(/\/backlinks\/analyses\/\d+/)
  await visible('1 von 1 Links')
  assert.equal(posted.length, 2)
  assert.equal(posted[1]?.selection.kind, 'marketLinks')
  assert.deepEqual(posted[1]?.selection.market, market)
  revoked = true
  const disabled = page.waitForResponse(docs(a) + 'market-offers')
  await page.reload()
  await disabled
  await visible('1 von 1 Links')
  assert.equal(await page.getByRole('button', { name: 'Linkdaten abrufen' }).count(), 0)
  assert.deepEqual(unseen, [])
  p.clean()
})

await test('a late receipt cannot switch the requested market and a reader opens the saved evidence without a source request', async () => {
  await using p = await product(undefined, undefined, undefined, { marketLibrary: [snapshot] })
  const { site, page, dialog, click, accept } = p
  const { a, reader } = site.fixture
  const base = site.origin + '/#/domains?site=' + a + region
  const endpoint = site.origin + '/api/v1/workspaces/' + a + '/documents/take-market'
  const committed = Promise.withResolvers<string>()
  const release = Promise.withResolvers<void>()
  let posts = 0
  await page.route(endpoint, async (route) => {
    posts++
    try {
      const response = await route.fetch({ maxRedirects: 0 })
      const saved = MarketReceipt.parse(await response.json())
      committed.resolve(saved.documentId)
      await release.promise
      await route.fulfill({ response })
    } catch (error) {
      committed.reject(error)
      throw error
    }
  })
  await page.goto(base)
  await switchLanguage(page, 'EN')
  await click('Get domain data')
  await dialog.getByRole('combobox', { name: 'Select a snapshot' }).selectOption('0')
  await dialog.getByText('Older snapshot', { exact: true }).waitFor()
  await dialog.getByText('Partial data', { exact: true }).waitFor()
  const issued = page.waitForRequest(endpoint)
  await accept('Save snapshot')
  await issued
  const id = await committed.promise
  const late = page.waitForResponse(endpoint)
  try {
    // Change the market in this document. Reloading would cancel the pending receipt.
    const desktop = new URL(base.replace('kwDevice=mobile', 'kwDevice=desktop'))
    await page.evaluate((hash) => {
      location.hash = hash
    }, desktop.hash)
    await dialog.waitFor({ state: 'hidden' })
    await click('Get domain data')
    await p.visible('No snapshots are available for this domain, market and period.')
  } finally {
    release.resolve()
  }
  await (await late).finished()
  await p.screens('market-library-empty')
  assert.match(page.url(), /kwDevice=desktop/)
  assert.doesNotMatch(page.url(), /marketDoc=/)
  assert.equal(posts, 1)
  await page.keyboard.press('Escape')
  await p.grant(reader.subject, {
    role: 'member',
    scope: 'site',
    level: 'read',
    billing: false,
    targets: [a],
  })
  const browser = p.context.browser()
  assert.ok(browser)
  const context = await browser.newContext({ serviceWorkers: 'block' })
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => context.close())
  await context.route(
    (url) => url.origin !== site.origin && !['blob:', 'data:'].includes(url.protocol),
    (route) => route.abort('blockedbyclient'),
  )
  const login = await context.request.post(site.origin + '/api/v1/login', {
    headers: { origin: site.origin },
    data: { email: 'reader@demo.example', password: site.password },
  })
  assert.equal(login.status(), 200)
  const read = await context.newPage()
  read.setDefaultTimeout(20_000)
  const calls: string[] = []
  read.on('request', (req) => {
    if (/\/documents\/(market-offers|take-market)$/.test(req.url())) calls.push(req.url())
  })
  await read.goto(base + '&marketDoc=' + id)
  const current = read.getByRole('combobox', { name: 'Domain-Messstand', exact: true })
  await current
    .locator('option:checked')
    .filter({ hasText: 'Vom Betreiber bereitgestellt' })
    .waitFor({ state: 'attached' })
  assert.equal(await current.inputValue(), id)
  assert.equal(await read.getByRole('button', { name: /Domain-Daten (abrufen|importieren)/ }).count(), 0)
  assert.deepEqual(calls, [])
  p.clean()
})

await test('same-day snapshots require a choice and retry only a missing receipt', async () => {
  await using p = await product(undefined, undefined, undefined, {
    marketLibrary: [
      snapshot,
      links,
      { ...links, date: day(2) },
      { ...links, market: { ...links.market, location: 'Graz' } },
    ],
  })
  const { site, page, dialog, click, accept } = p
  const { a } = site.fixture
  const posted: string[] = []
  await page.route(site.origin + '/api/v1/workspaces/' + a + '/documents/take-market', async (route) => {
    const { selection } = TakeMarket.parse(route.request().postDataJSON())
    posted.push(selection.kind)
    if (selection.kind === 'marketLinks') {
      assert.equal(selection.from, snapshot.date)
      assert.equal(selection.to, snapshot.date)
      assert.deepEqual(selection.market, market)
      if (posted.filter((x) => x === 'marketLinks').length === 1) return route.abort('failed')
    }
    return route.continue()
  })
  await page.goto(site.origin + '/#/domains?site=' + a + region)
  await click('Domain-Daten abrufen')
  const workspace = new URL(page.url()).pathname
  assert.ok(workspace.endsWith('/competitors'))
  await dialog.getByRole('combobox', { name: 'Messstand auswählen', exact: true }).selectOption('0')
  await accept('Passende Linkdaten suchen')
  const second = dialog.getByRole('combobox', { name: 'Zweiten Messstand auswählen' })
  await second.waitFor()
  assert.equal(await second.locator('option').count(), 2)
  assert.ok(await dialog.getByRole('button', { name: 'Auswahl übernehmen' }).isDisabled())
  await second.selectOption({ index: 1 })
  await dialog.getByText('0 gespeichert · 2 neu · 0 € Zusatzkosten').waitFor()
  await p.screens('market-bundle')
  assert.deepEqual(posted, [])
  await accept('Auswahl übernehmen')
  await dialog.getByText(/Mindestens eine Bestätigung fehlt/).waitFor()
  await dialog.getByText('1 gespeichert · 1 neu · 0 € Zusatzkosten').waitFor()
  await accept('Auswahl übernehmen')
  await page.waitForURL((url) => url.searchParams.has('linkDoc') && url.searchParams.has('marketDoc'))
  assert.deepEqual(posted.sort(), ['domainSnapshot', 'marketLinks', 'marketLinks'])
  const { pathname, searchParams: query } = new URL(page.url())
  assert.equal(pathname, workspace)
  assert.notEqual(query.get('marketDoc'), query.get('linkDoc'))
  assert.doesNotMatch(page.url(), /Marktarchiv|Linkarchiv|[a-f0-9]{64}/)
  p.clean()
})
