import { modelProbe } from '../visibility-model.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { randomUUID } from 'node:crypto'
import {
  ContentBriefs,
  Opportunities,
  OpportunityInput,
  PageClicks,
} from '@crawlfoundry/contracts/agent/content'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { SourceState, type SourceFailure } from '@crawlfoundry/contracts/sources'
import {
  addReading,
  createBrief,
  decideContent,
  importKeywords,
  listBriefs,
  registerSite,
} from '@crawlfoundry/core'
import { defaultAgentModel } from '@crawlfoundry/core/agent-loop'
import { agents } from '@crawlfoundry/database'
import { agent, installAgentCatalog } from '../db/action-agent-fixture.ts'
import { featureClient } from '../features.ts'
import { connectSearch, pageFiles, readPages, searchPages, type SearchPage } from './content-site.ts'
import { product } from './product.ts'
import { resultPages } from './result-pages-fixture.ts'

const domain = 'beetwerk.example'
const page = (
  title: string,
  phrase: string,
  clicks: [number, number],
  impressions: number,
  position: [number, number],
  sentences: number,
): SearchPage => ({
  ...{ title, phrase, clicks, impressions, position, sentences },
  path: '/' + title.toLowerCase().replaceAll(/[^a-z]+/g, '-') + '/',
})
const pages = [
  page('Hochbeete vom Tischler', 'hochbeet kaufen', [214, 346], 9840, [8.4, 5.9], 34),
  page('Hochbeet aus Metall', 'hochbeet metall', [41, 33], 6120, [11.8, 14.1], 22),
  page('Beetumrandung', 'beetumrandung', [96, 122], 4410, [7.2, 6.4], 48),
  page('Gartenbank', 'gartenbank holz', [28, 19], 4050, [13.2, 16.9], 24),
  page('Pergola', 'pergola bausatz', [12, 14], 2610, [18.6, 17.4], 6),
  page('Hochbeet bauen', 'hochbeet bauen', [388, 312], 11900, [3.1, 3.8], 60),
  page('Hochbeet im Winter', 'hochbeet abdeckung', [241, 98], 8300, [4.6, 5.2], 55),
  // Google shows this one and the one before for the same search. This one loses its clicks there.
  page('Hochbeet abdecken', 'hochbeet abdeckung', [40, 61], 3100, [7.5, 8.1], 40),
  page('Kompost', 'komposter', [143, 121], 5020, [4.9, 5.5], 44),
  page('Rankgitter', 'rankgitter', [19, 27], 3870, [16.1, 13.8], 5),
  page('Sandkasten', 'sandkasten holz', [58, 60], 2890, [8.9, 9], 25),
]

async function garden(t: Awaited<ReturnType<typeof product>>) {
  const { site } = t
  const { owner, org, a } = site.fixture
  const { workspaceId } = await registerSite(site.db, owner, a, {
    ...{ domain, organizationId: org, confirmed: true },
  })
  const files = pageFiles(domain, pages)
  const [home, first, ...rest] = files
  assert.ok(home && first)
  // The first page was longer in the audit before.
  const older = { ...first, html: first.html.replace('<h2>Ablauf</h2>', '') }
  await readPages(site, workspaceId, [home, older, ...rest], 30)
  await readPages(site, workspaceId, files)
  await connectSearch(await featureClient(site, 'owner'), workspaceId, domain)
  const saved = await importKeywords(site.db, owner, workspaceId, {
    ...{ market: 'DE', language: 'de', device: 'desktop', engine: 'google', location: null },
    ...{ source: 'manual', list: null, tracked: true, maximumCents: 0 },
    entries: ['gewächshaus ratenzahlung', 'teichfolie'].map((phrase) => ({ phrase, topic: null })),
  })
  for (const [i, id] of saved.ids.entries())
    await addReading(site.db, owner, workspaceId, {
      id,
      reading: {
        ...{ kind: 'metrics', source: 'manual', costCents: 0, observedAt: Date.now() - 86400000 },
        value: {
          ...{ volume: [880, 320][i] ?? 0, difficulty: [41, 12][i] ?? 0, cpc: null },
          ...{ competition: null, intent: 'transactional', trend: [] },
        },
      },
    })
  return { workspaceId, keywordId: saved.ids[0], start: site.origin + '/#/content?site=' + workspaceId }
}

await test('pages are weighed in a list or a map, with one of them beside it and never below', async () => {
  const { providers } = searchPages(domain, pages)
  await using t = await product(providers, undefined, undefined, { open: false })
  const { page, visible, click, screens } = t
  const { start } = await garden(t)
  await page.goto(start)
  const list = page.getByRole('table', { name: 'Chancen', exact: true })
  const rows = list.locator('tbody').getByRole('row')
  const row = (title: string) => rows.filter({ has: page.getByText(title, { exact: true }) })
  const detail = page.getByRole('region', { name: 'Ausgewählte Seite', exact: true })
  const title = page.getByRole('heading', { name: 'Content', exact: true })
  await row('Hochbeete vom Tischler').waitFor()
  const place = async () => JSON.stringify(await title.boundingBox())
  const before = await place()

  // The server sorts. The choice stands in the address, so the way back restores it.
  const order = () => rows.locator('.col-title b').allInnerTexts()
  const first = await order()
  await list.getByRole('button', { name: 'Klicks' }).click()
  await page.waitForURL((url) => url.search.includes('-clicks'))
  await rows.nth(1).getByText('Beetumrandung', { exact: true }).waitFor()
  assert.notDeepEqual(await order(), first)
  await page.goBack()
  await rows
    .first()
    .getByText(first[0] ?? '', { exact: true })
    .waitFor()

  // Details open beside the list in the same frame. Closed, the whole table is back.
  const wide = await list.boundingBox()
  await row('Hochbeete vom Tischler').getByRole('button').first().click()
  await detail.waitFor()
  const [beside, narrow] = [await detail.boundingBox(), await list.boundingBox()]
  assert.ok(wide && beside && narrow)
  assert.ok(narrow.width < wide.width && beside.x >= narrow.x + narrow.width - 1)
  assert.ok(Math.abs(beside.y - narrow.y) < 2)
  assert.equal(await place(), before)
  assert.equal(await page.getByRole('dialog').count(), 0)
  await screens('content-list-detail')
  await detail.getByRole('button', { name: 'Schließen', exact: true }).click()
  await detail.waitFor({ state: 'detached' })
  assert.equal((await list.boundingBox())?.width, wide.width)

  // On a phone the details take the place of the list, with a way back.
  await page.setViewportSize({ width: 390, height: 844 })
  await row('Hochbeete vom Tischler').getByRole('button').first().click()
  await detail.getByRole('button', { name: 'Zurück zur Liste', exact: true }).waitFor()
  assert.equal(await list.isVisible(), false)
  await detail.getByRole('button', { name: 'Zurück zur Liste', exact: true }).click()
  await list.waitFor()
  await page.setViewportSize({ width: 1440, height: 940 })

  // The map shows the same pages. Title and tabs stay where they are.
  // The phone left its own place in the page. The comparison starts at the top again.
  await page.evaluate(() => {
    window.scrollTo({ top: 0, behavior: 'instant' })
  })
  await click('Karte')
  const map = page.getByRole('group', { name: /^Seiten nach Bewertung/ })
  await map.waitFor()
  assert.equal(await place(), before)
  await detail.waitFor()
  await screens('content-map')
  // The download uses the map's scope and can recover from a failed count.
  await page.route('**/content/opportunities', (route) => route.abort(), { times: 1 })
  await click('Tabelle herunterladen')
  const download = page.getByRole('dialog', { name: 'Tabelle herunterladen' })
  await download.waitFor()
  const retried = page.waitForRequest('**/content/opportunities')
  await download.getByRole('button', { name: 'Erneut versuchen' }).click()
  assert.partialDeepStrictEqual((await retried).postDataJSON(), { scope: 'all', limit: 1 })
  const exporting = page.getByRole('dialog', { name: 'Content exportieren' })
  await exporting.getByRole('button', { name: 'Schließen', exact: true }).click()
  await click('Liste')
  await row('Hochbeete vom Tischler').waitFor()
  assert.equal(await place(), before)

  // A reason narrows the list, a second click shows everything again.
  const near = page.getByRole('button', { name: /^Kurz vor Seite 1/ }).first()
  await near.click()
  await row('Hochbeete vom Tischler').waitFor({ state: 'detached' })
  await near.click()
  await row('Hochbeete vom Tischler').waitFor()
  await page
    .getByRole('button', { name: /^Überschneidung/ })
    .first()
    .click()
  await row('Hochbeet abdecken').getByText('Zusammenlegen', { exact: true }).waitFor()
  await click('Lohnt sich')
  await row('Hochbeete vom Tischler').waitFor()

  // Leaving a page alone is one click, and so is bringing it back.
  await row('Hochbeete vom Tischler').getByRole('checkbox').check()
  const bar = page.getByRole('region', { name: 'Ausgewählte Seiten' })
  await bar.getByRole('button', { name: 'So lassen' }).click()
  await row('Hochbeete vom Tischler').waitFor({ state: 'detached' })
  await click('Zurückholen')
  await row('Hochbeete vom Tischler').waitFor()

  // A slow decision belongs to the page that was open at the click.
  const decided = Promise.withResolvers<void>()
  await page.route(
    '**/content/decisions',
    async (route) => {
      await decided.promise
      await route.continue()
    },
    { times: 1 },
  )
  await page.route('**/content/decisions', (route) => route.abort(), { times: 1 })
  await row('Hochbeete vom Tischler').getByRole('button').first().click()
  await detail.getByRole('button', { name: 'So lassen' }).click()
  await detail.getByRole('button', { name: 'Erneut versuchen' }).waitFor()
  const retry = page.getByRole('button', { name: 'Erneut versuchen', exact: true })
  assert.equal(await retry.count(), 1)
  await retry.click()
  await row('Beetumrandung').getByRole('button').first().click()
  decided.resolve()
  await row('Hochbeete vom Tischler').waitFor({ state: 'detached' })
  await detail.getByText('Beetumrandung', { exact: true }).waitFor()
  await click('Zurückholen')
  await row('Hochbeete vom Tischler').waitFor()
  await detail.getByRole('button', { name: 'Schließen', exact: true }).click()

  // Several pages become one task each.
  const planned = Promise.withResolvers<void>()
  await page.route(
    '**/content/step-tasks',
    async (route) => {
      await planned.promise
      await route.continue()
    },
    { times: 1 },
  )
  await row('Hochbeete vom Tischler').getByRole('checkbox').check()
  await row('Beetumrandung').getByRole('checkbox').check()
  await bar.getByRole('button', { name: 'In Planung' }).click()
  const extra = row('Hochbeet aus Metall').getByRole('checkbox')
  await extra.check()
  planned.resolve()
  await visible('2 Seiten in die Planung übernommen.')
  assert.ok(await extra.isChecked())
  await extra.uncheck()
  // One task exists, the other request fails. Only that page stays selected.
  await row('Hochbeete vom Tischler').getByRole('checkbox').check()
  await row('Beetumrandung').getByRole('checkbox').check()
  let calls = 0
  await page.route('**/content/step-tasks', (route) =>
    ++calls === 2 ? route.abort() : route.continue(),
  )
  await bar.getByRole('button', { name: 'In Planung' }).click()
  await visible('0 angelegt, 1 schon vorhanden, 0 ohne offene Schritte, 1 fehlgeschlagen.')
  assert.equal(await row('Hochbeete vom Tischler').getByRole('checkbox').isChecked(), false)
  assert.equal(await row('Beetumrandung').getByRole('checkbox').isChecked(), true)
  await click('Ansehen')
  await page.waitForURL((url) => url.pathname.includes('/actions'))

  // The notice names the real cause. Only a lost access asks for a new connection.
  const source = async (change: Partial<SourceState>, failure: SourceFailure | null) => {
    await page.unrouteAll({ behavior: 'wait' })
    await page.route('**/sources/googleSearch', async (route) => {
      const response = await route.fetch()
      const state = SourceState.parse(await response.json())
      assert.ok(state.source)
      await route.fulfill({
        response,
        json: { ...state, ...change, source: { ...state.source, failure } },
      })
    })
    await page.goto(start)
    await page.reload()
    await list.waitFor()
  }
  const notice = page.getByRole('status').filter({ hasText: 'Neue Klicks fehlen.' })
  const renew = notice.getByRole('button', { name: 'Neu verbinden' })
  await source({}, 'unavailable')
  await notice.getByText(/gerade nicht erreichbar.*Du siehst den Stand vom/).waitFor()
  assert.equal(await renew.count(), 0)
  await source({}, 'access')
  await notice.getByText(/Google hat den Zugriff beendet\. Du siehst den Stand vom/).waitFor()
  await renew.waitFor()
  // A colleague connected it and it still delivers.
  await source({ canRefresh: false }, null)
  await row('Beetumrandung').waitFor()
  assert.equal(await notice.count(), 0)
  t.clean()
})

await test('planning respects a decision made after the page was selected', async () => {
  const { providers } = searchPages(domain, pages)
  await using t = await product(providers, undefined, undefined, { open: false })
  const { page, site, click, visible } = t
  const { workspaceId, start } = await garden(t)
  await page.goto(start)
  const table = page.getByRole('table', { name: 'Chancen', exact: true })
  await click('Alle Seiten')
  const title = 'Hochbeete vom Tischler'
  const filtered = page.waitForResponse(
    (response) =>
      response.url().endsWith('/content/opportunities') &&
      OpportunityInput.parse(response.request().postDataJSON()).search === title,
  )
  await page.getByLabel('Seiten durchsuchen').fill(title)
  const [item] = Opportunities.parse(await (await filtered).json()).items
  assert.ok(item?.pageId && item.next && !item.left)
  const row = table.getByRole('row').filter({ hasText: title })
  await row.getByRole('checkbox').check()
  await decideContent(site.db, site.fixture.owner, workspaceId, {
    target: 'page',
    ids: [item.pageId],
    decision: 'leave',
  })
  await table.getByRole('button', { name: 'Klicks' }).click()
  await row.getByText('Bleibt so', { exact: true }).waitFor()
  assert.ok(await row.getByRole('checkbox').isChecked())
  const tasks: string[] = []
  page.on('request', (request) => {
    if (/\/content\/(step|page)-tasks$/.test(request.url())) tasks.push(request.url())
  })
  const bar = page.getByRole('region', { name: 'Ausgewählte Seiten' })
  await bar.getByRole('button', { name: 'In Planung' }).click()
  await visible('0 angelegt, 0 schon vorhanden, 1 ohne offene Schritte, 0 fehlgeschlagen.')
  assert.deepEqual(tasks, [])
  t.clean()
})

await test('content exports the filtered Google list and every page of the map', async () => {
  const { providers } = searchPages(domain, pages)
  await using t = await product(providers, undefined, undefined, { open: false })
  const { page, site, click, dialog } = t
  const { owner, org, a } = site.fixture
  const { workspaceId } = await registerSite(site.db, owner, a, {
    domain,
    organizationId: org,
    confirmed: true,
  })
  await connectSearch(await featureClient(site, 'owner'), workspaceId, domain)
  await page.addInitScript(() => {
    let copied = ''
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: (text: string) => {
          copied = text
          return Promise.resolve()
        },
        readText: () => Promise.resolve(copied),
      },
    })
  })
  await page.goto(site.origin + '/#/content?site=' + workspaceId)
  const list = page.getByRole('table', { name: 'Chancen', exact: true })
  const paths = list.locator('tbody .col-title bdi')
  const copy = async (count: number) => {
    await click('Tabelle herunterladen')
    await dialog.locator('.choice-card').filter({ hasText: 'Daten' }).click()
    await dialog.getByRole('button', { name: 'Kopieren', exact: true }).first().click()
    const footer = dialog.locator('.ex-foot-row')
    await footer.getByRole('button', { name: 'Kopieren' }).click()
    await dialog.getByText(count + ' Zeilen kopiert').waitFor()
    const copied = await page.evaluate(() => navigator.clipboard.readText())
    await footer.getByRole('button', { name: 'Schließen' }).click()
    return copied
      .split('\n')
      .slice(1)
      .map((line) => line.split('\t')[0])
  }
  await list.getByRole('button', { name: 'Klicks' }).click()
  await paths.nth(5).waitFor()
  await page.getByLabel('Seiten durchsuchen').fill('/hochbeet')
  await paths.nth(5).waitFor({ state: 'detached' })
  const expected = pages
    .filter(({ path }) => path.startsWith('/hochbeet'))
    .sort((a, b) => b.clicks[0] - a.clicks[0])
    .map(({ path }) => path)
  await paths.nth(expected.length - 1).waitFor()
  assert.deepEqual(await paths.allTextContents(), expected)
  assert.deepEqual(await copy(expected.length), expected)

  await readPages(site, workspaceId, pageFiles(domain, pages))
  await page.reload()
  await list.getByRole('button', { name: 'Klicks' }).click()
  const map = page.waitForResponse(
    (response) =>
      response.url().endsWith('/content/opportunities') &&
      OpportunityInput.parse(response.request().postDataJSON()).limit === 500,
  )
  await click('Karte')
  await page.getByRole('group', { name: /^Seiten nach Bewertung/ }).waitFor()
  const response = await map
  const data = Opportunities.parse(await response.json())
  const row = data.items[0]
  assert.ok(row)
  const filter = OpportunityInput.parse(response.request().postDataJSON())
  // A larger inventory than fits in one response, with a different last row.
  const all = Array.from({ length: 501 }, (_, i) => `/beet-${i}/`)
  const requests: OpportunityInput[] = []
  await page.route('**/content/opportunities', async (route) => {
    const input = OpportunityInput.parse(route.request().postDataJSON())
    requests.push(input)
    const { offset, limit } = input
    const items = all.slice(offset, offset + limit).map((path) => ({
      ...row,
      pageId: randomUUID(),
      url: 'https://' + domain + path,
    }))
    await route.fulfill({
      headers: { 'X-Crawl-Release': response.headers()['x-crawl-release'] ?? '' },
      json: { ...data, total: all.length, items },
    })
  })
  assert.deepEqual(await copy(all.length), all)
  assert.deepEqual(requests, [{ ...filter, limit: 1 }, filter, { ...filter, offset: 500 }])
  t.clean()
})

await test('one page names its parts, its next steps and its way since the last audits', async () => {
  const { providers, calls } = searchPages(domain, pages)
  await using t = await product(
    {
      ...providers,
      externalSend: (req) =>
        req.url.startsWith('https://openrouter.ai/') ? modelProbe(req) : providers.externalSend!(req),
    },
    undefined,
    undefined,
    { open: false },
  )
  const { page, visible, click, screens, dialog, site, context } = t
  const { owner, org } = site.fixture
  const { start, workspaceId } = await garden(t)
  await page.goto(start)
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  assert.ok(release)
  const fake = resultPages(workspaceId, release, domain)
  fake.kept.length = 0
  await context.route('**/api/v1/workspaces/*/result-pages/**', fake.handle)
  const list = page.getByRole('table', { name: 'Chancen', exact: true })
  const row = list.getByRole('row').filter({ has: page.getByText('Beetumrandung', { exact: true }) })
  await row.getByRole('button').first().click()
  await click('Seite öffnen')
  await page.getByRole('heading', { name: 'Beetumrandung', exact: true }).waitFor()
  const address = page.url()
  const parts = page.getByRole('group', { name: 'Teile der Bewertung' })
  const part = (name: string) => parts.getByRole('button', { name: new RegExp(name + '$') })
  await parts.waitFor()
  assert.equal(await parts.getByRole('button').count(), 7)

  // What the chosen steps are worth follows the choice.
  const steps = page.getByRole('main').getByRole('checkbox')
  await steps.first().waitFor()
  const promise = page.locator('.cx-hero .promise')
  const all = await promise.innerText()
  await steps.first().uncheck()
  assert.notEqual(await promise.innerText(), all)
  await steps.first().check()
  assert.equal(await promise.innerText(), all)
  for (const name of ['Aufbau', 'Lesbarkeit', 'Aktualität', 'Links', 'Belege', 'Themen']) {
    await part(name).click()
    await page.getByRole('heading', { name: new RegExp('^' + name) }).waitFor()
    assert.equal(await part(name).getAttribute('aria-pressed'), 'true')
  }
  await screens('content-page-parts')

  // Without balance the way out is named before anything is bought.
  const orders = () => fake.asked.filter(({ path }) => path === 'orders').length
  const buy = page.getByRole('button', { name: /^Themen vergleichen, höchstens/ })
  fake.blocked = 'balance'
  await page.reload()
  await part('Suchabsicht').click()
  await page.getByText('Das Guthaben reicht für diesen Abruf nicht.').first().waitFor()
  assert.equal(await buy.count(), 0)
  await screens('content-page-balance')
  assert.equal(orders(), 0)

  // With balance the price stands on the button. One click buys, and the result comes by itself.
  fake.blocked = null
  await page.reload()
  await buy.click()
  await page
    .getByText(/^Seite 1 für/)
    .first()
    .waitFor()
  assert.equal(orders(), 1)
  assert.equal(await dialog.count(), 0)
  await screens('content-page-compared')

  // The clicks of this one page come from the stored periods and are fetched once.
  const reads = () => calls.length
  const loaded = reads()
  await page.route('**/content/clicks', async (route) => {
    const response = await route.fetch()
    const value = PageClicks.parse(await response.json())
    if (value.current && value.weeks[0]) {
      value.weeks[0].days = 3
      value.weeks[0].clicks = 500 - value.weeks.slice(1).reduce((sum, week) => sum + week.clicks, 0)
      value.current.clicks = 500
    }
    await route.fulfill({ response, json: value })
  })
  await page.locator('main .tabs').getByText('Verlauf', { exact: true }).click()
  await page.getByText(/^\d+ Klicks von .+ bis/).waitFor()
  await page.getByText(/^500 Klicks von .+ bis/).waitFor()
  const once = reads()
  assert.ok(once > loaded)
  await screens('content-page-course')
  await page.reload()
  await page.getByText(/^\d+ Klicks von .+ bis/).waitFor()
  assert.equal(reads(), once)

  // A person without a team learns that first. With one a single confirmation starts the run.
  await page.goto(address)
  await click('Agent beauftragen')
  await dialog.getByRole('button', { name: 'Agenten einrichten' }).waitFor()
  await page.keyboard.press('Escape')
  const fixedModel = { provider: 'crawlfoundry', model: defaultAgentModel } as const
  for (const type of ['strategist', 'content_maker'] as const) {
    const member = {
      ...agent(type, 500, workspaceId),
      model: { policy: 'fixed', fixedModel } as const,
    }
    await site.db.write(owner, (tx) => agents.configureAgent(tx, org, member))
  }
  await using cleanup = new AsyncDisposableStack()
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  cleanup.defer(() => pg.end())
  await pg.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const { identity } = Dashboard.parse(
    await (await page.request.get(site.origin + '/api/v1/dashboard')).json(),
  )
  const saved = await page.request.post(site.origin + '/api/v1/operator/providers', {
    headers: { origin: site.origin, 'X-Crawl-Session': identity.session },
    data: {
      ...{ kind: 'openrouter', version: 0, secret: 'local-synthetic-key' },
      settings: { models: [defaultAgentModel], eurPerUsd: '0.92', monthlyLimitCents: 5000 },
    },
  })
  assert.equal(saved.status(), 200)
  const { rows: outcomes } = await pg.query<{ test_outcome: string | null }>(
    "SELECT test_outcome FROM app.provider_setting WHERE kind='openrouter'",
  )
  assert.equal(outcomes[0]?.test_outcome, 'ok')
  // The worker loads the public model list. None runs here.
  await installAgentCatalog(site.db)
  await pg.query('INSERT INTO app.agent_service VALUES (gen_random_uuid(),1,0,true,$1,$1)', [Date.now()])
  await pg.query('UPDATE billing.wallet SET balance=10000 WHERE organization_id=$1', [org])
  await page.goto(address)
  await click('Agent beauftragen')
  // The window opens outside the agents view as well, with its price in one line.
  await page.setViewportSize({ width: 1440, height: 900 })
  const price = dialog.getByText(/^höchstens \d+,\d\d\s€ für diesen Lauf$/)
  await price.waitFor()
  assert.ok((await price.boundingBox())!.height < 30)
  await screens('content-agent-start')
  let runs = 0
  page.on('request', (sent) => {
    if (/\/start$/.test(new URL(sent.url()).pathname) && !sent.postData()?.includes('quote')) runs++
  })
  await dialog.getByRole('button', { name: 'Jetzt starten' }).click()
  await visible('Der Agent hat den Auftrag.')
  assert.equal(await dialog.count(), 0)
  assert.equal(runs, 1)

  // The chosen steps also wait as a task. Asking twice does not make a second one.
  await click('Mehr')
  await page.getByRole('menuitem', { name: 'In Planung', exact: true }).click()
  await visible('Steht schon in deiner Planung.')
  t.clean()
})

await test('planning explains missing access and expired details in the empty state', async () => {
  const { providers } = searchPages(domain, pages)
  await using t = await product(providers, undefined, undefined, { open: false })
  const { page } = t
  const { start } = await garden(t)
  let reason: 'no_right' | 'expired' = 'no_right'
  await page.route('**/content/opportunities', async (route) => {
    const response = await route.fetch()
    const data = Opportunities.parse(await response.json())
    data.countReasons.missing = reason
    data.counts.missing = null
    await route.fulfill({ response, json: { ...data, total: 0, items: [] } })
  })
  await page.goto(start)
  await page.locator('main .tabs').getByText('Planung', { exact: true }).click()
  await page.getByText(/^Bitte die Verwaltung um Zugriff auf Keywords/).waitFor()
  reason = 'expired'
  await page.reload()
  await page.getByText(/^Prüfe deine Website erneut, um fehlende Seiten zu sehen/).waitFor()
  await page.getByRole('button', { name: 'Thema hinzufügen' }).waitFor()
  t.clean()
})

await test('planning keeps the saved outline and notes and reopens the same task', async () => {
  const { providers } = searchPages(domain, pages)
  await using t = await product(providers, undefined, undefined, { open: false })
  const { page, site, visible, click, dialog } = t
  const { workspaceId, start } = await garden(t)
  const { owner } = site.fixture
  const keyword = 'Hochbeet streichen'
  const original = await createBrief(site.db, owner, workspaceId, {
    keyword,
    notes: 'Nur wasserbasierte Farben empfehlen.',
    outline: [{ heading: 'Welche Lasur hält?', note: 'Trocknungszeit nennen' }],
  })
  // A full page of newer topics precedes this one.
  const stored = await listBriefs(site.db, owner, workspaceId, {})
  const newer = Array.from({ length: 501 }, (_, i) => ({
    ...stored.items[0]!,
    briefId: randomUUID(),
    keyword: 'Neues Thema ' + i,
  }))
  const all = [...newer, ...stored.items]
  await page.route('**/content/briefs/list', async (route) => {
    const response = await route.fetch()
    const data = ContentBriefs.parse(await response.json())
    const { limit, offset } = route.request().postDataJSON() as { limit: number; offset: number }
    await route.fulfill({
      response,
      json: { ...data, total: all.length, items: all.slice(offset, offset + limit) },
    })
  })
  const tasks: string[] = []
  let runs = 0
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (path.endsWith('/content/tasks'))
      tasks.push((request.postDataJSON() as { briefId: string }).briefId)
    if (path.endsWith('/start') && !request.postData()?.includes('quote')) runs++
  })
  await page.goto(start)
  await page.locator('main .tabs').getByText('Planung', { exact: true }).click()
  await page.getByRole('button', { name: /^Hochbeet streichen/ }).click()
  await visible('Nur wasserbasierte Farben empfehlen.')
  await page.getByRole('group', { name: 'Briefing' }).getByRole('button', { name: 'Aufbau' }).click()
  await page.getByText(/Welche Lasur hält/).waitFor()
  await page.getByText(/Trocknungszeit nennen/).waitFor()
  for (let i = 0; i < 2; i++) {
    await click('Agent beauftragen')
    await dialog.getByRole('button', { name: 'Agenten einrichten' }).waitFor()
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
  }
  assert.deepEqual(tasks, [original.briefId])
  assert.equal(runs, 0)
  assert.equal((await listBriefs(site.db, owner, workspaceId, {})).total, 1)
  t.clean()
})

await test('a missing page gets its brief, its facts and its place in the bin on the spot', async () => {
  const { providers } = searchPages(domain, pages)
  await using t = await product(providers, undefined, undefined, { open: false })
  const { page, visible, click, screens, dialog } = t
  const { start, workspaceId, keywordId } = await garden(t)
  assert.ok(keywordId)
  await page.route('**/keywords/' + keywordId, (route) => route.abort(), { times: 1 })
  const { db, fixture } = t.site
  const keyword = 'Hochbeet streichen'
  await createBrief(db, fixture.owner, workspaceId, { keyword })
  await page.goto(start)
  await page.locator('main .tabs').getByText('Planung', { exact: true }).click()
  const topic = (phrase: string) => page.getByRole('button', { name: new RegExp('^' + phrase) })
  await topic('gewächshaus ratenzahlung').waitFor()
  // The trend is read by ID, even when a text search would have many matches.
  const trend = page.locator('.cx-demand')
  await trend.getByRole('button').click()
  await trend.getByText(/noch keinen Jahresverlauf/).waitFor()
  // The strongest one is open, the easy one first when somebody asks for it.
  assert.equal(await topic('gewächshaus ratenzahlung').getAttribute('aria-pressed'), 'true')
  await click('Leicht')
  await page.locator('.cx-list li').first().getByText('teichfolie').waitFor()
  await topic('gewächshaus ratenzahlung').click()
  await page.getByRole('heading', { name: /gewächshaus ratenzahlung/ }).waitFor()
  const brief = page.getByRole('group', { name: 'Briefing' })
  for (const name of ['Aufbau', 'Links', 'Fakten'])
    await brief.getByRole('button', { name, exact: true }).click()

  // The answer is entered right here and stands among the facts at once.
  const answer = page.getByLabel('Was sollen Menschen über „gewächshaus ratenzahlung“ von dir wissen?')
  await answer.fill('Zwölf Raten ohne Aufschlag ab 500 Euro.')
  await click('Merken')
  await visible('Zwölf Raten ohne Aufschlag ab 500 Euro.')
  await screens('content-planning-facts')

  await click('Thema hinzufügen')
  await dialog.getByLabel('Wonach sollen Menschen dich finden?').fill('Hochbeet streichen')
  await dialog.getByRole('button', { name: 'Briefing erstellen' }).click()
  await dialog.waitFor({ state: 'hidden' })
  await topic('Hochbeet streichen').getByText('Briefing gespeichert').waitFor()
  const versions = async () => (await listBriefs(db, fixture.owner, workspaceId, { keyword })).total
  assert.equal(await versions(), 2)
  await screens('content-planning')
  await click('Briefing löschen')
  await topic('Hochbeet streichen').waitFor({ state: 'detached' })
  assert.equal(await versions(), 0)
  await click('Rückgängig')
  await topic('Hochbeet streichen').waitFor()
  assert.equal(await versions(), 2)
  assert.equal(await page.getByRole('main').getByRole('table').count(), 0)
  t.clean()
})
