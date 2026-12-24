import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { ConnectResult, PeriodResult } from '@crawlfoundry/contracts/sources'
import { analyticsFixture } from '../tracking.ts'
import { ok, featureClient } from '../features.ts'
import { addClient } from './clients.ts'
import { product } from './product.ts'
import { periodLoads, periodPicker, periodsSettled, type Span } from './period.ts'

// The owner's real case: reports for 7, 30, 90 and 365 days are stored, none for 180
// or 480 days. Every step shows figures at once and looks the same, a missing report
// loads itself once in the background.
await test('all six dashboard steps show stored figures in one layout and load a missing report once', async () => {
  const { providers, calls } = analyticsFixture()
  await using p = await product(providers)
  const { site, page, context, screens } = p
  const client = await addClient(page, site.origin, site.fixture.org, 'Gartenbau', [site.fixture.a])
  const owner = await featureClient(site, 'owner')
  const result = ConnectResult.parse(
    await ok(
      await owner.call('sources/connect', { request: randomUUID(), input: { provider: 'tracking' } }),
    ),
  )
  assert.ok(result.ok && result.state.source)
  const history = async () =>
    (await owner.dashboard()).sites.find((row) => row.workspaceId === site.fixture.a)?.indicators
      ?.traffic?.history
  const info = await history()
  assert.ok(info?.canRefresh)
  for (const span of [7, 30, 90, 365]) {
    const stored = PeriodResult.parse(
      await ok(
        await owner.call('sources/period', {
          feature: 'monitoring',
          key: info.key,
          span,
          refresh: true,
        }),
      ),
    )
    assert.equal(stored.issue, null, String(span))
  }
  const spans = (await history())?.saved.map((row) => row.span)
  assert.deepEqual(spans, [7, 30, 90, 365])

  const loads = periodLoads(page)
  const main = page.getByRole('main')
  const cards = main.locator('.db-summaries')
  const visitors = cards.getByRole('button', { name: /Besucher/ })
  const registry = main.locator('.db-registry')
  const tools = registry.locator('.db-tools')
  const fetch = tools.getByRole('button', { name: 'Messwerte abrufen' })
  const period = periodPicker(page)
  const settled = () => periodsSettled(page)
  const box = async (target: ReturnType<typeof main.locator>) => {
    const rect = await target.boundingBox()
    assert.ok(rect)
    return [rect.x, rect.y, rect.width, rect.height].map(Math.round)
  }
  // What must not move between the steps: cards, tool row with its one button, table head.
  const geometry = async () => ({
    cards: await box(cards),
    visitors: await box(visitors),
    tools: await box(tools),
    fetch: await box(fetch),
    head: await box(registry.locator('.db-labels')),
    labels: await visitors.locator('.db-values > span > span').allInnerTexts(),
    columns: (await registry.locator('.db-labels').innerText()).split('\n'),
  })
  const stored = calls.length
  await page.goto(site.origin + '/#/dashboard')
  await registry.getByText('1:15').waitFor()
  const reference = await geometry()
  assert.deepEqual(reference.labels, ['Besucher', 'Seitenaufrufe'])
  const steps: Span[] = [7, 30, 90, 180, 365, 480]
  for (const step of steps) {
    await period.choose(step)
    if (step !== 30) await page.waitForURL(new RegExp('(?:zeit|period)=' + step))
    // Figures are there at once, also where the step's own report is missing.
    await registry.getByText('1:15').waitFor()
    await main.getByText('1 von 2 Websites').first().waitFor()
    assert.deepEqual(await visitors.locator('.db-values b').allInnerTexts(), ['1', '6'], String(step))
    assert.doesNotMatch(await visitors.innerText(), /Keine Daten|Besuche\b/, String(step))
    assert.equal(await main.locator('.db-period').count(), 0, String(step))
    assert.equal(await tools.getByText(/Abgerufen am/).count(), 0, String(step))
    assert.equal(await tools.getByRole('button', { name: /abrufen/ }).count(), 1, String(step))
    assert.match((await fetch.getAttribute('title')) ?? '', /^Abgerufen am /, String(step))
    assert.match(await visitors.locator('.db-window').innerText(), /\d/, String(step))
    assert.deepEqual(await geometry(), reference, String(step))
    if (step === 480) await screens('dashboard-step-480')
    await settled()
    assert.deepEqual(await geometry(), reference, step + ' after loading')
  }
  // Only the two steps without a stored report were loaded, once each, and only for
  // the connected website.
  assert.deepEqual(loads, [
    { site: site.fixture.a, feature: 'monitoring', span: 180 },
    { site: site.fixture.a, feature: 'monitoring', span: 480 },
  ])
  assert.ok(calls.length > stored)
  const loaded = calls.length
  // The loaded steps are stored now: going through them again costs nothing.
  for (const step of steps) {
    await period.choose(step)
    await registry.getByText('1:15').waitFor()
    await settled()
    assert.equal(await visitors.locator('.db-mark').count(), 0, String(step))
  }
  await page.reload()
  await registry.getByText('1:15').waitFor()
  await settled()
  assert.equal(loads.length, 2)
  assert.equal(calls.length, loaded)
  await period.choose(480)
  await registry.getByText('1:15').waitFor()
  await screens('dashboard-step-stored')

  // The page of a client reads the same reports and keeps its head the same way.
  const org = await context.newPage()
  org.setDefaultTimeout(20_000)
  const elsewhere = periodLoads(org)
  const table = org.locator('.cu-table')
  const tabs = org.locator('.cu-tabs')
  const shape: number[][] = []
  for (const step of steps) {
    await org.goto(site.origin + '/o/studio-nord/clients?client=' + client + '&period=' + step)
    await table.getByText('1:15').waitFor()
    assert.equal(await org.locator('.db-period').count(), 0, String(step))
    assert.doesNotMatch(await tabs.innerText(), /Besuche\b/, String(step))
    const rect = await tabs.boundingBox()
    assert.ok(rect)
    shape.push([rect.x, rect.y, rect.width, rect.height].map(Math.round))
  }
  assert.equal(new Set(shape.map(String)).size, 1, shape.join(' | '))
  await periodsSettled(org)
  assert.deepEqual(elsewhere, [])
  assert.equal(loads.length, 2)
  assert.equal(calls.length, loaded)
  await org.close()

  // Loading ends for good: half a minute later nothing was asked again, no mark turns.
  // A stored report that the source refreshed after is not a new state to load.
  const requests: string[] = []
  page.on('request', (req) => {
    if (req.url().endsWith('/sources/period') && req.postData()?.includes('"refresh":true'))
      requests.push(req.url())
  })
  await page.clock.install()
  await page.reload()
  await period.choose(480)
  await registry.getByText('1:15').waitFor()
  await settled()
  for (let turn = 0; turn < 3; turn++) {
    // A new answer of the server draws the page again, as it does in a real half minute.
    const answer = page.waitForResponse('**/api/v1/dashboard')
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await answer
    await page.clock.runFor(10_000)
    await settled()
  }
  assert.deepEqual(requests, [])
  assert.equal(await main.locator('[data-mark="loading"]').count(), 0)
  assert.equal(loads.length, 2)
  assert.equal(calls.length, loaded)
  p.clean()
})
