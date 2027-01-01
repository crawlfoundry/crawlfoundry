import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { ConnectResult } from '@crawlfoundry/contracts/sources'
import { analyticsFixture } from '../tracking.ts'
import { ok, featureClient } from '../features.ts'
import { addClient } from './clients.ts'
import { product } from './product.ts'
import { periodLoads, periodPicker, periodsSettled } from './period.ts'
import { switchLanguage } from './language.ts'

// A missing report loads itself: only for a connected free source, only where the
// viewer may fetch, once per stored state, and never as a line of its own.
await test('dashboard and organization share saved periods and load a missing one once', async () => {
  const { providers, calls, state } = analyticsFixture()
  await using p = await product(providers)
  const { site, page, context, screens, visible } = p
  const client = await addClient(page, site.origin, site.fixture.org, 'Gartenbau', [site.fixture.a])
  const owner = await featureClient(site, 'owner')
  const result = ConnectResult.parse(
    await ok(
      await owner.call('sources/connect', { request: randomUUID(), input: { provider: 'tracking' } }),
    ),
  )
  assert.ok(result.ok && result.state.source)
  const path = site.origin + '/#/dashboard'
  const period = periodPicker(page)
  const main = page.getByRole('main')
  const registry = page.locator('.db-registry')
  const visitors = main.locator('.db-summaries').getByRole('button', { name: /Besucher/ })
  const fetch = registry.locator('.db-tools').getByRole('button', { name: 'Messwerte abrufen' })
  const loads = periodLoads(page)
  const none = async () => {
    assert.equal(await main.locator('.db-period').count(), 0)
    assert.equal(
      await page.getByRole('button', { name: /Zeitraum abrufen|Websites abrufen/ }).count(),
      0,
    )
    assert.equal(await fetch.count(), 1)
  }
  const org = await context.newPage()
  org.setDefaultTimeout(20_000)
  const elsewhere = periodLoads(org)
  const before = calls.length
  // The page of a client asks first: it shows the stored month at once and loads
  // the 16 months once for the connected website.
  await org.goto(site.origin + '/o/studio-nord/clients?client=' + client + '&period=480')
  await org.locator('.cu-table').getByText('1:15').waitFor()
  assert.equal(await org.locator('.db-period').count(), 0)
  await periodsSettled(org)
  const long = { site: site.fixture.a, feature: 'monitoring', span: 480 }
  assert.deepEqual(elsewhere, [long])
  const received = calls.length
  assert.ok(received > before)
  // The dashboard reads what the page of the client stored and loads nothing.
  await page.reload()
  await registry.getByText('1:15').waitFor()
  await period.choose(480)
  await page.waitForURL(/(?:zeit|period)=480/)
  await registry.getByText('1:15').waitFor()
  await periodsSettled(page)
  await none()
  assert.equal(await visitors.locator('.db-mark').count(), 0)
  assert.deepEqual(loads, [])
  assert.equal(calls.length, received)
  assert.doesNotMatch(await main.innerText(), /Beispieldaten/)
  await screens('dashboard-period-measured')
  await org.getByRole('button', { name: 'Details für garten.example' }).click()
  await org.locator('.cu-expanded').getByRole('button', { name: 'Zur Auswertung' }).click()
  await org.waitForURL(/(?:uebersicht|overview).*(?:zeit|period)=480/)
  assert.equal(await periodPicker(org).selected(), 480)
  await org.locator('.monitor-plot').waitFor()
  assert.equal(calls.length, received)
  await org.close()
  await page.reload()
  await registry.getByText('1:15').waitFor()
  assert.equal(await period.selected(), 480)
  await periodsSettled(page)
  assert.deepEqual(loads, [])
  assert.equal(calls.length, received)

  // A source that does not answer: the stored days stay, a mark at the card names
  // the reason. No second try for the same state.
  state.down = true
  await period.choose(180)
  await registry.getByText('1:15').waitFor()
  const problem = visitors.locator('[data-mark="warning"]')
  await problem.waitFor()
  assert.match(
    (await problem.getAttribute('title')) ?? '',
    /^garten\.example · .*Dienst ist gerade nicht erreichbar/,
  )
  await registry.getByText('1:15').waitFor()
  await none()
  await screens('dashboard-period-new')
  const half = { ...long, span: 180 }
  assert.deepEqual(loads, [half])
  await page.getByRole('combobox', { name: 'Website filtern' }).selectOption(site.fixture.b)
  await page.getByRole('combobox', { name: 'Website filtern' }).selectOption(site.fixture.a)
  await periodsSettled(page)
  assert.deepEqual(loads, [half])
  state.down = false
  const after = calls.length
  // The one manual button keeps its place and its name in every step and language.
  await switchLanguage(page, 'EN')
  await visible('Fetch measurements')
  assert.equal(await page.getByRole('button', { name: /Fetch period|Fetch for/ }).count(), 0)
  await switchLanguage(page, 'DE')

  // A reader sees the stored days of every step and never starts a load.
  assert.equal(
    (
      await context.request.post(site.origin + '/api/v1/demo', {
        headers: { origin: site.origin },
        data: { profile: 'reader' },
      })
    ).status(),
    200,
  )
  await page.goto(path + '?zeit=180')
  await registry.getByText('1:15').waitFor()
  await periodsSettled(page)
  assert.equal(await main.locator('.db-period').count(), 0)
  assert.equal(await main.getByText(/Website-Verwaltung/).count(), 0)
  await period.choose(480)
  await registry.getByText('1:15').waitFor()
  await periodsSettled(page)
  assert.deepEqual(loads, [half])
  assert.equal(calls.length, after)
  await ok(await owner.call('sources/disconnect', { feature: 'monitoring', id: result.state.source.id }))
  await main.locator('.empty-state').getByRole('heading', { name: 'Noch keine Messdaten' }).waitFor()
  assert.doesNotMatch(await registry.innerText(), /1:15/)
  p.clean()
})
