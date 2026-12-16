import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addReading } from '@crawlfoundry/core'
import { processKeywordOrder } from '@crawlfoundry/core/worker'
import { exampleRates, orderFixture } from '../keyword-orders.ts'
import { clock, metrics } from '../keyword-supplier.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'

await test('a desktop check can show mobile volume without saving, tracking or ordering a term', async () => {
  const rates = exampleRates()
  await using p = await product({ keywordRates: rates })
  const { site, page, click, visible } = p
  await using t = await orderFixture(rates, site)
  const { owner, a } = site.fixture
  const [rose, tulip, lily] = await t.add(['Rosen', 'Tulpen', 'Lilien'])
  assert.ok(rose && tulip && lily)
  const worker = await t.worker()
  const age = 10 * 86400000
  const at = clock(-age)
  for (const term of [rose, lily]) {
    const quote = await t.offer([term])
    const { id, workspaceId, organizationId } = quote
    assert.equal((await t.order(quote)).status, 202)
    const status = await processKeywordOrder(
      worker,
      { v: 1, id, workspaceId, organizationId },
      {
        rates,
        simulate: (request) => Promise.resolve(metrics(request, { at, incomplete: term === lily })),
      },
    )
    assert.equal(status, term === rose ? 'completed' : 'partial')
  }
  await addReading(site.db, owner, a, {
    id: tulip.id,
    reading: {
      kind: 'metrics',
      source: 'manual',
      costCents: 0,
      observedAt: Date.now() - age,
      value: {
        volume: 95,
        competition: 50,
        cpc: { currency: 'EUR', minor: 25 },
        intent: 'informational',
        difficulty: 62,
        trend: [{ month: '2025-01-01', volume: 95 }],
      },
    },
  })
  await addReading(site.db, owner, a, {
    id: rose.id,
    reading: {
      kind: 'serp',
      source: 'file',
      costCents: 0,
      observedAt: Date.now() - age,
      value: {
        depth: 1,
        results: [{ organic: 1, absolute: 1, url: 'https://garten.example/', title: null }],
      },
    },
  })
  const writes: string[] = []
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      /\/keywords\/(?:quotes|orders|modify|readings|import)$/.test(request.url())
    )
      writes.push(request.url())
  })
  await page.goto(site.origin + '/#/keywords?site=' + a)
  await click('Keyword-Liste prüfen')
  await visible('garten.example · Google · Deutschland · Deutsch · Desktop')
  await page.getByLabel('Ein Suchbegriff pro Zeile').fill('rosen\nTulpen\nLilien\nDahlien')
  const url = site.origin + '/api/v1/workspaces/' + a + '/keywords/' + rose.id
  const pending = Promise.withResolvers<void>()
  await page.route(
    url,
    async (route) => {
      await pending.promise
      await route.abort()
    },
    { times: 1 },
  )
  const run = page.getByRole('button', { name: 'Einmalig prüfen', exact: true })
  await run.press('Enter')
  try {
    await visible('Wird geladen …')
  } finally {
    pending.resolve()
  }
  await click('Erneut versuchen')
  const hint = 'Aus „Mobil“ übernommen. Das Suchvolumen gilt für beide Geräte.'
  await visible(hint)
  const table = page.getByRole('table', { name: 'Einmalig prüfen' })
  const row = table.getByRole('row').filter({ hasText: /rosen/i })
  assert.match(await row.getByRole('cell').nth(1).innerText(), /^40\s/)
  assert.equal(await table.getByText('Noch nicht gespeichert').count(), 4)
  assert.equal(await table.getByText(hint).count(), 1)
  assert.equal(await table.getByRole('button').count(), 0)
  assert.equal(await page.getByRole('button', { name: 'Daten abrufen' }).count(), 0)
  await verifyLayout(page, 'mobile volume on desktop')
  const period = page.locator('#period-header select')
  await period.selectOption('7')
  assert.equal(await table.getByText(hint).count(), 0)
  await period.selectOption('60')
  await visible(hint)
  await click('Sprache wechseln · EN')
  await visible('From “Mobile”. Search volume applies to both devices.')
  await page.setViewportSize({ width: 375, height: 900 })
  await verifyLayout(page, 'shared search volume at 375px')
  await accessibility(page)
  assert.deepEqual(writes, [])
  assert.equal((await t.db.query("SELECT FROM data.keyword WHERE device='desktop'")).rowCount, 0)
  p.clean()
})
