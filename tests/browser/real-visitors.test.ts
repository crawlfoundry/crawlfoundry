import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { Client } from 'pg'
import type { Transport } from '@crawlfoundry/core/providers'
import { AuditPerformance, type LabMeasurement } from '@crawlfoundry/contracts/audit-performance'
import { getOperation, policy, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { auditPerformance, openDatabase } from '@crawlfoundry/database'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { samples } from '@crawlfoundry/worker/sample'
import { chromeKey, chromeReport, type ChromeSite } from '../chrome-ux.ts'
import { connectSearch } from '../db/index-fixture.ts'
import { result, searchOn, storeReport } from '../db/measured-fixture.ts'
import { analyticsFixture } from '../tracking.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { pictures } from './browser.ts'
import { product } from './product.ts'
import { steady } from './steady.ts'
import { switchLanguage, switchTheme } from './language.ts'

const newest = new Date(Date.now() - 4 * 86400000).toISOString().slice(0, 10)
// Weeks from the first value to the last one, with a little unrest.
const course = (from: number, to: number, weeks = 26, digits = 0) =>
  Array.from({ length: weeks }, (_, i) => {
    const straight = from + ((to - from) * i) / (weeks - 1)
    return Number((straight * (1 + Math.sin(i * 1.7) / 40)).toFixed(digits))
  })
const host = (
  lcp: [number, number],
  inp: [number, number],
  cls: [number, number],
  shares: [number, number, number],
): ChromeSite => {
  const at = (factor: number) => ({
    lcp: course(lcp[0] * factor, lcp[1] * factor),
    inp: course(inp[0] * factor, inp[1] * factor),
    cls: course(cls[0] * factor, cls[1] * factor, 26, 2),
    shares,
  })
  return { ALL: at(0.92), PHONE: at(1), DESKTOP: at(0.7) }
}
const lab = (lcp: number, cls: number): LabMeasurement => ({
  ...{ state: 'measured', measuredAt: Date.now() - 3600000, score: 78, ttfb: 240, fcp: 1100 },
  ...{ lcp, cls, tbt: 90, tti: 2900, domContentLoaded: 1300, load: 2600 },
  mainThread: { total: 700, script: 320, layout: 110, style: 60 },
  ...{ longTasks: 2, domElements: 840, requests: 38, blocked: 0 },
  transfer: {
    ...{ total: 912000, document: 24000, script: 310000, stylesheet: 42000, image: 470000 },
    ...{ font: 66000, media: 0, fetch: 0, other: 0 },
  },
  document: {
    ...{ status: 200, transfer: 24000, html: 98000, encoding: 'br', cacheControl: null },
    protocol: 'h2',
  },
  ...{ lcpElement: null, lcpPhases: null },
  diagnostics: { renderBlocking: [], cache: [], images: [] },
})
const names = [
  ...['rosen', 'hochbeet-anlegen', 'werkzeug', 'werkzeug/spaten', 'werkzeug/scheren', 'erde'],
  ...['saatgut', 'saatgut/tomaten', 'saatgut/kuerbis', 'kompost', 'rasen-pflegen', 'hecken-schneiden'],
  ...['ratgeber/rosen-schneiden-im-fruehjahr', 'ratgeber/rosen-duengen', 'ratgeber/kraeuter-ernten'],
  ...['ratgeber/wann-tomaten-pflanzen', 'balkon', 'balkon/kraeuterkasten', 'teich', 'teich/pflanzen'],
  ...['bewaesserung', 'gewaechshaus', 'gewaechshaus/klein', 'kontakt', 'versand', 'agb', 'datenschutz'],
  ...['ueber-uns', 'gutscheine', 'mulch'],
]

await test('loading times of real visitors: values, competitors and every page, without anything moving', async () => {
  const { providers } = analyticsFixture()
  const chrome: { send?: Transport } = {}
  await using p = await product({
    ...providers,
    externalSend: (request) => {
      assert.equal(new URL(request.url).hostname, 'chromeuxreport.googleapis.com')
      assert.ok(chrome.send)
      return chrome.send(request)
    },
  })
  const { site, page, click, accept, dialog, visible } = p
  const { a, owner } = site.fixture
  await using cleanup = new AsyncDisposableStack()
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  cleanup.defer(() => admin.end())
  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  cleanup.defer(() => worker.close())
  await authorizedHttps(site, admin, worker)
  const {
    rows: [own],
  } = await admin.query<{ domain: string }>('SELECT domain FROM app.workspace WHERE id=$1', [a])
  assert.ok(own)
  const origin = 'https://' + own.domain

  // A crawl whose lab measured a few pages.
  const { operationId } = await startAudit(site.db, owner, a, randomUUID(), {
    ...{ mode: 'http', pageLimit: 100 },
  })
  await processAudit(
    worker,
    samples(undefined, ({ path }) =>
      Promise.resolve({
        ...{ ok: true, path, status: 200, redirects: 0, elapsed: 180 },
        html:
          '<html lang="de"><title>Garten</title><h1>Garten</h1>' +
          (path === '/' ? names.map((name) => `<a href="/${name}">${name}</a>`).join('') : ''),
      }),
    ),
    operationId,
  )
  const {
    rows: [intent],
  } = await admin.query<{ effect: string }>(
    'SELECT effect_id::text AS effect FROM jobs.intent WHERE operation_id=$1',
    [operationId],
  )
  assert.ok(intent)
  const inLab = ['/', '/rosen', '/werkzeug', '/hochbeet-anlegen']
  await auditPerformance.store(worker, operationId, intent.effect, {
    lab: true,
    pages: inLab.map((path): [string, ...number[]] => [path, ...Array<number>(11).fill(1)]),
  })
  await auditPerformance.startLab(worker, operationId, intent.effect, inLab)
  for (const [i, path] of inLab.entries())
    for (const device of ['mobile', 'desktop'] as const)
      await auditPerformance.storeLabPage(
        worker,
        operationId,
        intent.effect,
        path,
        lab(1700 + i * 420, i / 50),
        device,
      )
  await auditPerformance.storeDesktopLab(worker, operationId, intent.effect, 'measured')
  await auditPerformance.storeLab(worker, operationId, intent.effect, {
    ...{ state: 'measured', browser: null, pages: [] },
  })
  const { auditId } = await getOperation(site.db, owner, a, operationId)
  assert.ok(auditId)

  // Clicks of Google, competitors and what Chrome users wait.
  const source = await connectSearch({ admin, epoch: site.epoch }, a, owner.subject)
  const report = searchOn(own.domain)
  await storeReport({ admin, epoch: site.epoch }, source, {
    ...report,
    groups: {
      ...report.groups,
      page: names
        .slice(0, 24)
        .map((name, i) =>
          result(origin + '/' + name, [Math.round(900 / (i + 1)), 9000 - i * 300, 4 + i / 3]),
        ),
    },
  })
  const rivals = ['beetfreunde.example', 'gartenhaus-moosbach.example', 'gruener-daumen.example']
  for (const [i, name] of [...rivals, 'kleiner-gartenblog.example'].entries())
    await admin.query(
      `INSERT INTO data.competitor(workspace_id,host,state,sources,label,created_at,updated_at,confirmed_at)
       VALUES($1,$2,'confirmed',ARRAY['manual'],NULL,$3,$3,$3)
       ON CONFLICT (workspace_id,host) DO UPDATE SET state='confirmed',confirmed_at=$3`,
      [a, name, Date.now() - (10 - i) * 1000],
    )
  const pages = names.slice(0, 20).map((name, i): [string, ChromeSite] => {
    const slow = 1500 + ((i * 787) % 3400)
    const now = host(
      [slow * 1.2, slow],
      [150 + i * 14, 120 + i * 15],
      [0.05, (i % 7) / 20],
      [0.7, 0.2, 0.1],
    )
    return [origin + '/' + name, i % 6 === 5 ? {} : now]
  })
  const world = chromeReport(
    {
      [origin]: host([3400, 2700], [240, 190], [0.14, 0.08], [0.71, 0.19, 0.1]),
      ['https://' + String(rivals[0])]: host([2300, 2100], [170, 160], [0.05, 0.04], [0.82, 0.12, 0.06]),
      ['https://' + String(rivals[1])]: host([3900, 4300], [260, 310], [0.2, 0.28], [0.5, 0.25, 0.25]),
      ['https://' + String(rivals[2])]: host([2900, 2800], [210, 220], [0.1, 0.11], [0.7, 0.2, 0.1]),
      ...Object.fromEntries(pages),
    },
    newest,
  )
  chrome.send = world.send
  await admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const dashboard = (await (await page.request.get(site.origin + '/api/v1/dashboard')).json()) as {
    identity: { session: string }
  }
  const saved = await page.request.post(site.origin + '/api/v1/operator/providers', {
    headers: { origin: site.origin, 'X-Crawl-Session': dashboard.identity.session },
    data: { version: 0, kind: 'crux', settings: {}, secret: chromeKey },
  })
  assert.equal(saved.status(), 200)

  const shot = async (name: string, target: Page = page) => {
    if (pictures)
      await target.screenshot({ path: `.agent-work/staging/browser/${name}.png`, fullPage: true })
  }
  const sizes = async (name: string) => {
    for (const width of [1440, 1024, 390]) {
      await page.setViewportSize({ width, height: 900 })
      await verifyLayout(page, name + ' ' + String(width))
      await shot(name + '-' + String(width))
    }
    await page.setViewportSize({ width: 1440, height: 940 })
    await accessibility(page)
  }

  // A queued lab finishes in the open view. Missing desktop data never stands for mobile.
  const speed = site.origin + '/#/audit?site=' + a + '&ansicht=leistung'
  const endpoint = '**/audits/*/performance?*'
  let waiting = true
  let absent = true
  let failed = false
  let singles = 0
  await page.route(endpoint, async (route) => {
    const query = new URL(route.request().url()).searchParams
    const desktop = query.get('device') === 'desktop'
    if (query.get('part') === 'page') singles++
    if (query.get('part') === 'sample' && desktop && !failed) {
      failed = true
      return route.abort()
    }
    const response = await route.fetch()
    const value = AuditPerformance.parse(await response.json())
    if (value.part === 'summary') {
      if (desktop && absent) {
        absent = false
        Object.assign(value.summary.lab, { measured: 0, desktop: 'budget' })
      } else if (waiting) {
        waiting = false
        Object.assign(value.summary.lab, { measured: 0, state: 'running' })
      }
    }
    return route.fulfill({ response, json: value })
  })
  await page.goto(speed)
  await visible('Seiten im Labor gemessen')
  await visible('Mobile-Wertung')
  await page.locator('.pf-blocking').waitFor()
  assert.equal(singles, 0)
  await click('Desktop')
  await visible('Die Zeit reichte nur für die mobile Messung.')
  await click('Mobile Werte anzeigen')
  await visible('Mobile-Wertung')
  await click('Desktop')
  await visible('Desktop-Wertung')
  const problem = page.locator('.pf-root .as-grid.wide').getByRole('alert')
  await problem.waitFor()
  assert.equal(await page.getByText('Keine render-blockierenden Ressourcen gemessen').count(), 0)
  await problem.getByRole('button').first().click()
  await page.locator('.pf-blocking').waitFor()
  await page.locator('.pf-table').getByRole('button', { name: '/rosen', exact: true }).click()
  await page.locator('.pf-page').getByText('Desktop-Wertung').waitFor()
  assert.match(page.url(), /device=desktop/)
  await page.unroute(endpoint)

  // Without values the tab opens with the lab. The other view offers to fetch them.
  await page.goto(site.origin + '/#/audit?site=' + a + '&ansicht=leistung')
  const views = page.getByRole('group', { name: 'Messung' })
  await views.getByRole('button', { name: 'Labor', pressed: true }).waitFor()
  await views.getByRole('button', { name: 'Echte Besucher' }).click()
  await visible('Noch keine Ladezeiten echter Besucher')
  await sizes('ladezeiten-leer')
  await click('Werte abrufen')
  await visible('Echte Ladezeiten bei Chrome-Nutzern')
  assert.match(page.url(), /speed=real/)

  // Of the pages, those with the most clicks come first.
  const table = page.getByRole('table', { name: 'Seiten' })
  await click('Weitere Seiten abrufen')
  await page.getByText(/^25 Adressen abgerufen\.$/).waitFor()
  await table.getByText('Zu wenige Besuche').first().waitFor()
  await sizes('ladezeiten')

  const card = (name: string) => page.locator('.rv-card').filter({ hasText: name })
  // Its rating stands behind it as a word.
  const value = (name: string, seconds: string) =>
    card(name)
      .locator('.rv-figure')
      .filter({ hasText: new RegExp('^' + seconds + '\\ss ') })
      .waitFor()
  await value('LCP', '2,6')
  await card('LCP').getByText('Platz 2 von 4').waitFor()
  await value('LCP', '2,1')

  const still = steady(
    page,
    '.page-bar, .page-tools, .rv-card, .rv-top > .panel, .rv-chart svg, .rv-compare tr, .rv-pages .table-filter-row',
  )
  await still('another value', async () => {
    await card('INP').click()
    await page.locator('.rv-sub', { hasText: 'INP' }).waitFor()
  })
  await still('the third value', async () => {
    await card('CLS').click()
    await page.locator('.rv-sub', { hasText: 'CLS' }).waitFor()
  })
  await shot('ladezeiten-cls-1440')
  await still('one competitor stands out', async () => {
    await page.getByRole('button', { name: 'beetfreunde.example' }).click()
    await page.locator('.ca-line.back').first().waitFor()
  })
  const devices = page.getByRole('group', { name: 'Gerät' })
  await still('another device', async () => {
    await devices.getByRole('button', { name: 'Desktop' }).click()
    await value('LCP', '1,8')
  })
  await still('all devices together', async () => {
    await devices.getByRole('button', { name: 'Alle' }).click()
    await page.waitForURL(/device=all/)
    await value('LCP', '2,4')
  })
  await devices.getByRole('button', { name: 'Mobil' }).click()
  await card('LCP').click()

  // Search and quick filters of the table.
  const top = steady(
    page,
    '.page-bar, .page-tools, .rv-card, .rv-top > .panel, .rv-pages .table-filter-row',
  )
  await top('a quick filter', async () => {
    await page.getByRole('button', { name: /^Zu langsam/ }).click()
    await page.waitForURL(/pages=slow/)
    await table.getByRole('button', { name: '/rosen', exact: true }).waitFor({ state: 'detached' })
  })
  await top('a search', async () => {
    await page.getByRole('searchbox', { name: 'Seiten durchsuchen' }).fill('hecken')
    await page.waitForURL(/pagepath=hecken/)
  })
  await visible('Keine Seite passt dazu.')
  await click('Filter aufheben')
  assert.equal(await page.getByRole('searchbox', { name: 'Seiten durchsuchen' }).inputValue(), '')
  await table.getByRole('button', { name: '/rosen', exact: true }).waitFor()
  await table.getByRole('button', { name: 'LCP', exact: true }).click()
  await page.waitForURL(/speedsort=/)
  // The slowest page leads.
  await table
    .locator('tbody tr')
    .first()
    .getByRole('button', { name: '/werkzeug/scheren', exact: true })
    .waitFor()

  // Selected pages become tasks.
  await top('a selection', async () => {
    await table
      .getByRole('checkbox', { name: /auswählen$/ })
      .nth(1)
      .check()
    await table
      .getByRole('checkbox', { name: /auswählen$/ })
      .nth(2)
      .check()
    await visible('2 ausgewählt')
  })
  await shot('ladezeiten-auswahl-1440')
  await click('Als Aufgabe anlegen')
  await page.getByText(/^2 Aufgaben angelegt\.$/).waitFor()

  // One page beside the whole website, the lab beside real visitors.
  await page.getByRole('searchbox', { name: 'Seiten durchsuchen' }).fill('hochbeet')
  await page.waitForURL(/pagepath=hochbeet/)
  await table.getByRole('button', { name: '/rosen', exact: true }).waitFor({ state: 'detached' })
  await table.getByRole('button', { name: '/hochbeet-anlegen', exact: true }).click()
  await dialog.locator('.rv-page-chart svg').first().waitFor()
  await dialog.getByText('Ganze Website').first().waitFor()
  const inside = steady(page, 'dialog[open], dialog .rv-card, dialog svg')
  await shot('ladezeiten-seite-1440')
  await inside('another value of the page', async () => {
    await dialog.locator('.rv-card').filter({ hasText: 'CLS' }).click()
    await dialog.locator('.rv-card[aria-pressed=true]').filter({ hasText: 'CLS' }).waitFor()
  })
  await accessibility(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await verifyLayout(page, 'page window 390')
  await shot('ladezeiten-seite-390')
  await page.setViewportSize({ width: 1440, height: 940 })
  await accept('Schließen')
  await page.getByRole('searchbox', { name: 'Seiten durchsuchen' }).fill('')
  await page.waitForURL((url) => !url.href.includes('pagepath'))

  await switchLanguage(page, 'EN')
  await switchTheme(page, 'dark')
  await visible('Real loading times of Chrome users')
  await sizes('ladezeiten-en-dunkel')
  p.clean()
})
