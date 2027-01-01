import { tools } from './export-pages.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import {
  Behavior,
  BehaviorQuery,
  ConnectResult,
  type Interaction,
} from '@crawlfoundry/contracts/sources'
import { ok, featureClient } from '../features.ts'
import { analyticsFixture } from '../tracking.ts'
import { product } from './product.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { switchLanguage, switchTheme } from './language.ts'

async function connect(site: Awaited<ReturnType<typeof product>>['site']) {
  const owner = await featureClient(site, 'owner')
  const result = ConnectResult.parse(
    await ok(
      await owner.call('sources/connect', { request: randomUUID(), input: { provider: 'tracking' } }),
    ),
  )
  assert.ok(result.ok && result.state.source && result.state.install)
  const { id, label: host } = result.state.source
  const proof = result.state.install.proof
  async function send(path: string, body: unknown) {
    return fetch(site.origin + '/api/website-analytics/' + path, {
      method: 'POST',
      headers: {
        origin: 'https://' + host,
        'content-type': 'application/json',
        'x-umami-website-id': id,
        'x-umami-hostname': host,
      },
      body: JSON.stringify(body),
    })
  }
  async function views(path: string, n = 1) {
    for (let i = 0; i < n; i++)
      await ok(
        await send('api/send', {
          type: 'event',
          payload: { website: id, hostname: host, url: path, proof },
        }),
      )
  }
  async function add(path: string, events: Interaction[]) {
    assert.equal((await send('behavior', { id, host, proof, path, events })).status, 204)
  }
  return { owner, id, views, add }
}
const depth = (count: number, event: '25' | '50' | '75' | '100' = '75') =>
  Array.from({ length: count }, () => ({ event, target: '', count: 1 }))
const navigate = (id: string) => '/#/uebersicht?tab=besucher&site=' + id

await test('missing actions and extra scroll events stay explicit on the whole site and on one page', async () => {
  await using p = await product(analyticsFixture().providers)
  const { site, page, visible } = p
  const { views, add, id } = await connect(site)
  await views('/ratgeber')
  await page.goto(site.origin + navigate(site.fixture.a))
  const detail = page.locator('.bh-detail')
  const select = detail.getByRole('combobox', { name: 'Seite', exact: true })
  const values = detail.locator('.feature-values strong')
  for (const path of ['', '/ratgeber']) {
    if (path) await select.selectOption(path)
    await detail.getByText('Noch keine Scrolltiefe gemessen.').waitFor()
    await detail.getByText('Für diese Auswahl liegen keine Ereignisse vor.').waitFor()
    assert.deepEqual(await values.allInnerTexts(), ['1', '–', '–', '–'])
    assert.equal(await detail.getByRole('progressbar').count(), 0)
  }
  await add('/ratgeber', depth(2))
  await page.goto(page.url())
  await visible('Lückenhafte Daten')
  for (const path of ['', '/ratgeber']) {
    if (path) await select.selectOption(path)
    await detail.getByText('2 Meldungen', { exact: true }).waitFor()
    await detail.getByText(/kein verlässlicher Anteil/).waitFor()
    assert.deepEqual(await values.allInnerTexts(), ['1', '–', '–', '–'])
    assert.equal(await detail.getByRole('progressbar').count(), 0)
  }
  // Move the entire observation outside this disposable site's reporting window.
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  try {
    await db.query('UPDATE data.page_behavior SET day=day-31 WHERE source=$1', [id])
  } finally {
    await db.end()
  }
  await page.goto(page.url())
  await visible('Bislang wurden keine Interaktionen gemessen.')
  assert.equal(await page.locator('.bh-pages').count(), 0)
  await add('/ratgeber', depth(1))
  await page.goto(page.url())
  await detail.getByText('1 Meldung', { exact: true }).waitFor()
  assert.deepEqual(await values.allInnerTexts(), ['–', '–', '–', '–'])
  assert.equal(await select.locator('option').count(), 1)
  assert.equal(await page.locator('.bh-pages').count(), 0)

  // An older response can still drive the selector, without inventing a list.
  await views('/hilfe')
  const endpoint = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/sources/behavior'
  await page.route(endpoint, async (route) => {
    const response = await route.fetch({ maxRedirects: 0 })
    const { pages, events } = Behavior.parse(await response.json())
    await route.fulfill({
      response,
      json: {
        pages,
        events: [...events, { event: 'click', target: '/hilfe?token=redacted', count: 1 }],
      },
    })
  })
  await page.goto(page.url())
  await select.selectOption('/hilfe')
  await detail.getByText('Noch keine Scrolltiefe gemessen.').waitFor()
  assert.equal(await page.locator('.bh-pages').count(), 0)
  assert.equal((await detail.innerText()).includes('redacted'), false)
  p.clean()
})

await test('observed interactions rank pages in one request, open the relevant cell layer and vanish on withdrawal', async () => {
  await using p = await product(analyticsFixture().providers)
  const { site, page, visible, screens } = p
  const { owner, views, add, id } = await connect(site)
  const { a, b } = site.fixture
  const target = '/touren/rundfahrt'
  await views(target, 24)
  await add(target, [
    { event: 'cell', target: '6', count: 12 },
    { event: 'cell', target: '18', count: 9 },
    { event: 'cell', target: '10', count: 5 },
    { event: 'cell', target: '11', count: 4 },
    { event: 'dead', target: '6', count: 6 },
    { event: 'dead', target: '18', count: 1 },
    { event: 'dead', target: '10', count: 2 },
    { event: 'dead', target: '11', count: 4 },
    { event: 'rage', target: '18', count: 3 },
    { event: 'click', target: '/karte', count: 4 },
    { event: 'click', target: 'https://verein.example', count: 3 },
    ...depth(14, '25'),
    ...depth(11, '50'),
    ...depth(8),
    ...depth(2, '100'),
  ])
  await views('/kontakt', 20)
  await add('/kontakt', [
    { event: 'cell', target: '2', count: 10 },
    { event: 'rage', target: '2', count: 3 },
  ])
  await views('/magazin', 30)
  await add('/magazin', depth(6))
  const long = '/radwege/ausfluege'.repeat(5) + '/uebersicht'
  await views(long, 21)
  await add(long, depth(10))
  for (let i = 1; i <= 97; i++) await views('/artikel-' + i)
  const requests: (string | null)[] = []
  const endpoint = site.origin + '/api/v1/workspaces/' + a + '/sources/behavior'
  page.on('request', (request) => {
    if (request.url() === endpoint) requests.push(BehaviorQuery.parse(request.postDataJSON()).page)
  })
  await page.goto(site.origin + navigate(a))
  const summary = page.locator('.bh-pages')
  const detail = page.locator('.bh-detail')
  const rows = summary.locator('tbody tr')
  const open = (path: string) =>
    summary.getByRole('button', { name: 'Klickkarte für ' + path + ' anzeigen', exact: true })
  await visible('Die Liste zeigt die 100 Seiten mit den meisten Aufrufen.')
  await detail.getByText(/alle erfassten Ereignisse/).waitFor()
  assert.equal(await rows.count(), 6)
  assert.deepEqual(
    await rows
      .locator('td:first-child .btn span')
      .allInnerTexts()
      .then((items) => items.slice(0, 4)),
    [target, '/kontakt', '/magazin', long],
  )
  assert.deepEqual(
    await rows
      .first()
      .locator('td')
      .allInnerTexts()
      .then((texts) => texts.map((text) => text.replace(/\s/g, ''))),
    [target, '24', '33,3%', '30', '13', '3', 'Klickzieleprüfen'],
  )
  assert.deepEqual(await detail.locator('.feature-values strong').allInnerTexts(), [
    '192',
    '40',
    '13',
    '6',
  ])
  await summary.locator('summary').click()
  await summary.getByText(/Ab 20 Aufrufen und 10 Klicks/).waitFor()
  await summary.locator('summary').click()
  await summary.getByRole('button', { name: 'Alle anzeigen' }).click()
  assert.equal(await rows.count(), 100)
  await summary.locator('.toolbar button').click()
  const viewsOrder = summary.getByRole('columnheader', { name: 'Aufrufe' }).getByRole('button')
  await viewsOrder.click()
  assert.equal(await rows.first().locator('td:nth-child(2)').innerText(), '30')
  await viewsOrder.click()
  assert.equal(await rows.first().locator('td:nth-child(2)').innerText(), '1')
  await viewsOrder.click()
  assert.equal(await rows.first().locator('td:nth-child(2)').innerText(), '30')
  assert.deepEqual(requests, [null])
  const first = open(target)
  await first.focus()
  await first.press('Enter')
  await detail.locator('.bh-focus:focus').waitFor()
  await detail.getByText('/karte', { exact: true }).waitFor()
  await detail.getByText('8 von 24 Aufrufen', { exact: true }).waitFor()
  assert.deepEqual(requests, [null, target])
  await summary.getByRole('button', { name: 'Exportieren' }).click()
  const csv = await tools(page).csv()
  assert.match(csv.name, /-behavior-/)
  assert.equal(csv.lines.length, 101)
  assert.match(csv.lines[0] ?? '', /reach_pct/)
  assert.deepEqual(requests, [null, target, null])
  assert.equal(page.url().includes('rundfahrt'), false)
  assert.equal(await page.locator('.bh-pages a, .bh-detail a').count(), 0)
  const cells = detail.locator('.behavior-heat > span')
  assert.equal(await cells.count(), 40)
  assert.equal(await cells.nth(6).getAttribute('title'), 'Zeile 2, Spalte 3 · 6 Ereignisse')
  assert.equal(
    await detail.getByRole('button', { name: 'Ohne Ziel' }).getAttribute('aria-pressed'),
    'true',
  )
  await detail.getByRole('button', { name: 'Klickfolgen', exact: true }).click()
  assert.match((await cells.nth(18).getAttribute('title')) ?? '', /3 Ereignisse/)
  await detail.getByRole('button', { name: 'Klicks', exact: true }).click()
  assert.match((await cells.nth(6).getAttribute('title')) ?? '', /12 Ereignisse/)
  await detail.getByRole('button', { name: 'Zur Seitenliste' }).press('Enter')
  assert.equal(await first.evaluate((node) => node === document.activeElement), true)
  await open('/kontakt').click()
  await detail.getByText(/ersten Klick/).waitFor()
  assert.equal(
    await detail.getByRole('button', { name: 'Klickfolgen', exact: true }).getAttribute('aria-pressed'),
    'true',
  )
  await open('/magazin').click()
  await detail.getByText(/wichtigste Information/).waitFor()
  await first.click()
  await detail.getByText('/karte', { exact: true }).waitFor()
  await accessibility(page)
  await page.evaluate(() => window.scrollTo(0, 0))
  await screens('behavior-de')
  const checkPanels = async (label: string) => {
    await verifyLayout(page, label)
    const clipped = await page
      .locator('.bh-pages, .bh-detail, .bh-detail .behavior-grid section')
      .evaluateAll((nodes) =>
        nodes
          .filter((node) => node.scrollWidth - node.clientWidth > 1)
          .map((node) => node.tagName + '.' + node.className),
      )
    assert.deepEqual(clipped, [], label)
  }
  await page.evaluate(() => {
    document.documentElement.style.zoom = '2'
  })
  await checkPanels('Behavior at 200% zoom')
  await page.evaluate(() => {
    document.documentElement.style.zoom = ''
  })
  await open(long).click()
  await detail.locator('.bh-context').getByText(long, { exact: true }).waitFor()
  await page.setViewportSize({ width: 320, height: 780 })
  await checkPanels('Long path at 320px')
  await page.setViewportSize({ width: 1440, height: 940 })
  await switchLanguage(page, 'EN')
  await visible('Interactions by page')
  await summary.getByRole('button', { name: 'Show click map for ' + target }).click()
  await detail.getByText('/karte', { exact: true }).waitFor()
  await detail.getByText('8 of 24 views', { exact: true }).waitFor()
  await switchTheme(page, 'dark')
  await accessibility(page)
  await page.evaluate(() => window.scrollTo(0, 0))
  await screens('behavior-en')
  await page.goto(site.origin + navigate(b))
  await summary.waitFor({ state: 'hidden' })
  await page.goto(site.origin + navigate(a))
  await summary.waitFor()
  assert.equal(await detail.locator('select').inputValue(), '')
  await ok(await owner.call('sources/disconnect', { id, feature: 'monitoring' }))
  await summary.waitFor({ state: 'hidden' })
  assert.equal(await detail.count(), 0)
  const fresh = await connect(site)
  await fresh.views('/neustart')
  await page.goto(page.url())
  await visible('Interactions by page')
  assert.equal(await rows.count(), 1)
  assert.equal(await summary.getByText(target).count(), 0)
  const unblock = Promise.withResolvers<void>()
  const delayed = Promise.withResolvers<number>()
  await page.route(endpoint, async (route) => {
    const response = await route.fetch({ maxRedirects: 0 })
    delayed.resolve(response.status())
    await unblock.promise
    await route.fulfill({ response }).catch(() => undefined)
  })
  try {
    const requested = page.waitForRequest(endpoint)
    await summary.getByRole('button', { name: 'Show click map for /neustart' }).click()
    await requested
    assert.equal(await delayed.promise, 200)
    await ok(
      await fresh.owner.call('settings/modules', {
        level: 'organization',
        feature: 'monitoring',
        version: 0,
        enabled: false,
      }),
    )
    await summary.waitFor({ state: 'hidden' })
  } finally {
    unblock.resolve()
  }
  await page.unrouteAll({ behavior: 'wait' })
  assert.equal(await detail.count(), 0)
  assert.equal(await page.getByText('/neustart', { exact: true }).count(), 0)
  p.clean()
})
