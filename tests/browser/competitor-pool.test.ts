// The competitor pool in the browser against the real server and database:
// the same panel in the competitor analysis and in rankings, suggestions from
// tracked result lists with their evidence, taking, hiding, paging, and a host
// taken on one surface shows on the other.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { MutationResult } from '@crawlfoundry/contracts/keywords'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'
import { accessibility, verifyLayout } from './checks.ts'

await test('competitor pool: one pool for the analysis and rankings', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page } = p
  const owner = await featureClient(site, 'owner')
  const now = Date.now() - 4000
  // Twelve rivals rank on both tracked keywords, the own site on one.
  const rivals = Array.from({ length: 12 }, (_, i) => `rival${String(i + 1).padStart(2, '0')}.example`)
  const terms = MutationResult.parse(
    await ok(
      await owner.call('keywords/import', {
        market: 'DE',
        language: 'de',
        device: 'desktop',
        engine: 'google',
        location: null,
        source: 'manual',
        list: null,
        tracked: true,
        maximumCents: 0,
        entries: [
          { phrase: 'Rosen schneiden', topic: null },
          { phrase: 'Rosen düngen', topic: null },
        ],
      }),
    ),
  )
  for (const [index, own] of [true, false].entries()) {
    const hosts = own ? ['garten.example', ...rivals] : rivals
    await ok(
      await owner.call('keywords/readings', {
        id: terms.ids[index],
        reading: {
          kind: 'serp',
          costCents: 0,
          source: 'manual',
          observedAt: now,
          value: {
            depth: hosts.length,
            results: hosts.map((name, i) => ({
              absolute: i + 1,
              organic: i + 1,
              url: 'https://www.' + name + '/guide',
              title: null,
            })),
          },
        },
      }),
    )
  }
  // The worker computes host sums and suggestions within a minute.
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  try {
    await admin.query('SELECT data.rank_maintain()')
  } finally {
    await admin.end()
  }

  // Competitor analysis: empty pool, twelve suggestions on two pages.
  await page.goto(site.origin + '/#/domains?site=' + site.fixture.a)
  const pool = page.locator('.cp-pool')
  await pool.getByRole('heading', { name: 'Wettbewerber-Pool' }).waitFor()
  await pool.getByRole('button', { name: 'Im Pool 0/10' }).waitFor()
  await pool.getByText('Noch keine Wettbewerber im Pool', { exact: false }).waitFor()
  await pool.getByRole('button', { name: 'Vorschläge 12' }).click()
  const rows = pool.locator('tbody tr')
  await rows.nth(9).waitFor()
  assert.equal(await rows.count(), 10)
  // Evidence: both keywords, one shared with the own site, full overlap.
  const first = rows.filter({ hasText: 'rival01.example' })
  await first.getByText('100 %').waitFor()
  await pool.getByRole('button', { name: 'Weiter' }).click()
  await pool.getByText('Seite 2 von 2').waitFor()
  await rows.nth(2).waitFor({ state: 'detached' })
  assert.equal(await rows.count(), 2)
  await pool.getByRole('button', { name: 'Vorherige Seite' }).click()
  await verifyLayout(page, 'pool suggestions')
  await accessibility(page)

  await pool.getByRole('button', { name: 'rival01.example in den Pool aufnehmen' }).click()
  // With a first competitor the analysis opens. The pool stays one click away in a modal.
  await page.getByRole('button', { name: 'Wettbewerber 1/10' }).click()
  const managed = page.getByRole('dialog', { name: 'Wettbewerber-Pool' }).locator('.cp-pool')
  const listed = managed.locator('tbody tr')
  await managed.getByRole('button', { name: 'Vorschläge 11' }).click()
  await listed.nth(9).waitFor()
  // The window says its title once and shows every row without a scroll bar.
  const frame = page.getByRole('dialog', { name: 'Wettbewerber-Pool' })
  assert.equal(await frame.getByRole('heading', { name: 'Wettbewerber-Pool' }).count(), 1)
  const figure = frame.getByRole('columnheader', { name: 'Sichtbarkeit' })
  for (const [width, height] of [
    [1440, 900],
    [1280, 720],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height })
    await verifyLayout(page, 'pool window ' + width)
    const hidden = await frame.evaluate((box) => [
      box.scrollWidth - box.clientWidth,
      box.scrollHeight - box.clientHeight,
    ])
    assert.ok(
      hidden.every((size) => size <= 1),
      'the pool window scrolls at ' + width + ': ' + hidden.join(', '),
    )
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  await figure.waitFor()
  await managed.getByRole('button', { name: 'rival02.example ausblenden' }).click()
  await managed.getByRole('button', { name: 'Vorschläge 10' }).waitFor()
  await managed.getByRole('button', { name: 'Ausgeblendet 1' }).click()
  await listed.filter({ hasText: 'rival02.example' }).waitFor()
  await managed.getByRole('button', { name: 'Im Pool 1/10' }).click()
  await listed.filter({ hasText: 'rival01.example' }).waitFor()
  await page.keyboard.press('Escape')

  // Rankings: the same pool, the taken host is a fixed competitor there.
  await page.goto(site.origin + '/')
  const nav = page.getByRole('navigation', { name: 'Navigation' }).first()
  const overview = await nav.getByRole('link', { name: 'Übersicht', exact: true }).getAttribute('href')
  assert.ok(overview)
  await page.goto(site.origin + overview + '/rankings')
  // Areas without room beside the actions wait behind "Mehr", which then names the open one.
  const areas = page.locator('main .page-bar > .tabs')
  await areas.getByRole('button', { name: 'Mehr' }).click()
  await areas.getByRole('menuitem', { name: 'Wettbewerber' }).click()
  await areas.getByRole('button', { name: 'Wettbewerber', expanded: false }).waitFor()
  const shared = page.locator('.cp-pool')
  await shared.getByRole('button', { name: 'Im Pool 1/10' }).waitFor()
  await shared.locator('tbody tr').filter({ hasText: 'rival01.example' }).waitFor()
  await page.locator('.rk-ahead-list').getByText('rival01.example').waitFor()
  await verifyLayout(page, 'pool in rankings')
  await page.screenshot({
    path: '.agent-work/staging/browser/competitor-pool-rankings.png',
    fullPage: true,
  })
  await shared.getByRole('button', { name: 'Vorschläge 10' }).click()
  await shared.getByRole('button', { name: 'rival03.example in den Pool aufnehmen' }).click()
  await shared.getByRole('button', { name: 'Im Pool 2/10' }).waitFor()
  await shared.getByRole('button', { name: 'Im Pool 2/10' }).click()
  await shared.getByRole('button', { name: 'rival01.example aus dem Pool entfernen' }).click()
  await shared.getByRole('button', { name: 'Im Pool 1/10' }).waitFor()

  // Back in the analysis: the change made in rankings is there.
  await page.goto(site.origin + '/#/domains?site=' + site.fixture.a)
  await page.getByRole('button', { name: 'Wettbewerber 1/10' }).click()
  await managed.getByRole('button', { name: 'Im Pool 1/10' }).click()
  await listed.filter({ hasText: 'rival03.example' }).waitFor()
  assert.equal(await listed.filter({ hasText: 'rival01.example' }).count(), 0)
  await p.screens('competitor-pool')
})
