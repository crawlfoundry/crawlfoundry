import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { ConnectResult } from '@crawlfoundry/contracts/sources'
import { analyticsFixture } from '../tracking.ts'
import { ok, featureClient } from '../features.ts'
import { product } from './product.ts'
import { periodPicker } from './period.ts'

await test('dashboard and organization share saved periods without implicit refreshes', async () => {
  const { providers, calls, state } = analyticsFixture()
  await using p = await product(providers)
  const { site, page, context, screens, click, visible } = p
  const owner = await featureClient(site, 'owner')
  const result = ConnectResult.parse(
    await ok(
      await owner.call('sources/connect', { request: randomUUID(), input: { provider: 'tracking' } }),
    ),
  )
  assert.ok(result.ok && result.state.source)
  const path = site.origin + '/#/dashboard'
  const pull = page.getByRole('button', { name: 'Zeitraum abrufen' })
  const period = periodPicker(page)
  const registry = page.locator('.db-registry')
  const org = await context.newPage()
  org.setDefaultTimeout(9000)
  const before = calls.length
  await org.goto(site.origin + '/#/org?org=' + site.fixture.org + '&zeit=480')
  await org.getByRole('button', { name: 'Zeitraum abrufen' }).waitFor()
  await page.reload()
  await registry.getByText('1:15').waitFor()
  await period.choose(480)
  await page.waitForURL(/(?:zeit|period)=480/)
  await pull.waitFor()
  assert.equal(calls.length, before)
  // The stored month stays on the page as partial coverage of the longer window.
  await registry.getByText('1:15').waitFor()
  assert.doesNotMatch(await page.getByRole('main').innerText(), /Beispieldaten/)
  await screens('dashboard-period-new')
  await pull.press('Enter')
  // The partial figures were there before: the fetch is done once its button is gone.
  await pull.waitFor({ state: 'hidden' })
  await registry.getByText('1:15').waitFor()
  await org.locator('.cu-table').getByText('1:15').waitFor()
  const reads = calls.length
  await org.getByRole('button', { name: 'Details für garten.example' }).click()
  await org.locator('.cu-expanded').getByRole('button', { name: 'Zur Auswertung' }).click()
  await org.waitForURL(/(?:uebersicht|overview).*(?:zeit|period)=480/)
  assert.equal(await periodPicker(org).selected(), 480)
  await org.locator('.monitor-plot').waitFor()
  assert.equal(calls.length, reads)
  await org.close()
  await pull.waitFor({ state: 'hidden' })
  const received = calls.length
  assert.ok(received > before)
  await page.reload()
  await registry.getByText('1:15').waitFor()
  assert.equal(await period.selected(), 480)
  assert.equal(calls.length, received)
  await screens('dashboard-period-measured')
  await period.choose(180)
  await pull.waitFor()
  await page.getByRole('combobox', { name: 'Website filtern' }).selectOption(site.fixture.b)
  await pull.waitFor({ state: 'hidden' })
  assert.equal(calls.length, received)
  await page.getByRole('combobox', { name: 'Website filtern' }).selectOption(site.fixture.a)
  state.down = true
  await pull.click()
  await page.getByText(/Der Dienst ist gerade nicht erreichbar/).waitFor()
  // A failed fetch leaves the stored days where they are.
  await registry.getByText('1:15').waitFor()
  state.down = false
  const after = calls.length
  await click('Sprache wechseln · EN')
  await visible('Fetch period')
  await click('Change language · DE')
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
  await page.reload()
  await visible('Für diesen Zeitraum kann die Website-Verwaltung Messwerte abrufen.')
  assert.equal(await pull.count(), 0)
  await period.choose(480)
  await registry.getByText('1:15').waitFor()
  assert.equal(calls.length, after)
  await ok(await owner.call('sources/disconnect', { feature: 'monitoring', id: result.state.source.id }))
  await visible('Beispieldaten · Alpenrad')
  assert.doesNotMatch(await registry.innerText(), /1:15/)
  p.clean()
})
