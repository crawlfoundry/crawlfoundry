import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { z } from 'zod'
import { OAuthStart } from '@crawlfoundry/contracts/google'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { Detail } from '@crawlfoundry/contracts/keywords'
import type { Note, Profile } from '@crawlfoundry/contracts/documents'
import { ConnectResult, PeriodResult, SourceState } from '@crawlfoundry/contracts/sources'
import { ReportSnapshot } from '@crawlfoundry/contracts/shared-reports'
import { WorkPackage, ActionList, SearchWorkPackage } from '@crawlfoundry/contracts/evidence'
import { addReading, importKeywords, importSite, policy, registerSite } from '@crawlfoundry/core'
import type { Transport } from '@crawlfoundry/core/providers'
import { processAudit } from '@crawlfoundry/core/worker'
import { openDatabase } from '@crawlfoundry/database'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { featureClient, ok } from '../features.ts'
import { googleFixture } from '../google.ts'
import { product } from './product.ts'
import { periodPicker } from './period.ts'

const domain = 'rosarium.example'
const origin = 'https://' + domain

// No provider traffic leaves this test. Use the existing synthetic OAuth account,
// with page/query pairs covering the same paths as the local HTML exports.
function searchFixture() {
  const { providers, calls } = googleFixture()
  const sample = { clicks: 19, query: 'rosen pflegen' }
  const send = providers.externalSend
  assert.ok(send)
  const externalSend: Transport = async (input) => {
    const data = (await send(input))
      .replaceAll('garten.example', domain)
      .replaceAll(origin + '/rosen', origin + '/rosen/')
    if (!input.url.endsWith('/searchAnalytics/query') || !input.body) return data
    const params = z
      .object({ endDate: z.string(), dimensions: z.array(z.string()), type: z.string() })
      .parse(JSON.parse(input.body))
    if (params.type !== 'web') return data
    const previous = params.endDate < '2026-11-15'
    const result = z
      .looseObject({
        rows: z.array(
          z.looseObject({
            keys: z.array(z.string()),
            clicks: z.number(),
            impressions: z.number(),
            position: z.number(),
          }),
        ),
      })
      .parse(JSON.parse(data))
    for (const row of result.rows)
      if (row.clicks === 19) {
        row.keys = row.keys.map((value) => (value === 'rosen pflegen' ? sample.query : value))
        row.clicks = previous ? 38 : sample.clicks
        row.ctr = row.clicks / row.impressions
      }
    if (params.dimensions.join(',') === 'query,page') {
      result.rows.push({
        keys: [sample.query, origin + '/rosen-schnitt/'],
        clicks: 1,
        impressions: 4,
        position: 8,
      })
      result.rows.push({
        keys: ['rosen pflanzen', origin + '/rosen-plan/'],
        clicks: previous ? 9 : 3,
        impressions: 30,
        position: 6,
      })
    }
    return JSON.stringify(result)
  }
  return { providers: { ...providers, externalSend }, calls, sample }
}

async function connectSearch(
  accountClient: Awaited<ReturnType<typeof featureClient>>,
  workspaceId: WorkspaceId,
) {
  const auth = OAuthStart.parse(
    await ok(
      await accountClient.call(
        'google/begin',
        { provider: 'gsc', label: 'Search Console', shared: false },
        workspaceId,
      ),
    ),
  )
  const state = new URL(auth.url).searchParams.get('state')
  assert.ok(state)
  const response = await accountClient.callback(new URLSearchParams({ state, code: 'fixture-gsc' }))
  assert.equal(response.status, 303)
  const account = new URLSearchParams(response.headers.get('location')?.split('?')[1]).get('google')
  const connected = ConnectResult.parse(
    await ok(
      await accountClient.call(
        'sources/connect',
        {
          request: randomUUID(),
          input: { login: { provider: 'gsc', account }, target: 'sc-domain:' + domain },
        },
        workspaceId,
      ),
    ),
  )
  assert.ok(connected.ok && connected.state.source?.snapshot?.kind === 'search')
  assert.equal(connected.state.source.snapshot.queryPages?.length, 3)
  return connected.state.source.snapshot
}

const html = (title: string, body: string) =>
  '<html lang="de"><head><title>' +
  title +
  '</title><meta name="description" content="' +
  title +
  ': Pflanzen im Garten"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main><h1>' +
  title +
  '</h1>' +
  body +
  '</main></body></html>'
const guide =
  '<h2>Frostschutz</h2>' +
  ('<p>' + 'Rosen brauchen Schutz vor Frost. '.repeat(12) + '</p>').repeat(3) +
  '<a href="/">Übersicht</a><nav><a href="/kontakt/">Kontakt</a>' +
  Array.from({ length: 18 }, (_, i) => '<a href="/auswahl-' + i + '/">Sortiment</a>').join('') +
  '<a href="/winter-rosen/">Winter</a></nav>'

await test('Google landing pages work before the first audit and keep paired rows separate from page totals', async () => {
  const { providers, calls } = searchFixture()
  await using p = await product(providers)
  const { page, site, visible, click, screens } = p
  const { owner, org, a } = site.fixture
  const { workspaceId } = await registerSite(site.db, owner, a, {
    domain,
    organizationId: org,
    confirmed: true,
  })
  const account = await featureClient(site, 'owner')
  const report = await connectSearch(account, workspaceId)
  const fetched = calls.length
  await page.goto(site.origin + '/#/content?site=' + workspaceId)
  const table = page.locator('.ct-landings tbody')
  const find = page.getByRole('searchbox', { name: 'Pfad suchen' })
  await table.getByRole('button', { name: '/rosen/', exact: true }).waitFor()
  assert.equal(await table.getByRole('row').count(), 3)
  assert.equal(await page.locator('.ct-example').count(), 0)
  await visible('Noch kein Audit für diese Website.')
  await screens('content-google-only')
  await click('Sprache wechseln · EN')
  await click('Dark theme')
  await visible('Google landing pages')
  await screens('content-google-en')
  await click('Light theme')
  await click('Change language · DE')
  await page.route(
    '**/workspaces/' + workspaceId + '/sources/googleSearch',
    async (route) => {
      const response = await route.fetch()
      const source = SourceState.parse(await response.json())
      await route.fulfill({ response, json: { ...source, workspaceId: site.fixture.b } })
    },
    { times: 1 },
  )
  await page.goto(page.url())
  const retry = page.locator('.ct-sources').getByRole('button', { name: 'Erneut versuchen' })
  await retry.waitFor()
  assert.equal(await table.count(), 0)
  assert.equal(await page.getByText('/rosen/').count(), 0)
  await retry.click()
  await table.getByRole('button', { name: '/rosen/', exact: true }).waitFor()
  await find.fill('/rosen-plan/')
  assert.equal(await table.getByRole('row').count(), 1)
  await visible('Nur Suchanfragen belegt')
  await table.getByRole('cell', { name: '–', exact: true }).first().waitFor()
  await table.getByRole('button', { name: '/rosen-plan/' }).press('Enter')
  await visible('Der Bericht der Search Console enthält für diese URL keine Gesamtwerte.')
  const pairs = page.locator('.ct-queries')
  await pairs.getByText('rosen pflanzen', { exact: true }).waitFor()
  await pairs.getByText('Vorzeitraum · 9').waitFor()
  assert.equal(await page.locator('.ct-path').count(), 0)
  assert.doesNotMatch(page.url(), /rosen|pflanzen/)
  await screens('content-unchecked')
  await click('Google-Zielseiten')
  await find.fill('')
  await page.locator('.ct-landings select').selectOption('drops')
  assert.equal(await table.getByRole('row').count(), 1)
  await page.locator('.ct-landings select').selectOption('overlap')
  assert.equal(await table.getByRole('row').count(), 2)
  await click('/rosen/')
  await click('Seiten vergleichen · rosen pflegen')
  assert.equal(await p.dialog.getByRole('article').count(), 2)
  assert.equal(await p.dialog.getByRole('button', { name: '/rosen-schnitt/' }).count(), 0)
  await page.keyboard.press('Escape')
  await click('Google-Zielseiten')
  await page.locator('.ct-landings select').selectOption('all')
  await click('/rosen-plan/')
  const result = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && response.url().endsWith('/work-packages/search'),
  )
  await pairs.getByRole('button', { name: 'Suchchance einplanen' }).click()
  const response = await result
  const work = SearchWorkPackage.parse(await response.json())
  assert.equal(work.before.state, 'retained')
  assert.equal(work.before.snapshot.url, origin + '/rosen-plan/')
  assert.equal(work.before.snapshot.query, 'rosen pflanzen')
  assert.equal(work.before.snapshot.values.clicks, 3)
  assert.equal(work.before.snapshot.previous?.values.clicks, 9)
  assert.deepEqual(work.before.snapshot.period, report.current.period)
  assert.doesNotMatch(response.request().postData() ?? '', /rosen|pflanzen/)
  await page.waitForURL((url) => /\/actions\/packages\/\d+$/.test(url.pathname))
  assert.equal(calls.length, fetched)
  p.clean()
})

await test('content links observed HTML, query and page evidence and saved rankings without contacting a website', async () => {
  const { providers, calls, sample } = searchFixture()
  await using p = await product(providers)
  const { page, site, visible, click, screens, dialog } = p
  const { owner, org, a } = site.fixture
  const { workspaceId } = await registerSite(site.db, owner, a, {
    domain,
    organizationId: org,
    confirmed: true,
  })
  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  try {
    for (const current of [false, true]) {
      const { operationId } = await importSite(site.db, owner, workspaceId, randomUUID(), {
        mode: 'export',
        pageLimit: 25,
        files: [
          {
            path: '/',
            html: html(
              'Gärtnerei',
              '<a href="/rosen/">Rosen pflegen</a><a href="/rosen-schnitt/">Rosen schneiden</a>',
            ),
          },
          {
            path: '/rosen/',
            html: current
              ? html('Rosen im Winter', guide)
              : '<html lang="de"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Blüten im Winter</title><h1>Blumen</h1></html>',
          },
          {
            path: '/rosen-schnitt/',
            html: html('Rosen richtig schneiden', '<p>Werkzeuge vorbereiten.</p>'),
          },
          { path: '/winter-rosen/', html: html('Rosen im Wintergarten', 'Weitere Informationen') },
          { path: '/wintergarten/', html: html('Rosen für den Balkon', 'Schutz vor Frost') },
          { path: '/kontakt/', html: '<html lang="de"><h1>Kontakt</h1></html>' },
          ...Array.from({ length: 18 }, (_, i) => ({
            path: '/auswahl-' + i + '/',
            html: html('Sortiment ' + i, '<p>Aktuelle Angebote.</p>'),
          })),
        ],
      })
      await processAudit(worker, sampleSource, operationId, () => Date.now() - (current ? 0 : 86400000))
    }
  } finally {
    await worker.close()
  }
  const saved = await importKeywords(site.db, owner, workspaceId, {
    market: 'DE',
    language: 'de',
    device: 'desktop',
    engine: 'google',
    location: null,
    source: 'manual',
    list: null,
    tracked: true,
    maximumCents: 0,
    entries: [
      { phrase: 'Rosen im Winter pflegen', topic: null },
      { phrase: 'Rosen schneiden', topic: null },
    ],
  })
  const [id, other] = saved.ids
  assert.ok(id && other)
  for (const [keyword, path] of [
    [id, '/rosen/'],
    [other, '/rosen-schnitt/'],
  ] as const) {
    const target = origin + path
    const host = 'https://shop.' + domain + '/angebot/'
    for (const latest of [false, true]) {
      const urls = latest ? [host, target] : [target, host]
      await addReading(site.db, owner, workspaceId, {
        id: keyword,
        reading: {
          kind: 'serp',
          source: 'manual',
          costCents: 0,
          observedAt: Date.now() - (latest ? 60000 : 86400000),
          value: {
            depth: 2,
            results: urls.map((url, i) => ({
              url,
              title: url === host ? 'Wie schütze ich Rosen vor Frost?' : null,
              absolute: i + 1,
              organic: i + 1,
            })),
          },
        },
      })
    }
  }

  const accountClient = await featureClient(site, 'owner')
  const saveKnowledge = async (title: string, body: Profile | Note) =>
    ok(
      await accountClient.call(
        'documents/save',
        {
          title,
          body,
          id: randomUUID(),
          version: null,
          maximumCents: 0,
        },
        workspaceId,
      ),
    )
  await saveKnowledge('Garten', {
    kind: 'profile',
    brand: 'Rosarium',
    audience: 'Gärtner am Niederrhein',
    offer: 'Winterfeste Rosen',
    tone: null,
  })
  const note: Note = {
    kind: 'note',
    chamber: 'client',
    category: 'fact',
    origin: origin + '/rosen/',
    tags: [],
    content: 'Nicht in der Seitenansicht lesen',
    reviewed: true,
  }
  await saveKnowledge('Frostschutz im Garten', note)
  await saveKnowledge('Alter Hinweis', { ...note, validUntil: '2000-12-31' })
  await saveKnowledge('Anderer Betrieb', { ...note, chamber: 'competitor' })
  await saveKnowledge('Entwurf', { ...note, reviewed: false })
  await saveKnowledge('Ähnliche URL', { ...note, origin: '/rosen' })
  const noteReads: string[] = []
  page.on('request', (req) => {
    if (req.url().includes('/documents/note/')) noteReads.push(req.url())
  })
  const connected = await connectSearch(accountClient, workspaceId)
  const history = (await accountClient.dashboard()).sites.find((row) => row.workspaceId === workspaceId)
    ?.indicators?.search?.history
  assert.ok(history?.canRefresh)
  // Saved periods end yesterday. Google delivered the same 178 days in each window.
  const currentWindow = { from: '2026-05-22', to: '2026-11-17' }
  const previousWindow = { from: '2025-11-23', to: '2026-05-21' }
  const periods = [
    [7, 7],
    [90, 13],
    [365, 15],
    [480, 16],
    [180, 14],
  ] as const
  for (const [span, clicks] of periods) {
    sample.query = 'rosen ' + span
    sample.clicks = clicks
    const stored = PeriodResult.parse(
      await ok(
        await accountClient.call(
          'sources/period',
          {
            feature: 'googleSearch',
            key: history.key,
            span,
            refresh: true,
          },
          workspaceId,
        ),
      ),
    )
    assert.equal(stored.issue, null)
    assert.ok(stored.series?.kind === 'search')
    assert.equal(stored.series.breakdown?.groups.page?.[0]?.clicks, clicks)
    if (span === 180) {
      assert.deepEqual(stored.series.current.period, currentWindow)
      assert.deepEqual(stored.series.previous?.period, previousWindow)
      assert.equal(stored.series.current.availableTo, '2026-11-15')
      assert.equal(stored.series.previous?.availableTo, '2026-05-19')
    }
  }
  const fetched = calls.length
  const inventory = site.origin + '/#/content?site=' + workspaceId
  await page.goto(inventory)
  await visible('URL prüfen')
  const table = page.locator('.ct-inventory tbody')
  await table.getByRole('button', { name: '/kontakt/' }).waitFor()
  assert.equal(await table.getByRole('row').count(), 20)
  const period = periodPicker(page)
  await period.choose(180)
  await click('Google-Zielseiten')
  const landingPages = page.locator('.ct-landings')
  await landingPages.getByText('Rosen im Winter', { exact: true }).waitFor()
  await landingPages.locator('select').selectOption('missing')
  await landingPages.getByRole('button', { name: '/rosen-plan/' }).waitFor()
  assert.equal(await landingPages.locator('tbody tr').count(), 1)
  await landingPages.locator('select').selectOption('all')
  await click('/rosen/')
  await page.locator('.ct-queries').getByText('rosen 180', { exact: true }).waitFor()
  await click('Zum Content-Inventar')
  await landingPages.getByText('Rosen im Winter', { exact: true }).waitFor()
  await click('Geprüfte Seiten')
  assert.equal(await period.selected(), 180)
  await click('Weiter')
  const openPerformance = table.getByRole('button', {
    name: 'Suchleistung · /rosen/ · Klicks 14',
    exact: true,
  })
  await openPerformance.waitFor()
  await screens('content-inventory-period')
  await page.setViewportSize({ width: 375, height: 900 })
  await openPerformance.press('Enter')
  await page.locator('.ct-queries').getByText('rosen 180', { exact: true }).waitFor()
  await click('Zum Content-Inventar')
  await openPerformance.waitFor()
  assert.equal(await period.selected(), 180)
  await page.setViewportSize({ width: 1440, height: 940 })
  await period.choose(30)
  await click('Zurück')
  await table.getByRole('button', { name: '/kontakt/' }).waitFor()
  await click('Text prüfen')
  await dialog
    .getByLabel('Seitentext')
    .fill('Ernteplus von 25 Prozent.\n\n[Quelle](https://elsewhere.example/) mit weiteren Daten.')
  await click('Bewertung anzeigen')
  await dialog.getByText('1 von 1 Kriterium erfüllt').waitFor()
  await dialog.getByText('Im Absatz 1').waitFor()
  await dialog.getByText('Messwerte anzeigen').click()
  await dialog.getByText('Absätze unter 100 Wörtern').waitFor()
  await screens('content-text')
  await page.keyboard.press('Escape')
  assert.doesNotMatch(
    await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
    /Ernteplus/,
  )
  await click('URL prüfen')
  const find = dialog.getByRole('searchbox')
  await find.fill('https://elsewhere.example/rosen/')
  await visible('0 Treffer')
  await find.fill(origin + '/rosen/')
  await visible('1 Treffer')
  await screens('content-finder')
  await find.press('Enter')
  await visible('Zusammenlegung prüfen')
  await visible('2 von 2 Kriterien erfüllt')
  await visible('Wörter je Absatz · 60')
  await visible('100 / 100')
  await screens('content-assessment')
  await click('Mit Website-Wissen abgleichen')
  await dialog.getByText('Gärtner am Niederrhein').waitFor()
  await dialog.getByText('Frostschutz im Garten').waitFor()
  assert.doesNotMatch(
    await dialog.innerText(),
    /Alter Hinweis|Anderer Betrieb|Entwurf|Ähnliche URL|Nicht in der Seitenansicht/,
  )
  assert.deepEqual(noteReads, [])
  await screens('content-knowledge')
  await page.keyboard.press('Escape')
  const review = page.url()
  await click('Suchanfrage · rosen pflegen')
  await visible('rosen pflegen')
  await visible('Rosen im Winter pflegen')
  const queries = page.locator('.ct-queries')
  await queries.getByText('/rosen-schnitt/').waitFor()
  await queries.getByText('Vorzeitraum · 38').waitFor()
  const ranks = page.locator('.ct-rankings')
  assert.equal(await ranks.getByText('Rosen schneiden').count(), 0)
  assert.match(await ranks.locator('tbody').innerText(), /2\s+Vorher · 1/)
  await ranks.getByText(/1 von 1 Platzierung\./).waitFor()
  await screens('content-performance')
  await click('Suchergebnisse vergleichen · Rosen im Winter pflegen')
  // The hit shows host and path, the link carries the full competitor address.
  const competitor = dialog.getByRole('link', { name: 'shop.rosarium.example/angebot/', exact: true })
  await competitor.waitFor()
  assert.equal(await competitor.getAttribute('href'), 'https://shop.rosarium.example/angebot/')
  await dialog.getByText(/Diese Seite steht auf Platz 2/).waitFor()
  await dialog.getByText(/Der Suchbegriff steht nicht wörtlich/).waitFor()
  await dialog.getByText(/Position 1 · Wie schütze ich Rosen vor Frost/).waitFor()
  await screens('content-serp')
  await dialog.getByRole('button', { name: 'Mit Website-Wissen abgleichen' }).click()
  await dialog.getByText('Frostschutz im Garten').waitFor()
  assert.deepEqual(noteReads, [])
  await page.keyboard.press('Escape')
  // A different observation for the same keyword must not validate the open page.
  await page.route(
    '**/workspaces/' + workspaceId + '/keywords/' + id,
    async (route) => {
      const response = await route.fetch()
      const detail = Detail.parse(await response.json())
      assert.ok(detail.results)
      detail.results.observedAt -= 60000
      await route.fulfill({ response, json: detail })
    },
    { times: 1 },
  )
  await click('Suchergebnisse vergleichen · Rosen im Winter pflegen')
  await dialog.getByText(/Die gespeicherten Suchergebnisse passen nicht mehr/).waitFor()
  assert.equal(await dialog.getByRole('table').count(), 0)
  await page.keyboard.press('Escape')
  await click('Suchergebnisse vergleichen')
  const term = dialog.getByRole('textbox', { name: 'Keyword' })
  assert.equal(await term.inputValue(), 'rosen pflegen')
  await dialog.getByRole('combobox', { name: 'Suchmarkt', exact: true }).selectOption('DE')
  await dialog.getByRole('combobox', { name: 'Suchsprache', exact: true }).selectOption('de')
  await screens('content-serp-selection')
  await click('Gespeicherte Treffer prüfen')
  await dialog.getByText(/Für diese Auswahl sind im Zeitraum keine Suchergebnisse/).waitFor()
  await click('Auswahl ändern')
  await term.fill('Rosen schneiden')
  await click('Gespeicherte Treffer prüfen')
  await dialog.getByText(/Diese URL ist unter den ersten 2/).waitFor()
  const own = dialog.getByRole('link', { name: new URL(origin).host + '/rosen-schnitt/', exact: true })
  await own.waitFor()
  assert.equal(await own.getAttribute('href'), origin + '/rosen-schnitt/')
  await screens('content-serp-market')
  await page.keyboard.press('Escape')
  await click('Seiten vergleichen · rosen pflegen')
  await dialog.getByText('Rosen richtig schneiden', { exact: true }).waitFor()
  assert.equal(await dialog.getByRole('article').count(), 2)
  await screens('content-query')
  await page.keyboard.press('Escape')
  const performance = page.url()
  assert.equal(await period.selected(), 30)
  assert.equal(await page.getByRole('group', { name: /^Zeitraum/ }).count(), 1)
  const clicks = page.locator('.ct-path .ct-stats > div').last().locator('strong')
  for (const [span, count] of periods) {
    await period.choose(span)
    await queries.getByText('rosen ' + span, { exact: true }).waitFor()
    assert.equal(await clicks.innerText(), String(count))
    assert.equal(await queries.getByText('rosen pflegen', { exact: true }).count(), 0)
    assert.equal(
      await queries.getByText('Vorzeitraum · 38', { exact: true }).count(),
      span < 365 ? 1 : 0,
    )
    // 480 days up to the last final day stay inside Google's 16 months: nothing is cut.
    if (span === 480) {
      assert.equal(await page.getByText(/Messwerte sind erst ab dem/).count(), 0)
      assert.equal(await page.getByText('Zusammenlegung prüfen').count(), 0)
      assert.equal(await page.getByRole('button', { name: 'Suchchance einplanen' }).count(), 0)
    }
  }
  assert.equal(calls.length, fetched)
  const halfYear = page.url()
  const endpoint = site.origin + '/api/v1/workspaces/' + workspaceId + '/sources/period'
  await page.route(
    endpoint,
    async (route) => {
      const response = await route.fetch()
      const saved = PeriodResult.parse(await response.json())
      await route.fulfill({ response, json: { ...saved, stale: true } })
    },
    { times: 1 },
  )
  await period.choose(7)
  await page.getByText(/Die gespeicherten Suchdaten sind nicht aktuell/).waitFor()
  assert.equal(await clicks.innerText(), '7')
  assert.equal(await queries.getByText('Vorzeitraum · 38', { exact: true }).count(), 0)
  assert.equal(await page.getByText('Zusammenlegung prüfen').count(), 0)
  assert.equal(await page.getByRole('button', { name: 'Suchchance einplanen' }).count(), 0)
  await page.route(endpoint, (route) => route.abort(), { times: 1 })
  await period.choose(180)
  const retry = page.locator('.ct-sources').getByRole('button', { name: 'Erneut versuchen' })
  await retry.waitFor()
  assert.equal(await queries.count(), 0)
  assert.equal(await clicks.innerText(), '–')
  await retry.press('Enter')
  await queries.getByText('rosen 180', { exact: true }).waitFor()
  assert.equal(calls.length, fetched)
  await page.reload()
  await queries.getByText('rosen 180', { exact: true }).waitFor()
  await page.locator('.ct-source-info summary').click()
  await page
    .locator('.ct-source-info')
    .getByText(/Tageswerte für 1 von 180 Tagen/)
    .waitFor()
  await click('Seiten vergleichen · rosen 180')
  await dialog.getByText('Rosen richtig schneiden', { exact: true }).waitFor()
  assert.equal(await dialog.getByRole('combobox').count(), 0)
  await page.keyboard.press('Escape')
  await click('Bewertung')
  await click('Belege im Site Audit')
  await page.locator('.tabs').getByRole('button', { name: 'Übersicht', exact: true }).click()
  // The page figures show the clicks of the chosen period.
  await page.getByRole('button', { name: '14 Klicks', exact: true }).waitFor()
  assert.equal(await period.selected(), 180)
  const audit = new URLSearchParams(page.url().split('?')[1])
  await period.choose(7)
  await page.getByRole('button', { name: '7 Klicks', exact: true }).waitFor()
  const current = new URLSearchParams(page.url().split('?')[1])
  assert.equal(current.get('report'), audit.get('report'))
  assert.equal(current.get('url'), audit.get('url'))
  await page.goto(halfYear)
  await click('In der Keyword-Recherche öffnen · rosen 180')
  // The research starts from the phrase and keeps it out of the address.
  assert.equal(await page.getByRole('combobox', { name: 'Suchbegriff' }).inputValue(), 'rosen 180')
  assert.doesNotMatch(page.url(), /rosen|Winter/i)
  await page.goto(performance)
  await queries.getByText('/rosen-schnitt/').waitFor()
  await click('Sprache wechseln · EN')
  await click('Dark theme')
  await visible('Search performance')
  await visible('Consider merging')
  await ranks.getByText(/Showing 1 of 1 position\./).waitFor()
  await screens('content-performance-en')
  await click('Light theme')
  await click('Change language · DE')
  await click('Interne Links')
  await click('Linkziele abgleichen')
  await visible('Rosen richtig schneiden')
  assert.equal(await page.getByText('Rosen im Wintergarten', { exact: true }).count(), 0)
  await visible('Übersicht')
  await screens('content-links')
  await click('/rosen-schnitt/')
  await page.getByRole('heading', { name: '/rosen-schnitt/' }).waitFor()
  await page.goto(inventory)
  await click('URL prüfen')
  await find.fill('/wintergarten/')
  await find.press('Enter')
  await page.getByRole('heading', { name: '/wintergarten/' }).waitFor()
  await click('Interne Links')
  const suggestions = page.getByRole('table', { name: 'Mögliche verlinkende Seiten' })
  await suggestions.getByRole('button', { name: '/rosen/', exact: true }).waitFor()
  await suggestions.getByText('Rosen für den Balkon', { exact: true }).first().waitFor()
  await screens('content-link-sources')
  await page.goto(review)
  await click('Verlauf')
  await visible('Blüten im Winter')
  await visible('Behobene Befunde · Meta-Beschreibung fehlt, Keine Links auf andere Seiten')
  await screens('content-comparison')
  await page.setViewportSize({ width: 375, height: 900 })
  const widths = await page
    .locator('.ct-compare th')
    .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().width))
  assert.ok(widths.length === 3 && widths.every((width) => width >= 90))
  await page.setViewportSize({ width: 1440, height: 940 })
  await click('Frühere Bewertung')
  await visible('Zum neuesten Prüflauf')
  await visible('6 von 7 Prüfungen ohne Befund')
  await visible(
    'Die Suchdaten zeigen den zuletzt gespeicherten Stand und fließen nicht in die frühere Empfehlung ein.',
  )
  await click('Zum neuesten Prüflauf')
  await click('/kontakt/')
  const created = page.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().endsWith('/work-packages'),
  )
  await page.getByRole('button', { name: /Arbeitspaket anlegen · Seitentitel fehlt/ }).click()
  const task = WorkPackage.parse(await (await created).json())
  assert.equal(task.before.state, 'retained')
  assert.equal(task.before.snapshot?.path, '/kontakt/')
  await visible('Manuell umgesetzt')
  await click('Manuell umgesetzt')
  await visible('Nachprüfung starten')
  // Put the decision in the saved reporting period. Neither the system date
  // nor the original evidence is changed by the historical chart fixture.
  const decidedAt = Date.parse(connected.current.period.from + 'T15:00:00Z')
  await page.route('**/workspaces/' + workspaceId + '/work-packages', async (route) => {
    const response = await route.fetch()
    const list = ActionList.parse(await response.json())
    const applied = list.packages.find((row) => row.packageId === task.packageId)
    assert.ok(applied && applied.decision === 'applied')
    applied.decidedAt = decidedAt
    await route.fulfill({ response, json: list })
  })
  await page.goto(site.origin + '/#/action?site=' + workspaceId + '&action=wirkung')
  const chart = page.locator('.monitor-plot')
  await chart.locator('svg .monitor-event').waitFor()
  // The current total covers exactly 28 delivered days. The earlier series has a gap.
  const tiles = page.locator('.ac-tiles')
  assert.equal(
    await tiles
      .getByRole('button', { name: /Klicks/ })
      .locator('strong')
      .innerText(),
    '19',
  )
  assert.equal(await tiles.locator('.ac-kpi-note b').count(), 0)
  assert.equal(await chart.locator('svg .monitor-event').count(), 1)
  const slider = chart.getByRole('slider')
  await slider.press('Home')
  await chart.getByRole('tooltip').getByText('Als umgesetzt markiert · 1', { exact: true }).waitFor()
  assert.match((await slider.getAttribute('aria-valuetext')) ?? '', /Als umgesetzt markiert · 1/)
  await chart.locator('.monitor-days summary').click()
  await chart
    .locator('.monitor-days tbody')
    .getByText('Als umgesetzt markiert · 1', { exact: true })
    .waitFor()
  await chart.locator('.monitor-days tbody .col-previous').filter({ hasText: /^38$/ }).waitFor()
  await screens('impact-markers')
  await page.setViewportSize({ width: 375, height: 900 })
  const columns = await chart
    .locator('.monitor-days th')
    .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().width))
  assert.ok(columns.length === 3 && columns.every((width) => width >= 80))
  await page.setViewportSize({ width: 1440, height: 940 })
  await click('Alle vier')
  assert.equal(await page.locator('.ac-tiles .ac-tile').count(), 4)
  assert.equal(await chart.count(), 0)
  await click('Eine groß')
  await page
    .locator('.ac-tiles')
    .getByRole('button', { name: /Ø Position/ })
    .click()
  await chart.getByRole('slider', { name: /Ø Position/ }).press('Home')
  await chart.getByRole('tooltip').getByText('Als umgesetzt markiert · 1', { exact: true }).waitFor()
  // The report covers complete UTC days up to yesterday, independent of Google's fixture clock.
  await page.route('**/workspaces/' + workspaceId + '/report-builder/readings', async (route) => {
    const response = await route.fetch()
    const snapshot = ReportSnapshot.parse(await response.json())
    const applied = snapshot.readings.work?.find((row) => row.packageId === task.packageId)
    assert.ok(applied && applied.decision === 'applied')
    applied.decidedAt = Date.now() - 86400000
    await route.fulfill({ response, json: snapshot })
  })
  await page.goto(site.origin + '/#/berichte?site=' + workspaceId + '&entry=new')
  const work = page.getByRole('checkbox', { name: 'Erledigte Arbeiten' })
  await work.waitFor()
  assert.equal(await work.isChecked(), false)
  const article = page.getByRole('main').getByRole('article')
  assert.equal(await article.getByText('Erledigte Arbeiten').count(), 0)
  await work.check()
  await article.getByText('Als umgesetzt markiert', { exact: true }).waitFor()
  await page.getByLabel('Titel des Berichts').fill('Ergebnisse der Website-Prüfung')
  await click('Entwurf speichern')
  await visible('Entwurf bearbeiten')
  await page.reload()
  await article.getByText('Als umgesetzt markiert', { exact: true }).waitFor()
  assert.doesNotMatch(
    await article.innerText(),
    /\/kontakt\/|Nachgeprüft|Behebung bestätigt|title_missing/,
  )
  await screens('reports-work')
  await page.unroute('**/workspaces/' + workspaceId + '/work-packages')
  await page.unroute('**/workspaces/' + workspaceId + '/report-builder/readings')
  for (const [section, query] of [
    ['.ct-queries', 'rosen 180'],
    ['.ct-empty', null],
  ] as const) {
    await page.goto(halfYear)
    await queries.getByText('rosen 180', { exact: true }).waitFor()
    const result = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' && response.url().endsWith('/work-packages/search'),
    )
    await page.locator(section).getByRole('button', { name: 'Suchchance einplanen' }).click()
    const response = await result
    assert.doesNotMatch(response.request().postData() ?? '', /rosen|example/)
    const work = SearchWorkPackage.parse(await response.json())
    assert.equal(work.workspaceId, workspaceId)
    assert.equal(work.before.state, 'retained')
    assert.equal(work.before.snapshot.url, origin + '/rosen/')
    assert.equal(work.before.snapshot.query, query)
    assert.equal(work.before.snapshot.span, 180)
    assert.deepEqual(work.before.snapshot.period, currentWindow)
    assert.deepEqual(work.before.snapshot.previous?.period, previousWindow)
    assert.equal(work.before.snapshot.values.clicks, 14)
    assert.equal(work.before.snapshot.previous?.values.clicks, 38)
    await page.waitForURL((url) => /\/actions\/packages\/\d+$/.test(url.pathname))
  }
  assert.equal(calls.length, fetched)
  p.clean()
})
