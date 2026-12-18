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

await test('personal dashboard keeps the owned registry visible and isolates example drill-downs', async () => {
  await using p = await product()
  const { page, click, visible, screens, dialog } = p
  const main = page.getByRole('main')
  const registry = main.locator('.db-registry')
  const totals = main.locator('.db-summaries')
  const input = main.getByRole('searchbox')
  const select = (name: string) => main.getByRole('combobox', { name, exact: true })
  const writes: string[] = []
  page.on('request', (req) => {
    if (req.method() !== 'GET' || req.url().includes('alpenrad')) writes.push(req.url())
  })
  const start = page.url()
  await visible('Deine Websites')
  await main.getByRole('region', { name: 'Beispieldaten · Alpenrad' }).getByText('291.329').waitFor()
  assert.equal(await registry.locator('.db-site').count(), 2)
  assert.equal(await registry.getByRole('button', { name: 'Zum Site Audit' }).count(), 2)
  assert.doesNotMatch(await registry.innerText(), /alpenrad|291\.329/)
  await click('Beispiele ansehen')
  // The scope reads from the coverage of each source, not from a line of its own.
  await visible('Zurück zu meinen Websites')
  await visible('36 von 45 Websites')
  assert.equal(await registry.locator('.db-site').count(), 45)
  assert.equal(await registry.getByRole('button', { name: 'Website hinzufügen' }).count(), 0)
  assert.doesNotMatch(await main.innerText(), /garten\.example|Studio Nord/)
  await screens('dashboard-example')
  await page.setViewportSize({ width: 1280, height: 940 })
  await page.evaluate(() => {
    document.documentElement.style.zoom = '2'
  })
  await verifyLayout(page, 'Dashboard at 200% zoom')
  const rows = await totals.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length)
  assert.equal(rows, 2)
  await page.evaluate(() => {
    document.documentElement.style.zoom = ''
  })
  await page.setViewportSize({ width: 1440, height: 940 })
  await totals.getByRole('button', { name: /Search Console/ }).click()
  await visible('4.818.740')
  await registry.getByText('412.300').waitFor()
  const sort = registry.getByRole('button', { name: 'Klicks', exact: true })
  await sort.click()
  assert.match(await registry.locator('.db-site').first().innerText(), /alpenrad\.de/)
  await sort.click()
  assert.match(await registry.locator('.db-site').first().innerText(), /alpenrad-werkstatt\.de/)
  await select('Organisation filtern').selectOption({ label: 'Kettenwerk Digital' })
  await main
    .getByText(/^\d+ von 15 Websites$/)
    .first()
    .waitFor()
  await select('Eigentümer').selectOption('mine')
  assert.ok((await registry.locator('.db-site').count()) < 15)
  await periodPicker(page).choose(7)
  await input.fill('alpenrad.de')
  await visible('1 Website')
  await click('alpenrad.de')
  await dialog.getByText('3.581').waitFor()
  await page.keyboard.press('Escape')
  await click('Zurücksetzen')
  await click('Dienste')
  await registry.getByText('Content', { exact: true }).first().waitFor()
  await registry.locator('.db-tag-link').first().click()
  await visible('4 Aufträge')
  assert.equal(await select('Dienst').inputValue(), 'audit')
  assert.equal(await select('Website filtern').inputValue(), 'alpenrad.de')
  await main.getByRole('button', { name: /Wöchentlicher Site Audit.*Technik-Agent/ }).click()
  await dialog.getByText(/Nach 212 Seiten/).waitFor()
  await page.keyboard.press('Escape')
  await click('Zurücksetzen')
  await visible('86 Aufträge')
  await main.getByRole('button', { name: /Blockiert 8/ }).click()
  await visible('8 Aufträge')
  await select('Agent').selectOption('dbTechnical')
  assert.ok((await registry.locator('.db-job-name').count()) < 8)
  for (const width of [1440, 1024, 768, 375]) {
    await page.setViewportSize({ width, height: 940 })
    await verifyLayout(page, 'Example jobs ' + width)
  }
  assert.equal(page.url(), start)
  assert.deepEqual(writes, [])
  await click('Zurück zu meinen Websites')
  await visible('Deine Websites')
  await page.setViewportSize({ width: 1440, height: 940 })
  await click('Beispiele ansehen')
  await page.getByRole('link', { name: 'Alle Aufträge', exact: true }).first().click()
  await visible('Noch keine Aufträge')
  assert.doesNotMatch(await main.innerText(), /alpenrad|291\.329/i)
  const { db, fixture } = p.site
  const audit = await startAudit(db, fixture.owner, fixture.a, randomUUID(), standard)
  await visible('1 Auftrag')
  await page.getByRole('link', { name: 'Dashboard', exact: true }).first().click()
  await totals.getByRole('button', { name: /Aufträge 1 von 2 Websites/ }).click()
  assert.doesNotMatch(await main.innerText(), /Beispieldaten|Agenten|291\.329/)
  await registry.getByRole('button', { name: 'garten.example · Wartet · 1' }).click()
  await visible('1 Auftrag')
  assert.equal(await select('Status').inputValue(), 'queued')
  assert.equal(await select('Website filtern').inputValue(), fixture.a)
  await click('Lauf öffnen')
  // The run names itself by number and date, never by its internal ID.
  await click('Zurück zu den Aufträgen')
  assert.doesNotMatch(await main.innerText(), new RegExp(audit.operationId))
  assert.equal(await select('Status').inputValue(), 'queued')
  await page.getByRole('link', { name: 'Dashboard', exact: true }).first().click()
  await click('Dienste')
  await registry.getByRole('button', { name: 'Wartet', exact: true }).click()
  await visible('1 Auftrag')
  assert.equal(await select('Website filtern').inputValue(), fixture.a)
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
  await page.reload()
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
  await period.choose(7)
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
  await page.goto(site.origin + '/#/uebersicht?site=' + site.fixture.a + '&zeit=30')
  // Both sources share one row of charts on the page, nothing folds open.
  const trends = main.locator('.ov-trends')
  await trends.getByRole('heading', { name: 'Besucher je Tag' }).waitFor()
  assert.equal(await main.locator('details').count(), 0)
  // A single measured day is a figure, not a line: only sources with a course get a chart.
  assert.equal(await trends.getByRole('heading', { name: 'Google-Suche je Tag' }).count(), 0)
  await trends.getByRole('button', { name: 'Seitenaufrufe', exact: true }).click()
  await trends.getByRole('img', { name: 'Besucher je Tag · Seitenaufrufe' }).waitFor()
  await p.screens('overview-shared-days')
  await main.getByRole('button', { name: 'Alle Google-Daten' }).click()
  await main.locator('.monitor-plot').waitFor()
  assert.deepEqual([tracking.calls.length, google.calls.length], calls)
  await ok(await owner.call('sources/disconnect', { id: searchId, feature: 'googleSearch' }))
  await page.goto(site.origin + '/#/dashboard')
  await page.reload()
  await visible('1 von 2 Websites')
  assert.deepEqual((await figures()).slice(0, 4), ['1', '6', '–', '–'])
  assert.doesNotMatch(await main.innerText(), /Beispieldaten|291\.329|alpenrad/)
  await ok(await owner.call('sources/disconnect', { id: trafficId, feature: 'monitoring' }))
  await visible('Beispieldaten · Alpenrad')
  assert.doesNotMatch(await registry.innerText(), /291\.329|alpenrad|1:15/)
  p.clean()
})
