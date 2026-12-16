import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { ConnectResult, SourceState } from '@crawlfoundry/contracts/sources'
import { Vitals } from '@crawlfoundry/contracts/monitoring'
import { analyticsFixture } from '../tracking.ts'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'
import { accessibility, verifyLayout } from './checks.ts'

await test('stored visitor vitals switch metrics and device evidence without fetching new measurements', async () => {
  const { providers, calls } = analyticsFixture()
  await using p = await product(providers)
  const { site, page, click, screens } = p
  const owner = await featureClient(site, 'owner')
  const result = ConnectResult.parse(
    await ok(
      await owner.call('sources/connect', {
        request: randomUUID(),
        input: { provider: 'tracking' },
      }),
    ),
  )
  assert.ok(
    result.ok &&
      result.state.source?.snapshot?.kind === 'traffic' &&
      result.state.source.snapshot.vitals?.details,
  )
  const readCount = calls.length
  await p.context.clearCookies()
  await page.goto(site.origin)
  await page.getByRole('combobox', { name: 'Testzugang wählen' }).selectOption('reader')
  await click('Demo öffnen')
  await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor()
  await page.goto(site.origin + '/#/uebersicht?tab=besucher&site=' + site.fixture.a)
  const summary = page.locator('.vv-summary')
  const detail = page.locator('.vv-detail')
  const metric = (name: string) => summary.getByRole('button', { name: new RegExp(name) })
  const change = (name: string) => detail.getByRole('button', { name, exact: true }).click()
  await summary.waitFor()
  const period = page.getByRole('combobox', { name: 'Zeitraum für den Verlauf' })
  assert.equal(await period.locator('option:checked').innerText(), '1 Monat')
  assert.match(await metric('LCP').innerText(), /87/)
  assert.match(await metric('LCP').innerText(), /18 Messungen/)
  assert.match(await metric('INP').innerText(), /7 Messungen/)
  assert.match(await metric('CLS').innerText(), /12 Messungen/)
  assert.doesNotMatch(await page.getByRole('main').innerText(), /alpenrad|Beispieldaten/i)
  assert.equal(await detail.locator('.vv-context .figure').innerText(), '1,32 s')
  const plot = detail.getByRole('img', { name: 'LCP je Tag · P75' })
  assert.equal(await plot.locator('.current circle').count(), 2)
  assert.equal(
    await plot
      .locator('.current path')
      .getAttribute('d')
      .then((d) => d?.includes('L')),
    false,
  )
  await metric('CLS').click()
  const slider = detail.getByRole('slider')
  await slider.press('Home')
  assert.match(await detail.getByRole('tooltip').innerText(), /· 0$/)
  await slider.press('ArrowRight')
  assert.match(await detail.getByRole('tooltip').innerText(), /Nicht messbar/)
  await slider.press('Escape')
  await detail.locator('summary').click()
  const daily = detail.locator('tbody tr')
  assert.equal(await daily.count(), result.state.source.snapshot.current.days.length)
  assert.equal(await daily.first().locator('td').nth(1).innerText(), '0')
  assert.equal(await daily.nth(1).locator('td').nth(1).innerText(), '–')
  assert.equal(await daily.last().locator('td').nth(1).innerText(), '0,02')
  await detail.locator('summary').click()
  await screens('visitor-vitals-trend')
  await change('Geräte')
  const devices = detail.locator('tbody tr')
  assert.equal(await devices.count(), 2)
  const desktop = devices.filter({ hasText: 'Desktop' })
  assert.equal(await desktop.locator('td').nth(1).innerText(), '0')
  assert.equal(await desktop.locator('td').nth(2).innerText(), '6')
  await metric('INP').click()
  assert.equal(await desktop.locator('td').nth(1).innerText(), '80 ms')
  assert.equal(await desktop.locator('td').nth(2).innerText(), '3')
  assert.equal(await detail.getByRole('slider').count(), 0)
  await metric('FCP').click()
  assert.equal(await detail.locator('.vv-context .figure').innerText(), '0,93 s')
  await metric('TTFB').click()
  assert.equal(await detail.locator('.vv-context .figure').innerText(), '410 ms')
  await click('Sprache wechseln · EN')
  await click('Dark theme')
  await screens('visitor-vitals-devices')
  await page.setViewportSize({ width: 1280, height: 940 })
  await page.evaluate(() => {
    document.documentElement.style.zoom = '2'
  })
  await verifyLayout(page, 'Visitor vitals 200% zoom')
  assert.ok(await detail.locator('thead tr').evaluate((el) => el.clientHeight < 70))
  await accessibility(page)
  assert.equal(calls.length, readCount)
  p.clean()
})

await test('older visitor reports remain usable and missing daily or device data never become zero', async () => {
  await using p = await product()
  const { site, page, visible } = p
  const time = Date.UTC(2026, 1, 7)
  const legacy = Vitals.parse({ lcp: 1320, inp: null, cls: 0, count: 18 })
  const state = SourceState.parse({
    workspaceId: site.fixture.a,
    feature: 'monitoring',
    providers: [],
    canManage: false,
    canRefresh: false,
    install: null,
    source: {
      id: randomUUID(),
      provider: 'umami',
      target: 'garten.example',
      label: 'garten.example',
      restored: false,
      createdAt: time,
      attemptedAt: time,
      fetchedAt: time,
      receivedAt: null,
      loading: false,
      failure: null,
      snapshot: {
        kind: 'traffic',
        vitals: legacy,
        groups: {},
        groupMetric: 'visitors',
        live: null,
        previous: null,
        current: {
          period: { from: '2026-02-01', to: '2026-02-07' },
          days: [],
          values: { visitors: 1, visits: 2, views: 4, bounce: 0, duration: 20 },
        },
      },
    },
  })
  const report = state.source?.snapshot
  assert.ok(report?.kind === 'traffic')
  await page.route(
    site.origin + '/api/v1/workspaces/' + site.fixture.a + '/sources/monitoring',
    async (route) => {
      const response = await route.fetch()
      assert.ok(response.ok())
      await route.fulfill({ response, json: state })
    },
  )
  await page.goto(site.origin + '/#/uebersicht?tab=besucher&site=' + site.fixture.a)
  await visible('1,32 s')
  await page.getByText(/Für diesen gespeicherten Stand gibt es nur Website-Werte/).waitFor()
  assert.equal(await page.locator('.vv-detail').count(), 0)
  assert.equal(await page.locator('.vv-core meter').count(), 0)
  const unavailable = { count: null, daily: null, devices: null }
  const empty = { count: 0, daily: [], devices: [] }
  report.vitals = Vitals.parse({
    ...legacy,
    count: null,
    details: {
      lcp: { count: null, daily: [{ date: '2026-02-01', p75: 2400 }], devices: null },
      inp: empty,
      cls: { ...empty, count: 1 },
      fcp: unavailable,
      ttfb: unavailable,
    },
  })
  await page.reload()
  const detail = page.locator('.vv-detail')
  const metric = (name: string) =>
    page.locator('.vv-summary').getByRole('button', { name: new RegExp(name) })
  await detail.getByText('1,32 s', { exact: true }).waitFor()
  assert.match(await detail.innerText(), /Anzahl unbekannt/)
  await detail.getByRole('button', { name: 'Geräte' }).click()
  assert.match(await detail.innerText(), /nicht verfügbar/)
  await metric('INP').click()
  assert.match(await detail.innerText(), /Keine Messung/)
  assert.match(await detail.innerText(), /keine Geräteart/)
  await metric('FCP').click()
  assert.match(await detail.innerText(), /Kein P75 verfügbar/)
  await detail.getByRole('button', { name: 'Tagesverlauf' }).click()
  assert.match(await detail.innerText(), /nicht verfügbar/)
  await metric('CLS').click()
  assert.equal(await detail.locator('.vv-context .figure').innerText(), '0')
  assert.match(await detail.innerText(), /keine Tageswerte/)
  assert.equal(await detail.getByRole('slider').count(), 0)
  await verifyLayout(page, 'Older vitals snapshot')
  await accessibility(page)
  p.clean()
})
