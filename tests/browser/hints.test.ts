// Tips look the same everywhere: the browser never shows one of its own, and a bought value names
// who measured it and when, also with a single supplier.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Library, MutationResult } from '@crawlfoundry/contracts/keywords'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'
import { shot } from './ranking-fixture.ts'

const observedAt = Date.parse('2026-12-03T10:00:00Z')
const trend = Array.from({ length: 12 }, (_, i) => ({
  month: `2026-${String(i + 1).padStart(2, '0')}-01`,
  volume: 1000 + 100 * i,
}))
const value = {
  ...{ volume: 5400, difficulty: 34, intent: 'commercial' as const, competition: 40 },
  ...{ cpc: { minor: 85, currency: 'EUR' }, trend },
}

await test('a value names its source and its day, and no title is left to the browser', async () => {
  await using p = await product({}, undefined, undefined, { open: false })
  const { page, site } = p
  const owner = await featureClient(site, 'owner')
  const { ids } = MutationResult.parse(
    await ok(
      await owner.call('keywords/import', {
        ...{ market: 'DE', language: 'de', device: 'desktop', engine: 'google', location: null },
        ...{ tracked: false, maximumCents: 0, source: 'manual', list: null },
        entries: ['hochbeet kaufen', 'gartenschere'].map((phrase) => ({ phrase, topic: null })),
      }),
    ),
  )
  const reading = { kind: 'metrics', source: 'manual', costCents: 0, observedAt, value }
  await ok(await owner.call('keywords/readings', { id: ids[0]!, reading }))
  // The same figures as a purchase stores them.
  await page.route('**/api/v1/workspaces/*/keywords/search', async (route) => {
    const response = await route.fetch()
    const data = Library.parse(await response.json())
    const items = data.items.map((row) =>
      row.metrics
        ? { ...row, metrics: { ...row.metrics, source: 'provider' as const, costCents: null } }
        : row,
    )
    await route.fulfill({ response, json: { ...data, items } })
  })
  await page.goto(site.origin + '/#/datenbank?site=' + site.fixture.a)
  const main = page.getByRole('main')
  const row = main.getByRole('row').filter({ hasText: 'hochbeet kaufen' })
  const tip = page.getByRole('tooltip')
  const lines = async () => (await tip.innerText()).split(/\s*\n\s*/)

  await row.getByText('5.400', { exact: true }).hover()
  assert.deepEqual(await lines(), ['Suchvolumen im Monat', 'DataForSEO', '5.400', '03.12.2026'])
  await shot(page, 'tip-volume', false)
  await row.locator('.kt-col-change .kt-delta').hover()
  await tip.getByText('Dez. 26').waitFor()
  assert.deepEqual((await lines()).slice(1), [
    ...['Dez. 26', '2.100', 'Nov. 26', '2.000', 'DataForSEO · 03.12.2026'],
  ])

  // Every point of the small course says its month and its value.
  const points = row.locator('.kt-spark-point')
  assert.equal(await points.count(), 12)
  await points.nth(3).hover()
  await tip.getByText('Apr. 26 · 1.300').waitFor()
  assert.deepEqual(await lines(), ['Apr. 26 · 1.300', 'DataForSEO · 03.12.2026'])
  await shot(page, 'tip-course', false)
  await points.nth(4).hover()
  await tip.getByText('Mai 26 · 1.400').waitFor()
  assert.equal(await points.nth(4).locator('title').textContent(), '')
  assert.match((await points.nth(3).locator('title').textContent()) ?? '', /^Apr\. 26/)

  // A button with a title alone keeps its name and gets its title back.
  const columns = main.locator('button[title]:not([aria-hidden="true"])').first()
  const name = await columns.getAttribute('title')
  assert.ok(name)
  const button = main.getByRole('button', { name, exact: true }).first()
  await button.hover()
  await tip.getByText(name, { exact: true }).waitFor()
  assert.equal(await button.getAttribute('title'), '')
  await page.keyboard.press('Escape')
  await tip.waitFor({ state: 'hidden' })
  await page.mouse.move(0, 0)
  assert.equal(await button.getAttribute('title'), name)
  p.clean()
})
