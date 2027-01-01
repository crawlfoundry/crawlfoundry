// The competitor pool in the browser against the real server and database:
// the same panel in the competitor analysis and in rankings, suggestions from
// tracked result lists with their evidence, taking, hiding, undoing, paging, and a host
// taken on one surface shows on the other.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import type { Page } from 'playwright'
import { MutationResult } from '@crawlfoundry/contracts/keywords'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'
import { accessibility, verifyLayout, windowEverywhere } from './checks.ts'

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

  // Competitor analysis: without a competitor the twelve suggestions go first, on two pages.
  await page.goto(site.origin + '/#/domains?site=' + site.fixture.a)
  const pool = page.locator('.cp-pool')
  await pool.getByRole('heading', { name: 'Wettbewerber', exact: true }).waitFor()
  const rows = pool.getByRole('list', { name: 'Vorschläge' }).getByRole('listitem')
  await rows.nth(9).waitFor()
  assert.equal(await rows.count(), 10)
  // Evidence: both keywords, one shared with the own site, full overlap.
  await rows.filter({ hasText: 'rival01.example' }).getByText('100 %', { exact: true }).waitFor()
  await pool.getByRole('button', { name: 'Nächste Seite' }).click()
  await rows.nth(2).waitFor({ state: 'detached' })
  assert.equal(await rows.count(), 2)
  await pool.getByRole('button', { name: 'Vorherige Seite' }).click()
  await rows.nth(9).waitFor()
  await verifyLayout(page, 'pool suggestions')
  await accessibility(page)
  await pictures(page, 'wettbewerber-seite')
  // Ten places wait beside them, all of them free.
  await pool.getByRole('button', { name: /^Dabei/ }).click()
  assert.equal(await pool.getByRole('list', { name: 'Dabei' }).locator('.cp-free').count(), 10)
  await pool.getByRole('button', { name: /^Vorschläge/ }).click()

  await pool.getByRole('button', { name: 'rival01.example aufnehmen' }).click()
  // With a first competitor the analysis opens. The pool stays one click away in a window.
  await page.getByRole('button', { name: 'Wettbewerber 1/10' }).click()
  const frame = page.getByRole('dialog', { name: 'Wettbewerber', exact: true })
  const own = frame.getByRole('list', { name: 'Dabei' })
  const offered = frame.getByRole('list', { name: 'Vorschläge' })
  const said = frame.locator('.win-say')
  const field = frame.getByRole('textbox', { name: 'Domain des Wettbewerbers' })
  await offered.getByRole('listitem').nth(9).waitFor()
  assert.ok(await field.evaluate((input) => input === document.activeElement))
  // The window says its title once and shows every row without a scroll bar.
  assert.equal(await frame.getByRole('heading', { name: 'Wettbewerber', exact: true }).count(), 1)
  await accessibility(page)
  await windowEverywhere(page, 'wettbewerber')
  const size = await frame.boundingBox()

  // Every change is stored at once and can be taken back at the same place.
  await offered.getByRole('button', { name: 'rival02.example ausblenden' }).click()
  await said.getByText('rival02.example ausgeblendet').waitFor()
  assert.equal(await offered.getByText('rival02.example').count(), 0)
  await said.getByRole('button', { name: 'Rückgängig' }).click()
  await offered.getByText('rival02.example').waitFor()
  await offered.getByRole('button', { name: 'rival02.example ausblenden' }).click()
  await frame.getByRole('button', { name: /^Ausgeblendet/ }).click()
  const hidden = frame.getByRole('list', { name: 'Ausgeblendet' })
  await hidden.getByText('rival02.example').waitFor()
  await windowEverywhere(page, 'wettbewerber-ausgeblendet')
  await frame.getByRole('button', { name: /^Vorschläge/ }).click()
  // Typing answers beside the field, a typed host is taken in with Enter.
  await field.fill('garten.example')
  await frame.getByText('Das ist deine eigene Website.').waitFor()
  await field.fill('rival01.example')
  await frame.locator('.cp-answer').filter({ hasText: /\S/ }).waitFor()
  assert.equal(await frame.getByRole('button', { name: 'Aufnehmen', exact: true }).isDisabled(), true)
  await field.fill('https://www.neu.example/preise')
  await field.press('Enter')
  await own.getByText('neu.example').waitFor()
  assert.equal(await field.inputValue(), '')
  assert.ok(await field.evaluate((input) => input === document.activeElement))
  await said.getByRole('button', { name: 'Rückgängig' }).click()
  await own.getByText('neu.example').waitFor({ state: 'detached' })
  // A change that is not stored says so in its button and in the foot, and nothing moves.
  await page.route('**/competitors/pool', (route) =>
    route.request().method() === 'GET' ? route.continue() : route.abort(),
  )
  await offered.getByRole('button', { name: 'rival03.example aufnehmen' }).click()
  await frame.locator('.win-say[data-tone=bad]').waitFor()
  await windowEverywhere(page, 'wettbewerber-fehler')
  await page.unroute('**/competitors/pool')
  // With ten competitors no further one fits, and the buttons say why.
  for (let i = 3; i <= 11; i++) {
    const name = `rival${String(i).padStart(2, '0')}.example`
    await offered.getByRole('button', { name: name + ' aufnehmen' }).click()
    await own.getByText(name).waitFor()
  }
  await frame.getByText('10 von 10', { exact: true }).waitFor()
  assert.equal(
    await offered
      .getByRole('button', { name: /^Alle 10 Plätze/ })
      .first()
      .isDisabled(),
    true,
  )
  assert.deepEqual(await frame.boundingBox(), size)
  await windowEverywhere(page, 'wettbewerber-voll')
  for (let i = 3; i <= 11; i++) {
    const name = `rival${String(i).padStart(2, '0')}.example`
    await own.getByRole('button', { name: name + ' entfernen' }).click()
    await own.getByText(name).waitFor({ state: 'detached' })
  }
  await page.keyboard.press('Escape')
  await frame.waitFor({ state: 'hidden' })

  // Rankings: the same pool, the taken host is a fixed competitor there.
  await page.goto(site.origin + '/')
  const nav = page.getByRole('navigation', { name: 'Navigation' }).first()
  const overview = await nav.getByRole('link', { name: 'Übersicht', exact: true }).getAttribute('href')
  assert.ok(overview)
  await page.goto(site.origin + overview + '/rankings')
  // The title stands in the top bar, so every area has room beside the actions.
  const areas = page.locator('main .page-bar > .tabs')
  // Beside the tools of the head the row has no room for every tab.
  await areas.getByRole('button', { name: 'Mehr' }).click()
  await page.getByRole('menuitem', { name: 'Wettbewerber', exact: true }).click()
  const shared = page.locator('.cp-pool')
  // Beside the ranking there is room for one list at a time.
  const list = (name: string) => shared.getByRole('list', { name })
  const show = async (name: string) => {
    const tab = shared.getByRole('button', { name: new RegExp('^' + name) })
    if (await tab.count()) await tab.click()
  }
  await show('Dabei')
  await list('Dabei').getByText('rival01.example').waitFor()
  await page.locator('.rk-ahead-list').getByText('rival01.example').waitFor()
  await verifyLayout(page, 'pool in rankings')
  await page.screenshot({
    path: '.agent-work/staging/browser/competitor-pool-rankings.png',
    fullPage: true,
  })
  await show('Vorschläge')
  await shared.getByRole('button', { name: 'rival03.example aufnehmen' }).click()
  await show('Dabei')
  await list('Dabei').getByText('rival03.example').waitFor()
  await shared.getByRole('button', { name: 'rival01.example entfernen' }).click()
  await list('Dabei').getByText('rival01.example').waitFor({ state: 'detached' })

  // Back in the analysis: the change made in rankings is there.
  await page.goto(site.origin + '/#/domains?site=' + site.fixture.a)
  await page.getByRole('button', { name: 'Wettbewerber 1/10' }).click()
  await own.getByText('rival03.example').waitFor()
  assert.equal(await own.getByText('rival01.example').count(), 0)
  await p.screens('competitor-pool')
  await page.keyboard.press('Escape')

  // Who may only read sees both lists and why nothing can be changed.
  const signed = await page.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'reader' },
  })
  assert.equal(signed.status(), 200)
  await page.goto(site.origin + '/#/domains?site=' + site.fixture.a)
  await page.getByRole('button', { name: 'Wettbewerber 1/10' }).click()
  await frame.getByText('Ändern darf, wer diese Website verwaltet.').waitFor()
  await own.getByText('rival03.example').waitFor()
  assert.equal(await frame.getByRole('textbox').count(), 0)
  assert.equal(
    await frame.getByRole('button', { name: / (aufnehmen|entfernen|ausblenden)$/ }).count(),
    0,
  )
  assert.deepEqual(await frame.boundingBox(), size)
  await windowEverywhere(page, 'wettbewerber-lesen')
})

// A page in the sizes of the windows. Pictures are for people and taken only on request.
async function pictures(page: Page, name: string) {
  if (!process.env.CF_SHOTS) return
  await page.screenshot({ path: `.agent-work/staging/browser/fenster-${name}-1440-hell.png` })
}
