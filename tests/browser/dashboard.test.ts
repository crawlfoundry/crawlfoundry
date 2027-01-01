import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { startAudit } from '@crawlfoundry/core'
import { standard } from '../setup.ts'
import { OAuthStart } from '@crawlfoundry/contracts/google'
import { ConnectResult } from '@crawlfoundry/contracts/sources'
import { featureClient, ok } from '../features.ts'
import { analyticsFixture } from '../tracking.ts'
import { googleFixture } from '../google.ts'
import { product } from './product.ts'
import { periodLoads, periodPicker, periodsSettled } from './period.ts'
import { verifyLayout } from './checks.ts'
import { back } from './shell.ts'

await test('personal dashboard keeps the owned registry visible and starts with the first real step', async () => {
  await using p = await product()
  const { page, click, visible, screens } = p
  const main = page.getByRole('main')
  const registry = main.locator('.db-registry')
  const totals = main.locator('.db-summaries')
  const select = (name: string) => main.getByRole('combobox', { name, exact: true })
  const writes: string[] = []
  page.on('request', (req) => {
    if (req.method() !== 'GET') writes.push(req.url())
  })
  const start = page.url()
  await visible('Deine Websites')
  // Without measurements the summaries show their shape and connecting a source,
  // never example figures.
  const empty = main.locator('.empty-state')
  await empty.getByRole('heading', { name: 'Noch keine Messdaten' }).waitFor()
  await empty.getByRole('button', { name: 'Datenquelle verbinden' }).waitFor()
  assert.equal(await main.getByRole('button', { name: 'Beispiele ansehen' }).count(), 0)
  // The list appears once it knows the clients of the organization.
  await registry.locator('.db-site').first().waitFor()
  assert.equal(await registry.locator('.db-site').count(), 2)
  assert.equal(await registry.getByRole('button', { name: 'Zum Site Audit' }).count(), 2)
  assert.doesNotMatch(await main.innerText(), /Beispieldaten|alpenrad|291\.329/i)
  await screens('dashboard-empty')
  await page.setViewportSize({ width: 1280, height: 940 })
  await page.evaluate(() => {
    document.documentElement.style.zoom = '2'
  })
  await verifyLayout(page, 'Dashboard at 200% zoom')
  await page.evaluate(() => {
    document.documentElement.style.zoom = ''
  })
  await page.setViewportSize({ width: 1440, height: 940 })
  assert.equal(page.url(), start)
  assert.deepEqual(writes, [])
  await page.getByRole('link', { name: 'Alle Aufträge', exact: true }).first().click()
  await visible('Noch keine Aufträge')
  await main.locator('.empty-state').getByRole('button', { name: 'Zum Site Audit' }).waitFor()
  assert.doesNotMatch(await main.innerText(), /alpenrad|291\.329/i)
  const { db, fixture } = p.site
  const audit = await startAudit(db, fixture.owner, fixture.a, randomUUID(), standard)
  await visible('1 Auftrag')
  await page.getByRole('link', { name: 'Dashboard', exact: true }).first().click()
  await registry.locator('.db-tag-link').click()
  await visible('1 Auftrag')
  assert.equal(await select('Dienst').inputValue(), 'audit')
  assert.equal(await select('Status').inputValue(), 'queued')
  assert.equal(await select('Website filtern').inputValue(), fixture.a)
  await page.getByRole('link', { name: 'Dashboard', exact: true }).first().click()
  await totals.getByRole('button', { name: /Aufträge 1 von 2 Websites/ }).click()
  assert.doesNotMatch(await main.innerText(), /Beispieldaten|Agenten|291\.329/)
  await registry.getByRole('button', { name: 'garten.example · Wartet · 1' }).click()
  await visible('1 Auftrag')
  assert.equal(await select('Status').inputValue(), 'queued')
  assert.equal(await select('Website filtern').inputValue(), fixture.a)
  assert.equal(await select('Dienst').inputValue(), 'audit')
  await click('Lauf öffnen')
  // The run names itself by number and date, never by its internal ID.
  await back(page, 'Alle Aufträge')
  assert.doesNotMatch(await main.innerText(), new RegExp(audit.operationId))
  assert.equal(await select('Status').inputValue(), 'queued')
  await page.getByRole('link', { name: 'Dashboard', exact: true }).first().click()
  await click('Dienste')
  await registry.getByRole('button', { name: 'wartet', exact: true }).click()
  await visible('1 Auftrag')
  const filters = new URL(page.url()).searchParams
  assert.equal(filters.get('family'), 'audit')
  assert.equal(filters.get('state'), 'queued')
  assert.ok(Number(filters.get('since')) > 0)
  await main.locator('tbody input[type=checkbox]').first().check()
  await main
    .locator('.auto-bulk-bar button')
    .filter({ hasText: /abbrechen|stoppen/i })
    .click()
  await page
    .getByRole('dialog')
    .getByText(/Bereits versendete Anfragen/)
    .waitFor()
  await page.keyboard.press('Escape')
  await visible('1 Auftrag')
  assert.equal(await select('Website filtern').inputValue(), fixture.a)
  let attempts = 0
  await page.route('**/runs/*/cancel', (route) => {
    attempts++
    return route.abort()
  })
  await main.locator('.auto-bulk-bar').getByRole('button', { name: 'Ausgewählte abbrechen' }).click()
  const cancel = page.getByRole('dialog')
  await cancel.getByRole('button', { name: 'Ausgewählte abbrechen' }).click()
  await cancel.getByRole('alert').waitFor()
  assert.equal(attempts, 1)
  await page.keyboard.press('Escape')
  await visible('1 Auftrag')
  p.clean()
})

await test('planned jobs use the website from the header, also after reloading', async () => {
  await using p = await product()
  const { page, site } = p
  const main = page.getByRole('main')
  const filter = main.getByRole('combobox', { name: 'Website filtern', exact: true })
  const calendar = (id: string) =>
    page.waitForResponse((response) => {
      const url = new URL(response.url())
      return url.pathname === '/api/v1/automation/calendar' && url.searchParams.get('site') === id
    })
  await page.goto(site.origin + '/jobs/schedules')
  await main.locator('.auto-cal-bar').waitFor()
  assert.equal(await main.locator('.auto-cal-bar select').count(), 1)
  const chosen = calendar(site.fixture.b)
  await filter.selectOption(site.fixture.b)
  assert.ok((await chosen).ok())
  const restored = calendar(site.fixture.b)
  await page.reload()
  assert.ok((await restored).ok())
  assert.equal(await filter.inputValue(), site.fixture.b)
  await page.route('**/automation/calendar?*', (route) => route.abort())
  await filter.selectOption(site.fixture.a)
  await main.getByRole('alert').waitFor()
  assert.equal(await main.locator('.auto-list-panel').count(), 0)
  p.clean()
})

await test('dashboard reads stored totals without provider requests and loads a missing step once', async () => {
  const tracking = analyticsFixture()
  const google = googleFixture()
  google.state.dayPosition = 18.25
  await using p = await product({ ...tracking.providers, ...google.providers })
  const { page, site, visible } = p
  const owner = await featureClient(site, 'owner')
  const connect = async (input: unknown) => {
    const response = ConnectResult.parse(
      await ok(await owner.call('sources/connect', { request: randomUUID(), input })),
    )
    assert.ok(response.ok && response.state.source)
    return response.state.source.id
  }
  const trafficId = await connect({ provider: 'tracking' })
  const start = OAuthStart.parse(
    await ok(await owner.call('google/begin', { provider: 'gsc', label: 'Search', shared: false })),
  )
  const state = new URL(start.url).searchParams.get('state')
  assert.ok(state)
  const auth = await owner.callback(new URLSearchParams({ state, code: 'fixture-gsc' }))
  assert.equal(auth.status, 303)
  const account = new URLSearchParams(auth.headers.get('location')?.split('?')[1]).get('google')
  const searchId = await connect({ login: { provider: 'gsc', account }, target: google.property })
  const calls = [tracking.calls.length, google.calls.length]
  await page.goto(page.url())
  const main = page.getByRole('main')
  const registry = main.locator('.db-registry')
  const metrics = main.locator('.db-summaries')
  const figures = async () => metrics.locator('.db-values b').allTextContents()
  await visible('1 von 2 Websites')
  assert.deepEqual((await figures()).slice(0, 4), ['1', '6', '19', '210'])
  assert.doesNotMatch(await main.innerText(), /Beispieldaten|291\.329|alpenrad/)
  const period = periodPicker(page)
  const loads = periodLoads(page)
  assert.equal(await period.selected(), 30)
  await registry.getByText('1:15').waitFor()
  await metrics.getByRole('button', { name: /Search Console/ }).click()
  await registry.getByText('4,7').waitFor()
  assert.equal(await period.selected(), 30)
  // The stored month needs no request at all.
  assert.equal(loads.length, 0)
  assert.deepEqual([tracking.calls.length, google.calls.length], calls)
  const weekly = page.waitForRequest('**/api/v1/dashboard/states?*')
  await period.choose(7)
  const query = new URL((await weekly).url()).searchParams
  const since = Number(query.get('from'))
  const day = 86_400_000
  assert.equal(since, (Math.floor(Date.now() / day) - 6) * day)
  assert.equal(query.get('currentAgents'), 'yes')
  await page.waitForURL(/(?:zeit|period)=(?:%22)?7(?:%22)?(?:&|$)/)
  assert.equal(await period.selected(), 7)
  // No week is stored: the dashboard loads it itself, once per connected free source
  // of the connected website. The website without a source is never asked.
  await periodsSettled(page)
  const week = { site: site.fixture.a, span: 7 }
  assert.deepEqual(
    loads.sort((a, b) => a.feature.localeCompare(b.feature)),
    [
      { ...week, feature: 'googleSearch' },
      { ...week, feature: 'monitoring' },
    ],
  )
  assert.equal(await main.locator('.db-period').count(), 0)
  calls.splice(0, 2, tracking.calls.length, google.calls.length)
  await page.reload()
  await visible('1 von 2 Websites')
  assert.equal(await period.selected(), 7)
  await periodsSettled(page)
  // Once stored, the week is read and not loaded again.
  assert.equal(loads.length, 2)
  await main.getByRole('combobox', { name: 'Website filtern' }).selectOption(site.fixture.b)
  await visible('0 von 1 Website')
  assert.deepEqual((await figures()).slice(0, 4), ['–', '–', '–', '–'])
  assert.doesNotMatch(await main.innerText(), /Beispieldaten|291\.329|alpenrad/)
  assert.equal(await registry.locator('.db-site').count(), 1)
  await registry.getByText('Nicht verbunden').waitFor()
  assert.deepEqual([tracking.calls.length, google.calls.length], calls)
  const agents = main.getByRole('region', { name: 'Agenten', exact: true })
  await agents.getByRole('button', { name: /Erledigt.*0/ }).click()
  await page.waitForURL((url) => url.searchParams.get('agents') === 'completed')
  assert.equal(new URL(page.url()).searchParams.get('since'), String(since))
  assert.equal(
    await main.getByRole('combobox', { name: 'Website filtern' }).inputValue(),
    site.fixture.b,
  )
  const status = main.getByRole('combobox', { name: 'Status', exact: true })
  await status.selectOption('')
  await page.waitForURL((url) => url.searchParams.get('family') === 'agents')
  assert.equal(new URL(page.url()).searchParams.has('agents'), false)
  assert.equal(new URL(page.url()).searchParams.get('since'), String(since))
  const service = main.getByRole('combobox', { name: 'Dienst', exact: true })
  assert.equal(await service.locator('option:checked').innerText(), 'Agenten')
  await page.goto(site.origin + '/#/uebersicht?site=' + site.fixture.a + '&zeit=30')
  // Both sources share one row of charts on the page, nothing folds open.
  const trend = (name: string) => main.locator('.ov-trends').getByRole('region', { name, exact: true })
  const visitors = trend('Besucher')
  const search = trend('Google-Suche')
  await visitors.getByRole('heading', { name: 'Besucher', exact: true }).waitFor()
  await search.getByRole('heading', { name: 'Google-Suche', exact: true }).waitFor()
  assert.equal(await main.locator('details').count(), 0)
  // A single measured day is a figure, not a line: only sources with a course get a chart.
  await search.locator('.ov-stat').waitFor()
  assert.equal(await search.locator('.ov-plot').count(), 0)
  await visitors.getByRole('button', { name: 'Seitenaufrufe', exact: true }).click()
  await visitors.getByRole('img', { name: 'Besucher · Seitenaufrufe' }).waitFor()
  await p.screens('overview-shared-days')
  await main.getByRole('button', { name: 'Alle Google-Daten' }).click()
  await main.locator('.monitor-plot').waitFor()
  assert.deepEqual([tracking.calls.length, google.calls.length], calls)
  await ok(await owner.call('sources/disconnect', { id: searchId, feature: 'googleSearch' }))
  await page.goto(site.origin + '/#/dashboard')
  await visible('1 von 2 Websites')
  assert.deepEqual((await figures()).slice(0, 4), ['1', '6', '–', '–'])
  assert.doesNotMatch(await main.innerText(), /Beispieldaten|291\.329|alpenrad/)
  await ok(await owner.call('sources/disconnect', { id: trafficId, feature: 'monitoring' }))
  await main.locator('.empty-state').getByRole('heading', { name: 'Noch keine Messdaten' }).waitFor()
  assert.doesNotMatch(await main.innerText(), /Beispieldaten|291\.329|alpenrad|1:15/)
  p.clean()
})
