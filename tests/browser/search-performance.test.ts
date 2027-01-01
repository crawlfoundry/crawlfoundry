import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { shiftDay } from '@crawlfoundry/contracts/monitoring'
import { SourceState } from '@crawlfoundry/contracts/sources'
import { product } from './product.ts'

function snapshot(workspaceId: string) {
  const values = { clicks: 43, impressions: 1400, position: 13.5 }
  const now = Date.UTC(2026, 2, 1)
  const prior = { clicks: 35, impressions: 1400, position: 14.5 }
  const row = { ...values, clicks: 4, impressions: 800, position: 8, previous: { ...prior, clicks: 11 } }
  const main = 'https://garten.example/rosen'
  const other = 'https://garten.example/rote-rosen'
  const query = 'Rosen kaufen'
  const source = SourceState.parse({
    workspaceId,
    feature: 'googleSearch',
    canManage: false,
    canRefresh: false,
    providers: [],
    install: null,
    source: {
      id: randomUUID(),
      provider: 'gsc',
      target: 'sc-domain:garten.example',
      label: 'garten.example',
      restored: false,
      createdAt: now,
      attemptedAt: now,
      fetchedAt: now,
      receivedAt: null,
      loading: false,
      failure: null,
      snapshot: {
        kind: 'search',
        partial: true,
        current: {
          period: { from: '2026-02-26', to: '2026-02-28' },
          values,
          days: [
            { ...values, date: '2026-02-26', clicks: 11 },
            { ...values, date: '2026-02-28', clicks: 32 },
          ],
        },
        previous: {
          period: { from: '2026-02-23', to: '2026-02-25' },
          values: prior,
          days: [
            { ...prior, date: '2026-02-23', clicks: 19 },
            { ...prior, date: '2026-02-25', clicks: 16 },
          ],
        },
        groups: {
          query: [
            { ...row, name: query, clicks: 8, impressions: 820 },
            { ...row, name: 'Rosen kaufen Berlin', clicks: 13, impressions: 100, position: 3 },
            {
              ...row,
              name: 'Tulpen im Garten',
              clicks: 12,
              impressions: 180,
              position: 12,
              previous: null,
            },
            {
              ...row,
              name: 'Rosen pflanzen',
              clicks: 2,
              impressions: 120,
              position: 21,
              previous: null,
            },
          ],
          page: [
            { ...row, name: main, clicks: 6 },
            { ...row, name: other, clicks: 1 },
          ],
          country: [{ ...row, name: 'deu' }],
          device: [{ ...row, name: 'DESKTOP' }],
          type: [{ ...row, name: 'web' }],
          appearance: [{ ...row, name: 'PRODUCT_SNIPPETS' }],
        },
        queryPages: [
          { ...row, name: query, page: main, clicks: 2, impressions: 500 },
          { ...row, name: query, page: other, clicks: 1, impressions: 200, previous: null },
          {
            ...row,
            name: 'Rosen pflanzen',
            page: main,
            clicks: 2,
            impressions: 120,
            position: 21,
            previous: null,
          },
          {
            ...row,
            name: '=SUM(A1)',
            page: 'https://garten.example/formel',
            clicks: 0,
            impressions: 21,
            position: null,
            previous: null,
          },
        ],
      },
    },
  })
  return { source, query, main, other }
}

await test('Google AI answers show their own trend and pages in both themes without a position', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, screens } = p
  const { source, main, other } = snapshot(site.fixture.a)
  const report = source.source?.snapshot
  assert.ok(report?.kind === 'search')
  const days = Array.from({ length: 56 }, (_, i) => ({
    date: shiftDay('2026-11-03', i),
    clicks: i % 4 === 0 ? 1 : 0,
    impressions: 5 + (i % 7) + (i >= 28 ? 3 : 0),
  }))
  report.searchAi = {
    status: 'ready',
    days,
    current: {
      period: { from: '2026-12-01', to: '2026-12-28' },
      values: { clicks: 7, impressions: 308 },
    },
    previous: {
      period: { from: '2026-11-03', to: '2026-11-30' },
      values: { clicks: 7, impressions: 224 },
    },
    pages: [
      { name: main, clicks: 4, impressions: 195, previous: { clicks: 5, impressions: 133 } },
      { name: other, clicks: 3, impressions: 113, previous: { clicks: 2, impressions: 91 } },
    ],
    limited: false,
  }
  await page.route('**/sources/googleSearch', async (route) => {
    await route.fulfill({ response: await route.fetch(), json: source })
  })
  await page.goto(site.origin + '/#/ki/tracking?site=' + site.fixture.a)
  const card = page.locator('.gai-panel')
  await card.getByText('Google-KI-Antworten', { exact: true }).waitFor()
  await card.getByText('308', { exact: true }).waitFor()
  await card.getByRole('row').filter({ hasText: '/rosen' }).getByText('+62').waitFor()
  assert.equal(await card.locator('svg.lr-spark').count(), 2)
  assert.doesNotMatch(await card.innerText(), /Position/i)
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme })
    await page.locator('html[data-theme=' + theme + ']').waitFor()
    await screens('search-ai-' + theme)
    for (const [width, height] of [
      [1280, 720],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width, height })
      await card.scrollIntoViewIfNeeded()
      assert.ok(await card.evaluate((node) => node.scrollWidth <= node.clientWidth))
      await page.screenshot({
        path: '.agent-work/staging/browser/search-ai-' + theme + '-' + width + '.png',
      })
    }
  }
  source.source = null
  source.canManage = true
  await page.reload()
  const connect = page.locator('.gai-empty').getByRole('button', { name: 'Google verbinden' })
  await page.getByRole('button', { name: 'Beispiel ansehen', exact: true }).click()
  await page.getByText('Beispiel für Google-KI-Antworten', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Beispiel schließen', exact: true }).click()
  await connect.click()
  await page.getByRole('dialog').waitFor()
  assert.equal(await page.locator('.gai-panel').count(), 0)
})

await test('what no longer comes from the search stands in the same list with a way to a task', async () => {
  await using p = await product()
  const { site, page, screens } = p
  const { source } = snapshot(site.fixture.a)
  assert.ok(source.source?.snapshot?.kind === 'search')
  const past = (name: string, clicks: number) => ({
    ...{ name, clicks, impressions: clicks * 40, position: 7.4 },
  })
  source.source.snapshot.gone = {
    query: Array.from({ length: 14 }, (_, i) => past(`rosen dünger ${i + 1}`, 30 - i)),
    page: [past('https://garten.example/alte-aktion', 12)],
  }
  await page.route('**/sources/googleSearch', async (route) => {
    await route.fulfill({ response: await route.fetch(), json: source })
  })
  await page.goto(site.origin + '/#/uebersicht?tab=google&site=' + site.fixture.a)
  const card = page.locator('.measure-table')
  await card.getByText(/^Diese Liste erklärt \d+ % deiner Klicks$/).waitFor()
  await screens('search-explained')
  const places = () =>
    card.evaluate((panel) =>
      [...panel.querySelectorAll('.toolbar, .gp-focus, thead')].map((part) =>
        Math.round(part.getBoundingClientRect().top - panel.getBoundingClientRect().top),
      ),
    )
  const before = await places()
  await card.getByRole('button', { name: 'Weggefallen', exact: true }).click()
  await page.getByText('14 Suchanfragen mit zusammen 329 Klicks im Zeitraum davor').waitFor()
  assert.deepEqual(await places(), before)
  await page.getByRole('columnheader', { name: 'Verlorene Klicks' }).waitFor()
  await screens('search-gone')
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await screens('search-gone-dark')
  await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
  await page.getByRole('button', { name: 'Aufgabe anlegen' }).first().click()
  await page.waitForURL((url) => /\/actions\/packages\/\d+$/.test(url.pathname))
  await page.getByRole('heading', { name: 'Klicks zu „rosen dünger 1“ zurückholen' }).waitFor()
  p.clean()
})

await test('a reader can follow only observed search pairs, filter opportunities and export the exact selection', async () => {
  await using p = await product()
  const { site, page, click, screens, dialog, visible } = p
  const { source, main, other, query } = snapshot(site.fixture.a)
  const endpoint = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/sources/googleSearch'
  let reads = 0
  await page.route(endpoint, async (route) => {
    const response = await route.fetch()
    assert.ok(response.ok())
    reads++
    await route.fulfill({ response, json: source })
  })
  await p.context.clearCookies()
  await page.goto(site.origin)
  await page.getByRole('combobox', { name: 'Testzugang wählen' }).selectOption('reader')
  await click('Demo öffnen')
  await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor()
  const url = site.origin + '/#/uebersicht?tab=google&site=' + site.fixture.a
  await page.goto(url)
  const table = page.locator('.measure-table')
  const rows = table.locator('tbody tr')
  const action = (name: string) => table.getByRole('button', { name, exact: true }).click()
  await visible(query)
  const start = reads
  const summary = await page.locator('.monitor-metrics').innerText()
  await action('Position 8 bis 20')
  assert.equal(await rows.count(), 2)
  assert.equal(await rows.first().locator('td').first().innerText(), query)
  await action('Wenig Klicks')
  assert.equal(await rows.count(), 1)
  assert.match(await rows.innerText(), /< 1\s%/)
  await action('Mehrere Seiten')
  assert.equal(await rows.count(), 1)
  await action(query)
  await dialog.getByText(main, { exact: true }).waitFor()
  await dialog.getByText(other, { exact: true }).waitFor()
  assert.match(await dialog.innerText(), /Klicks 2/)
  assert.doesNotMatch(await dialog.innerText(), /Berlin|Tulpen/)
  await screens('search-page-evidence')
  await p.accept('Alle 2 ansehen')
  await table.locator('.gp-pin').getByText(query, { exact: true }).waitFor()
  assert.equal(await rows.count(), 2)
  assert.deepEqual(await rows.locator('td:first-child').allInnerTexts(), ['/rosen', '/rote-rosen'])
  assert.equal(await rows.first().locator('td').nth(1).innerText(), '2')
  await action(main)
  await p.accept('Suchanfragen zu dieser Seite')
  await table.locator('.gp-pin').getByText(main, { exact: true }).waitFor()
  assert.equal(await rows.count(), 2)
  await action('Alle Kombinationen')
  assert.equal(await rows.count(), 4)
  await page.setViewportSize({ width: 375, height: 900 })
  const focus = table.getByRole('combobox', { name: 'Entwicklung und Chancen' })
  await focus.selectOption('overlap')
  assert.equal(await rows.count(), 2)
  await focus.selectOption('all')
  const band = table.getByRole('combobox', { name: 'Nach durchschnittlicher Position filtern' })
  await band.selectOption('unranked')
  assert.equal(await rows.count(), 1)
  await action('Filter zurücksetzen')
  await page.setViewportSize({ width: 1440, height: 940 })
  const text = table.getByRole('searchbox')
  await text.fill('rote-rosen')
  assert.equal(await rows.count(), 1)
  await text.fill('rosen kaufen')
  assert.equal(await rows.count(), 2)
  assert.equal(reads, start)
  assert.equal(await page.locator('.monitor-metrics').innerText(), summary)
  // The readable address names the workspace, never a query or a page of the report.
  const address = new URL(page.url())
  assert.match(address.pathname, /^\/o\/[a-z0-9-]+\/w\/[a-z0-9-]+\/overview\/search$/)
  assert.doesNotMatch(address.search + address.hash, /rosen|garten|kaufen/i)
  await screens('search-combinations')
  const download = page.waitForEvent('download')
  await action('Exportieren')
  const file = await download
  assert.match(file.suggestedFilename(), /^search-console-queryPage-2026-02-28\.csv$/)
  const chunks: Buffer[] = []
  for await (const chunk of await file.createReadStream()) chunks.push(Buffer.from(chunk as Uint8Array))
  const csv = Buffer.concat(chunks).toString('utf8')
  assert.equal(reads, start + 1)
  assert.equal(csv.trim().split('\r\n').length, 3)
  assert.match(csv, /Vorzeitraum/)
  assert.match(csv, /Gespeicherter Ausschnitt/)
  assert.match(csv, /"2026-02-26","2026-02-28","2","500","0.4","8"/)
  assert.ok(csv.includes(main) && csv.includes(other))
  assert.doesNotMatch(csv, /Berlin|Tulpen|SUM|pflanzen|alpenrad|sc-domain/i)
  await action('Seiten')
  await action(main)
  await dialog.getByText('Rosen pflanzen', { exact: true }).waitFor()
  assert.doesNotMatch(await dialog.innerText(), /Berlin|Tulpen/)
  await page.keyboard.press('Escape')
  await action('Suchanfragen')
  await action('Tulpen im Garten')
  await dialog.getByText('Im gespeicherten Ausschnitt gibt es keine passende Kombination.').waitFor()
  assert.equal(await dialog.getByRole('button', { name: /ansehen/ }).count(), 0)
  p.clean()
})

await test('a replaced report cannot be downloaded and a missing pair breakdown is never inferred', async () => {
  await using p = await product()
  const { site, page, visible, click, dialog } = p
  const { source, query } = snapshot(site.fixture.a)
  const report = source.source?.snapshot
  assert.ok(source.source && report?.kind === 'search')
  delete report.queryPages
  const replacement = { ...source, source: { ...source.source, id: randomUUID() } }
  let changed = false
  let delay = false
  const ready = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const downloads: string[] = []
  page.on('download', (file) => downloads.push(file.suggestedFilename()))
  const endpoint = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/sources/googleSearch'
  await page.route(endpoint, async (route) => {
    const response = await route.fetch()
    assert.ok(response.ok())
    const json = changed ? replacement : source
    if (delay) {
      ready.resolve()
      await release.promise
    }
    await route.fulfill({ response, json })
  })
  await page.goto(site.origin + '/#/uebersicht?tab=google&site=' + site.fixture.a)
  await click(query)
  await dialog
    .getByText('Dieser Bericht enthält keine Aufschlüsselung nach Suchanfrage und Seite.')
    .waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await page.getByRole('button', { name: 'Kombinationen' }).count(), 0)
  delay = true
  await click('Exportieren')
  try {
    await visible('Zugriff prüfen')
    await ready.promise
    await page.locator('.measure-table').getByRole('searchbox').fill('Rosen')
  } finally {
    delay = false
    release.resolve()
  }
  changed = true
  await click('Exportieren')
  await visible('Der Bericht hat sich geändert. Öffne die Google-Suche erneut, bevor du exportierst.')
  assert.deepEqual(downloads, [])
  p.clean()
})
