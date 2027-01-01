import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { z } from 'zod'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { Note, Profile } from '@crawlfoundry/contracts/documents'
import { PeriodResult, SourceState } from '@crawlfoundry/contracts/sources'
import { ReportSnapshot } from '@crawlfoundry/contracts/shared-reports'
import { WorkPackage, ActionList, SearchWorkPackage } from '@crawlfoundry/contracts/evidence'
import {
  addReading,
  decidePackage,
  importKeywords,
  importSite,
  policy,
  registerSite,
} from '@crawlfoundry/core'
import type { Transport } from '@crawlfoundry/core/providers'
import { processAudit } from '@crawlfoundry/core/worker'
import { openDatabase } from '@crawlfoundry/database'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { featureClient, ok } from '../features.ts'
import { googleFixture } from '../google.ts'
import { compareOpened } from './content-comparison-fixture.ts'
import { connectSearch } from './content-site.ts'
import { product } from './product.ts'
import { periodPicker } from './period.ts'
import { switchLanguage, switchTheme } from './language.ts'
import { back } from './shell.ts'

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
      .object({
        endDate: z.string(),
        dimensions: z.array(z.string()),
        type: z.string(),
        scope: z.string().optional(),
      })
      .parse(JSON.parse(input.body))
    if (params.type !== 'web' || params.scope === 'generativeAi') return data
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
  ['Rosen', 'Stauden', 'Gräser']
    .map(
      (plant) => '<p>' + `Die ${plant} brauchen in der Zeit Schutz vor dem Frost. `.repeat(6) + '</p>',
    )
    .join('') +
  '<a href="/">Übersicht</a><nav><a href="/kontakt/">Kontakt</a>' +
  Array.from({ length: 18 }, (_, i) => '<a href="/auswahl-' + i + '/">Sortiment</a>').join('') +
  '<a href="/winter-rosen/">Winter</a></nav>'

await test('Google landing pages work before the first audit and keep paired rows separate from page totals', async () => {
  const { providers, calls } = searchFixture()
  await using p = await product(providers)
  const { page, site, visible, screens } = p
  const { owner, org, a } = site.fixture
  const { workspaceId } = await registerSite(site.db, owner, a, {
    domain,
    organizationId: org,
    confirmed: true,
  })
  const account = await featureClient(site, 'owner')
  const report = await connectSearch(account, workspaceId, domain)
  assert.equal(report.queryPages?.length, 3)
  const fetched = calls.length
  await page.goto(site.origin + '/#/content?site=' + workspaceId)
  const list = page.getByRole('table', { name: 'Chancen', exact: true })
  const row = (path: string) =>
    list.getByRole('row').filter({ has: page.getByText(path, { exact: true }) })
  const find = page.getByLabel('Seiten durchsuchen')
  const detail = page.getByRole('region', { name: 'Ausgewählte Seite', exact: true })
  await row('/rosen/').waitFor()
  assert.equal(await list.locator('tbody').getByRole('row').count(), 3)
  // The figures of Google are there, but nothing pretends to know the text.
  await visible('Noch ohne Bewertung.')
  assert.equal(await list.locator('.cx-print').count(), 0)
  assert.equal(await page.getByRole('group', { name: 'Darstellung' }).count(), 0)
  await screens('content-google-only')
  await switchLanguage(page, 'EN')
  await switchTheme(page, 'dark')
  await visible('Not scored yet.')
  await screens('content-google-en')
  await switchTheme(page, 'light')
  await switchLanguage(page, 'DE')
  // An answer for another website is never shown.
  const wrong = '**/workspaces/' + workspaceId + '/sources/googleSearch'
  await page.route(wrong, async (route) => {
    const response = await route.fetch()
    const source = SourceState.parse(await response.json())
    await route.fulfill({ response, json: { ...source, workspaceId: site.fixture.b } })
  })
  await page.goto(page.url())
  await row('/rosen/').getByRole('button').first().click()
  const retry = detail.getByRole('button', { name: 'Erneut versuchen' })
  await retry.waitFor()
  assert.equal(await detail.getByText('rosen pflegen').count(), 0)
  await page.unroute(wrong)
  await retry.click()
  await detail.getByText('„rosen pflegen“', { exact: true }).waitFor()
  await detail.getByRole('button', { name: 'Schließen', exact: true }).click()
  // This page only has queries. Its missing totals say so instead of a zero.
  await find.fill('/rosen-plan/')
  await row('/rosen/').waitFor({ state: 'detached' })
  assert.equal(await list.locator('tbody').getByRole('row').count(), 1)
  await row('/rosen-plan/').getByRole('button').first().press('Enter')
  await detail.getByText('„rosen pflanzen“', { exact: true }).waitFor()
  assert.equal(await detail.locator('dl').getByText('–', { exact: true }).count(), 4)
  assert.equal(await detail.getByRole('button', { name: 'Suchchance einplanen' }).count(), 0)
  assert.doesNotMatch(page.url(), /rosen|pflanzen/)
  await screens('content-unchecked')
  await find.fill('')
  await row('/rosen/').getByRole('button').first().click()
  await detail.getByText('„rosen pflegen“', { exact: true }).waitFor()
  const result = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && response.url().endsWith('/work-packages/search'),
  )
  await detail.getByRole('button', { name: 'Suchchance einplanen' }).click()
  const response = await result
  const work = SearchWorkPackage.parse(await response.json())
  assert.equal(work.before.state, 'retained')
  assert.equal(work.before.snapshot.url, origin + '/rosen/')
  assert.equal(work.before.snapshot.query, null)
  assert.equal(work.before.snapshot.values.clicks, 19)
  assert.equal(work.before.snapshot.previous?.values.clicks, 38)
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
  const connected = await connectSearch(accountClient, workspaceId, domain)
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
  await click('Alle Seiten')
  const list = page.getByRole('table', { name: 'Chancen', exact: true })
  const row = (path: string) =>
    list.getByRole('row').filter({ has: page.getByText(path, { exact: true }) })
  const detail = page.getByRole('region', { name: 'Ausgewählte Seite', exact: true })
  const tab = (name: string) => page.locator('main .tabs').getByRole('link', { name, exact: true })
  const find = page.getByLabel('Seiten durchsuchen')
  await row('/rosen/').waitFor()
  await screens('content-inventory-period')
  // The strongest reason of a page counts: this one lost clicks and shares its search as well.
  await page.getByRole('button', { name: /^Verliert Klicks/ }).click()
  await row('/kontakt/').waitFor({ state: 'detached' })
  await row('/rosen/').waitFor()
  await click('Alle Seiten')
  await row('/rosen/').waitFor()

  await click('Text prüfen')
  await page
    .getByLabel('Text oder Adresse deiner Seite')
    .fill('Ernteplus von 25 Prozent.\n\n[Quelle](https://elsewhere.example/) mit weiteren Daten.')
  await click('Vergleichen')
  await click('Aufbau 1 von 1')
  await visible('1 von 1 Kriterium erfüllt')
  await visible('Zahlen ohne Markdown-Link')
  await page.getByRole('button', { name: 'Absatz 1', exact: true }).waitFor()
  await visible('Absätze unter 100 Wörtern')
  await screens('content-text')
  await back(page, 'Content')
  assert.doesNotMatch(
    await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
    /Ernteplus/,
  )

  await find.fill('https://elsewhere.example/rosen/')
  await visible('Nichts gefunden')
  await find.fill(origin + '/rosen/')
  await row('/rosen/').waitFor()
  assert.equal(await list.locator('tbody').getByRole('row').count(), 1)
  assert.doesNotMatch(page.url(), /rosen/)
  await row('/rosen/').getByRole('button').first().press('Enter')
  await detail.getByRole('button', { name: 'Seite öffnen', exact: true }).click()
  const parts = page.getByRole('group', { name: 'Teile der Bewertung' })
  const part = (name: string) => parts.getByRole('button', { name: new RegExp(name + '$') }).click()
  await parts.waitFor()
  const address = page.url()
  await part('Lesbarkeit')
  await visible('Absätze im Schnitt')
  await visible('60 Wörter')
  await screens('content-assessment')
  await part('Belege')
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

  // The clicks per week of this one page were not stored yet. They were read once.
  const once = calls.length
  assert.ok(once > fetched)
  await tab('Suchanfragen').click()
  const queries = page.getByRole('table', { name: 'Suchanfrage und Seite', exact: true })
  const query = (name: string) => queries.getByRole('row').filter({ hasText: name })
  const chosen = page.getByRole('region', { name: 'Ausgewählte Suchanfrage', exact: true })
  const period = periodPicker(page)
  await query('rosen pflegen').getByText('Auch /rosen-schnitt/ erscheint').waitFor()
  await query('rosen pflegen').getByTitle('Davor 38 Klicks').waitFor()
  const places = (name: string) =>
    page.locator('main .panel').filter({ has: page.getByRole('heading', { name, exact: true }) })
  const ranks = places('Gemessene Positionen')
  await ranks.getByText('Rosen im Winter pflegen', { exact: true }).waitFor()
  assert.equal(await ranks.getByText('Rosen schneiden').count(), 0)
  await ranks.getByTitle('Davor Position 1').waitFor()
  await ranks.getByText(/1 von 1 Platzierung\./).waitFor()
  await screens('content-performance')
  const performance = page.url()
  assert.equal(await period.selected(), 30)
  assert.equal(await page.getByRole('group', { name: /^Zeitraum/ }).count(), 1)

  // Which page Google shows for the search, beside the table, with the way to the other one.
  await query('rosen pflegen').click()
  await chosen.getByText('Rosen richtig schneiden').waitFor()
  assert.equal(await chosen.getByRole('listitem').count(), 2)
  await screens('content-query')
  await chosen.getByRole('button', { name: '/rosen-schnitt/', exact: true }).click()
  await page.getByRole('heading', { name: 'Rosen richtig schneiden', exact: true }).waitFor()
  assert.equal(await ranks.getByText('Rosen im Winter pflegen').count(), 0)
  await ranks.getByText('Rosen schneiden', { exact: true }).waitFor()
  await page.goto(performance)
  await query('rosen pflegen').waitFor()

  // The stored results of a measured keyword open for exactly that search.
  await click('Themen vergleichen · Rosen im Winter pflegen')
  await page.waitForURL((url) => /\/results?\//.test(url.pathname))
  await visible('Rosen im Winter pflegen')
  await page.goto(performance)
  await query('rosen pflegen').waitFor()

  for (const [span, count] of periods) {
    await period.choose(span)
    await query('rosen ' + span).waitFor()
    assert.equal(
      await query('rosen ' + span)
        .locator('.col-clicks b')
        .innerText(),
      String(count),
    )
    assert.equal(await query('rosen pflegen').count(), 0)
    assert.equal(
      await query('rosen ' + span)
        .getByTitle('Davor 38 Klicks')
        .count(),
      span < 365 ? 1 : 0,
    )
    // 480 days up to the last final day stay inside Google's 16 months: nothing is cut.
    if (span === 480) {
      assert.equal(await page.getByText(/Messwerte sind erst ab dem/).count(), 0)
      assert.equal(await page.getByRole('button', { name: 'Suchchance einplanen' }).count(), 0)
    }
  }
  assert.equal(calls.length, once)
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
  await query('rosen 7').waitFor()
  assert.equal(await query('rosen 7').locator('.col-clicks b').innerText(), '7')
  // Old figures are not compared, and no task is made of them.
  assert.equal(await query('rosen 7').getByTitle('Davor 38 Klicks').count(), 0)
  assert.equal(await page.getByRole('button', { name: 'Suchchance einplanen' }).count(), 0)
  await page.route(endpoint, (route) => route.abort(), { times: 1 })
  await period.choose(180)
  const retry = page.getByRole('main').getByRole('button', { name: 'Erneut versuchen' })
  await retry.waitFor()
  assert.equal(await queries.count(), 0)
  await retry.press('Enter')
  await query('rosen 180').waitFor()
  assert.equal(calls.length, once)
  await page.reload()
  await query('rosen 180').waitFor()
  assert.equal(await period.selected(), 180)

  // The comparison takes the page along.
  const opened = page.url()
  await click('Mehr')
  await page.getByRole('menuitem', { name: 'Frage vergleichen', exact: true }).click()
  await compareOpened(page, undefined, '/rosen/')
  await page.goto(opened)
  await click('Mehr')
  await page.getByRole('menuitem', { name: 'Im Site Audit öffnen', exact: true }).click()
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
  await query('rosen 180').click()
  await chosen.getByRole('button', { name: 'Keywords suchen', exact: true }).click()
  // The research starts from the phrase and keeps it out of the address.
  assert.equal(await page.getByRole('combobox', { name: 'Suchbegriff' }).inputValue(), 'rosen 180')
  assert.doesNotMatch(page.url(), /rosen|Winter/i)
  await page.goto(performance)
  await query('rosen pflegen').waitFor()
  await switchLanguage(page, 'EN')
  await switchTheme(page, 'dark')
  await places('Measured positions')
    .getByText(/Showing 1 of 1 position\./)
    .waitFor()
  await screens('content-performance-en')
  await switchTheme(page, 'light')
  await switchLanguage(page, 'DE')

  // Pages that fit but have no link yet, in both directions.
  await page.goto(address)
  await part('Links')
  await visible('Diese Seiten passen zum Thema.')
  assert.equal(await page.getByText('Rosen im Wintergarten', { exact: true }).count(), 0)
  await screens('content-links')
  await click('Ansehen · /wintergarten/')
  await page.getByRole('heading', { name: 'Rosen für den Balkon', exact: true }).waitFor()
  await part('Links')
  await page.getByRole('button', { name: 'Ansehen · /rosen/', exact: true }).first().waitFor()
  await screens('content-link-sources')

  await page.goto(address)
  await tab('Verlauf').click()
  await visible('Blüten im Winter')
  await visible('Meta-Beschreibung fehlt, Keine Links auf andere Seiten')
  await screens('content-comparison')
  await click('Prüfungen vergleichen')
  await page.waitForURL((url) => /\/audit\/compare\/\d+\.\.\.\d+$/.test(url.pathname))

  // A task from a finding starts at the finding, in the audit.
  await page.goto(inventory)
  await click('Alle Seiten')
  await row('/rosen/').waitFor()
  await find.fill('/kontakt/')
  await row('/rosen/').waitFor({ state: 'detached' })
  await row('/kontakt/').getByRole('button').first().click()
  await detail.getByRole('button', { name: 'Seite öffnen', exact: true }).click()
  await parts.waitFor()
  await click('Mehr')
  await page.getByRole('menuitem', { name: 'Im Site Audit öffnen', exact: true }).click()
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
  // Both periods have direct totals. A gap in the daily series must not hide them.
  const tiles = page.locator('.ac-tiles')
  assert.equal(
    await tiles
      .getByRole('button', { name: /Klicks/ })
      .locator('strong')
      .innerText(),
    '19',
  )
  assert.equal(await tiles.locator('.ac-kpi-note b').count(), 4)
  assert.equal(
    await tiles
      .getByRole('button', { name: /Klicks/ })
      .locator('.ac-kpi-note .sub')
      .innerText(),
    'Vorher: 38',
  )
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
  const report = site.origin + '/#/berichte?site=' + workspaceId + '&entry=new'
  const today = page.waitForResponse('**/workspaces/' + workspaceId + '/report-builder/readings')
  await page.goto(report)
  // Decided today, so the server leaves the task to the next report.
  assert.equal(ReportSnapshot.parse(await (await today).json()).readings.work.length, 0)
  // As if it had been done yesterday, this report has it.
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  await pg.query(
    'UPDATE data.work_package SET created_at=created_at-86400000, decided_at=decided_at-86400000 WHERE id=$1',
    [task.packageId],
  )
  await pg.end()
  await page.route('**/workspaces/' + workspaceId + '/report-builder/readings', async (route) => {
    const response = await route.fetch()
    const snapshot = ReportSnapshot.parse(await response.json())
    const applied = snapshot.readings.work?.find((row) => row.packageId === task.packageId)
    assert.ok(applied && applied.decision === 'applied')
    const day = 86400000
    // Two finished measurements, one that still runs and one whose days are not complete.
    const clicks = (value: number) => ({
      ...{ clicks: value, impressions: value * 20 },
      ctr: 0.05,
      position: 8,
    })
    const [liveAt, readAt] = [Date.now() - 32 * day, Date.now() - day]
    const known = {
      state: 'done',
      liveAt,
      readAt,
      days: { before: 28, after: 28 },
      reason: null,
    } as const
    snapshot.readings.impact = {
      workspaceId: WorkspaceId.parse(workspaceId),
      measurements: [
        { number: 12, ...known, before: clicks(40), after: clicks(66) },
        { number: 9, ...known, before: clicks(120), after: clicks(104) },
        {
          ...{ number: 14, state: 'measuring', liveAt: readAt, readAt: null, reason: null },
          ...{ before: null, after: null, dueAt: Date.now() + 30 * day },
        },
        {
          ...{ number: 7, state: 'not_measurable', liveAt: readAt, readAt: null },
          ...{ before: null, after: null, reason: 'missing_days' },
        },
      ],
    }
    await route.fulfill({ response, json: snapshot })
  })
  await page.goto(report)
  const work = page.getByRole('checkbox', { name: 'Erledigte Arbeiten' })
  await work.waitFor()
  assert.equal(await work.isChecked(), false)
  const article = page.getByRole('main').getByRole('article')
  assert.equal(await article.getByText('Erledigte Arbeiten').count(), 0)
  await work.check()
  await article.getByText('Als umgesetzt markiert', { exact: true }).waitFor()
  // Each task keeps its own two figures. A missing one names the reason, and nothing is added up.
  const compared = article.getByRole('table', { name: 'Erledigte Arbeiten' })
  const figures = (name: RegExp) => compared.getByRole('row', { name }).innerText()
  const measurements = async () => {
    assert.equal(await compared.locator('tbody tr').count(), 4)
    assert.match(await figures(/^#12, umgesetzt am/), /40[^]*66[^]*▲\s?26/)
    assert.match(await figures(/^#9, umgesetzt am/), /120[^]*104[^]*▼\s?16/)
    assert.match(await figures(/^#14, umgesetzt am/), /Ergebnis ab \d/)
    assert.match(await figures(/^#7, umgesetzt am/), /Einzelne Tage fehlen/)
  }
  await measurements()
  // The letter stays plain, the other two designs draw the figures as bars.
  assert.equal(await compared.locator('.rp-bar').count(), 0)
  await page.getByRole('combobox', { name: 'Design' }).selectOption('Karten')
  await compared.locator('.rp-bar').first().waitFor()
  assert.equal(await compared.locator('.rp-bar').count(), 4)
  await page.getByLabel('Titel des Berichts').fill('Ergebnisse der Website-Prüfung')
  await click('Entwurf speichern')
  await page.getByRole('button', { name: 'Entwurf bearbeiten', exact: true }).waitFor()
  await page.reload()
  await article.getByText('Als umgesetzt markiert', { exact: true }).waitFor()
  assert.doesNotMatch(
    await article.innerText(),
    /\/kontakt\/|Nachgeprüft|Behebung bestätigt|title_missing/,
  )
  await measurements()
  await screens('reports-work')
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await screens('reports-work-dark')
  await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
  await page.unroute('**/workspaces/' + workspaceId + '/work-packages')
  await page.unroute('**/workspaces/' + workspaceId + '/report-builder/readings')
  // The comparison of half a year contains Christmas. Only the year before could show a loss.
  await page.goto(halfYear)
  await query('rosen 180').click()
  await chosen.getByRole('listitem').first().waitFor()
  assert.equal(await page.getByRole('button', { name: 'Suchchance einplanen' }).count(), 0)
  let open: SearchWorkPackage | undefined
  for (const phrase of ['rosen 90', null]) {
    await page.goto(halfYear)
    await period.choose(90)
    await query('rosen 90').waitFor()
    if (phrase) await query(phrase).click()
    // One search beside the table, or the whole page above it.
    const plan = async () => {
      const result = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' && response.url().endsWith('/work-packages/search'),
      )
      await (phrase ? chosen.getByRole('listitem').first() : page.locator('main .panel-title'))
        .getByRole('button', { name: 'Suchchance einplanen' })
        .click()
      return result
    }
    // A page has one open task at a time. Once that is decided, the next one may begin.
    if (open) {
      assert.equal((await plan()).status(), 409)
      await decidePackage(
        site.db,
        owner,
        { workspaceId, packageId: open.packageId },
        { decision: 'declined', revision: open.revision },
      )
    }
    const response = await plan()
    assert.doesNotMatch(response.request().postData() ?? '', /rosen|example/)
    const work = SearchWorkPackage.parse(await response.json())
    open = work
    assert.equal(work.workspaceId, workspaceId)
    assert.equal(work.before.state, 'retained')
    assert.equal(work.before.snapshot.url, origin + '/rosen/')
    assert.equal(work.before.snapshot.query, phrase)
    assert.equal(work.before.snapshot.span, 90)
    assert.deepEqual(work.before.snapshot.period, { from: '2026-08-20', to: '2026-11-17' })
    assert.deepEqual(work.before.snapshot.previous?.period, { from: '2026-05-22', to: '2026-08-19' })
    assert.equal(work.before.snapshot.values.clicks, 13)
    assert.equal(work.before.snapshot.previous?.values.clicks, 38)
    await page.waitForURL((url) => /\/actions\/packages\/\d+$/.test(url.pathname))
  }
  // The second page opened above read its own course once as well, nothing else was asked.
  assert.equal(calls.length - once, once - fetched)
  p.clean()
})
