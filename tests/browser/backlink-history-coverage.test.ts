import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DataSources, SuppliedData } from '@crawlfoundry/contracts/data-suppliers'
import { LinkData } from '@crawlfoundry/contracts/link-report'
import { periodPicker } from './period.ts'
import { product } from './product.ts'

async function coverage(span: 30 | 180) {
  await using p = await product()
  const { page, site } = p
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  assert.ok(release)
  const headers = { 'X-Crawl-Release': release }
  const sources = DataSources.parse({
    second: true,
    kinds: SuppliedData.options.map((kind) => ({ kind, leading: 'seranking', own: null })),
  })
  await page.route('**/api/v1/workspaces/*/data-sources', (route) =>
    route.fulfill({ headers, json: sources }),
  )
  const observedAt = Date.now()
  const rows = Array.from({ length: 100 }, (_, i) => ({
    date: new Date(observedAt - (99 - i) * 86400000).toISOString().slice(0, 10),
    new: 2,
    lost: 1,
  }))
  await page.route('**/api/v1/workspaces/*/links/data?*', (route) => {
    const json = LinkData.parse({
      domain: new URL(route.request().url()).searchParams.get('domain'),
      supplier: 'seranking',
      summary: null,
      links: null,
      domains: null,
      anchors: null,
      history: { listId: 'a'.repeat(64), observedAt, total: 100, skipped: 0, rows, nextCursor: null },
      missing: ['summary', 'links', 'domains', 'anchors'],
    })
    return route.fulfill({ headers, json })
  })
  await page.goto(site.origin + '/#/backlinks?site=' + site.fixture.a)
  const cell = page.locator('.bl2-course .bl2-cell:has(.bl2-pair-values)')
  await cell.locator('.bl2-up').filter({ hasText: /^60$/ }).waitFor()
  if (span === 180) {
    await periodPicker(page).choose(180)
    await cell.locator('.bl2-up').filter({ hasText: /^198$/ }).waitFor()
  }
  assert.equal(await cell.locator('.bl2-down').textContent(), span === 180 ? '99' : '30')
  return await cell.locator('.bl2-cell-foot').innerText()
}

await test('Kurze Historie im Zeitraum von 180 Tagen', async () => {
  assert.match(
    await coverage(180),
    /\b99\b/u,
    'Die Kachel muss bei 198 neuen und 99 verlorenen Links die 99 erfassten Tage ausweisen',
  )
})

await test('Vollständiger Zeitraum mit 30 Tagen', async () => {
  assert.match(await coverage(30), /\b30\s+Tage\b/u, 'Bei voller Abdeckung gelten alle 30 Tage')
})
