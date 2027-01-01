import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import type { Page } from 'playwright'
import { Client } from 'pg'
import { openDatabase } from '@crawlfoundry/database'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { policy, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { samples } from '@crawlfoundry/worker/sample'
import { googleFixture } from '../google.ts'
import { googled } from './guide.ts'
import { switchTheme } from './language.ts'
import { product } from './product.ts'

const tabs = [
  ['Übersicht', ''],
  ['Befunde', '/findings'],
  ['Seiten', '/pages'],
  ['Statistiken', '/statistics'],
  ['Leistung', '/performance'],
  ['Strukturierte Daten', '/data'],
  ['Links', '/links'],
  ['Google-Index', '/index'],
  ['Vergleich', '/compare'],
  ['Crawls', '/history'],
] as const

// Left edge and width of the parts of the head that must never move: the title in the path of
// the top bar, the tabs and the tools below it.
const geometry = (page: Page) =>
  page.locator('.page-bar').evaluate((bar) => {
    const box = (part: Element | null) => {
      const rect = part?.getBoundingClientRect()
      return rect ? [Math.round(rect.left), Math.round(rect.width)] : null
    }
    const title = document.querySelector('.trail h1')
    return {
      fit: bar.getAttribute('data-fit'),
      title: box(title),
      whole: !!title && title.scrollWidth <= title.clientWidth,
      tabs: box(bar.querySelector(':scope > .tabs')),
      // The fold button may name the open tab, so only its start counts.
      start: box(bar.querySelector(':scope > .tabs > .btn'))?.[0],
      visible: bar.querySelectorAll(':scope > .tabs > .btn:not(.tabs-over)').length,
      actions: box(bar.querySelector(':scope > .page-actions')),
    }
  })

await test('the Site Audit head stands still on every tab and every tab opens', async () => {
  const { providers } = googleFixture()
  await using p = await product(providers, () => 'fixture-gsc')
  const { page, site, visible } = p
  const { a, owner } = site.fixture
  // Search Console adds the tenth tab, the Google index.
  await page.goto(site.origin + '/#/uebersicht?tab=google&site=' + a)
  await googled(page)
  await visible('rosen pflegen')
  // Two finished runs, so the trend cards have a line to cut.
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  try {
    await authorizedHttps(site, admin, worker)
    const sample = samples(undefined, ({ path }) =>
      Promise.resolve({
        ok: true,
        path,
        html: path === '/' ? '<a href="/rosen">Rosen</a><a href="/rosen/rot">Rot</a>' : '<h1>Rosen</h1>',
        status: 200,
        redirects: 0,
      }),
    )
    for (let run = 0; run < 2; run++) {
      const { operationId } = await startAudit(site.db, owner, a, randomUUID(), {
        mode: 'http',
        pageLimit: 25,
      })
      await processAudit(worker, sample, operationId)
    }
  } finally {
    await admin.end()
    await worker.close()
  }
  await page.goto(site.origin + '/#/audit?site=' + a)
  const nav = page.getByRole('navigation', { name: 'Site Audit' })
  const heading = page.getByRole('heading', { name: 'Site Audit', level: 1 })
  await page.locator('.as-runs').waitFor({ timeout: 40000 })
  const base = new URL(page.url()).pathname.replace(/\/audit.*$/, '/audit')
  const open = async (name: string) => {
    const tab = nav.locator('.btn:not(.tabs-more)').filter({ hasText: new RegExp('^' + name) })
    if (await tab.first().isVisible()) return tab.first().click()
    // Without room the tab waits behind the fold button.
    await nav.locator('.tabs-more').click()
    await nav.getByRole('menuitem', { name: new RegExp('^' + name) }).click()
  }
  const sound = async (name: string) => {
    await heading.waitFor()
    await page.waitForLoadState('networkidle')
    assert.equal(await page.getByText('Dieses Ziel ist nicht verfügbar').count(), 0, name)
    assert.equal(await page.locator('.page-bar .period-picker').count(), 0, name)
  }
  for (const width of [1480, 1100]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto(site.origin + base)
    await sound('start ' + width)
    const first = await geometry(page)
    assert.equal(first.fit, 'row', String(width))
    assert.ok(first.whole, 'title ' + width)
    for (const [name, path] of tabs) {
      await open(name)
      await page.waitForURL((url) => url.pathname.replace(/\/runs\/\d+/, '') === base + path)
      await sound(name + ' ' + width)
      assert.deepEqual(await geometry(page), first, name + ' ' + width)
      // The open tab is marked, in the row or on the button that holds it.
      assert.equal(
        await nav.locator('[aria-current="page"], .tabs-more.active').count(),
        1,
        name + ' ' + width,
      )
    }
    await page.screenshot({ path: '.agent-work/staging/shell-period/audit-head-' + width + '.png' })
  }
  // Every tab also opens from its address alone, with a period in it.
  for (const [name, path] of tabs) {
    await page.goto(site.origin + base + path + '?span=90d')
    await sound(name + ' address')
    assert.equal(new URL(page.url()).pathname, base + path, name)
  }
  // The period lives in the card whose trend it cuts.
  await page.goto(site.origin + base)
  const period = page.locator('.as-runs').getByRole('group', { name: 'Zeitraum der Verläufe' })
  await period.waitFor()
  assert.equal(await page.getByRole('group', { name: 'Zeitraum der Verläufe' }).count(), 1)
  await open('Vergleich')
  for (const theme of ['light', 'dark'] as const) {
    await switchTheme(page, theme)
    await page
      .getByRole('table', { name: 'Kennzahlen beider Läufe' })
      .getByRole('row', { name: /Gecrawlte Seiten/ })
      .waitFor()
    await p.screens('audit-compare-' + theme)
    await page.getByRole('button', { name: 'Exportieren', exact: true }).first().click()
    const markdown = p.dialog.getByRole('button', { name: 'Markdown für Agenten' })
    await markdown.click()
    assert.equal(await markdown.getAttribute('aria-pressed'), 'true')
    await p.screens('audit-export-' + theme)
    await page.keyboard.press('Escape')
    await p.dialog.waitFor({ state: 'hidden' })
  }
  p.clean()
})
