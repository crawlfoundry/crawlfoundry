import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  Comparison,
  ComparisonQuery,
  Detail,
  Library,
  MutationResult,
} from '@crawlfoundry/contracts/keywords'
import { dashboardStart } from '@crawlfoundry/contracts/monitoring'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'

await test('ranking analysis uses all saved pages, respects periods and distinguishes absent results from missing readings', async () => {
  await using p = await product()
  const { site, page, visible, click, screens } = p
  const owner = await featureClient(site, 'owner')
  const now = Date.now() - 60000
  async function save(device: string, phrases: string[]) {
    return MutationResult.parse(
      await ok(
        await owner.call('keywords/import', {
          market: 'DE',
          language: 'de',
          device,
          engine: 'google',
          location: null,
          source: 'manual',
          list: null,
          tracked: true,
          maximumCents: 0,
          entries: phrases.map((phrase, index) => ({
            phrase,
            topic: index < 2 ? 'Gartenpflege' : null,
            ...(index === 0 && {
              metrics: {
                kind: 'metrics',
                source: 'manual',
                costCents: 0,
                observedAt: now,
                value: {
                  volume: 1000,
                  trend: [],
                  difficulty: null,
                  cpc: null,
                  intent: null,
                  competition: null,
                },
              },
            }),
          })),
        }),
      ),
    ).ids
  }
  const ids = await save('desktop', [
    'Rosen schneiden',
    'Kompost anlegen',
    ...Array.from({ length: 19 }, (_, i) => 'Beet ' + i),
  ])
  const mobile = await save('mobile', ['Rosen schneiden'])
  async function read(id: string | undefined, days: number, own: Record<number, string>, depth = 10) {
    await ok(
      await owner.call('keywords/readings', {
        id,
        reading: {
          source: 'manual',
          costCents: 0,
          kind: 'serp',
          observedAt: now - days * 86400000,
          value: {
            depth,
            results: Array.from({ length: depth }, (_, i) => ({
              absolute: i + 1,
              organic: i + 1,
              title: null,
              url: own[i + 1] ? 'https://garten.example/' + own[i + 1] : 'https://nachbar.example/' + i,
            })),
          },
        },
      }),
    )
  }
  await read(ids[0], 14, { 3: 'frueher/' })
  await read(ids[0], 1, { 2: 'alt/' })
  await read(ids[0], 0, { 1: 'rosen/', 3: 'pflege/' })
  await read(ids[1], 1, { 4: 'kompost/' })
  await read(ids[1], 0, {})
  await read(mobile[0], 9, { 2: 'rosen/' }, 5)
  const url = site.origin + '/#/rankings?site=' + site.fixture.a
  let detailReads = 0
  const paid: string[] = []
  page.on('request', (request) => {
    if (request.method() === 'GET' && /\/keywords\/[a-f0-9-]+$/.test(request.url())) detailReads++
    if (request.method() === 'POST' && /\/keywords\/(quotes|orders)/.test(request.url()))
      paid.push(request.url())
  })
  const endpoint = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/keywords/search'
  await page.route(endpoint, async (route) => {
    const response = await route.fetch()
    const result = Library.parse(await response.json())
    await route.fulfill({
      response,
      json: result.page === 2 ? { ...result, revision: result.revision + 1 } : result,
    })
  })
  await page.goto(url)
  await visible('Die Anfrage hat sich geändert. Bitte öffne die Website erneut.')
  assert.equal(await page.locator('.rn-panel').count(), 0)
  await page.unroute(endpoint)
  await page.reload()
  await visible('3 von 22 gemessen')
  const panel = page.locator('.rn-panel')
  await panel.getByText('434', { exact: true }).waitFor()
  await page.getByRole('combobox', { name: 'Zeitraum', exact: true }).selectOption('7')
  await visible('2 von 22 gemessen')
  await panel.getByText('276', { exact: true }).waitFor()
  await panel.getByText('50 %', { exact: true }).waitFor()
  await click('Positionsverlauf')
  await panel.locator('.rn-matrix').waitFor()
  assert.equal(await panel.locator('time').count(), 2)
  await click('Mehr anzeigen')
  assert.equal(await panel.locator('tbody tr').count(), 22)
  assert.equal(await panel.locator('.rn-point.rn-outside').count(), 1)
  await visible('>10')
  await screens('ranking-history')
  await panel
    .getByRole('button', { name: /Gespeicherte Suchergebnisse · Rosen schneiden/ })
    .press('Enter')
  await p.dialog
    .locator('.kl-results')
    .getByText('https://garten.example/alt/', { exact: true })
    .waitFor()
  assert.equal(await p.dialog.getByText('https://garten.example/pflege/', { exact: true }).count(), 0)
  await page.keyboard.press('Escape')
  const results = panel.getByRole('button', { name: /Suchergebnisse für Rosen schneiden/ })
  assert.equal(detailReads, 0)
  await results.press('Enter')
  await p.dialog.getByText('https://garten.example/pflege/', { exact: true }).waitFor()
  await screens('ranking-saved')
  await page.keyboard.press('Escape')
  assert.equal(await results.evaluate((button) => button === document.activeElement), true)
  await results.click()
  await p.dialog.getByText('https://garten.example/pflege/', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  assert.equal(detailReads, 1)
  await click('Nächste Schritte')
  await visible('Top 10 verloren')
  await visible('Zielseite gewechselt')
  await screens('ranking-next')
  await click('Zielseiten')
  await panel.getByText('https://garten.example/rosen/', { exact: true }).waitFor()
  assert.equal(await panel.locator('tbody tr').count(), 1)
  await panel.getByRole('button', { name: 'Thema', exact: true }).click()
  await click('Keywords für Gartenpflege')
  await panel.getByRole('button', { name: 'Kompost anlegen', exact: true }).waitFor()
  await screens('ranking-topic')
  await click('Verzeichnis')
  await click('Keywords für https://garten.example/rosen/')
  await panel.getByRole('button', { name: 'Rosen schneiden', exact: true }).waitFor()
  await click('Mehrere URLs')
  await panel.getByText('https://garten.example/pflege/', { exact: true }).waitFor()
  await panel.getByText('Platz 3', { exact: true }).waitFor()
  assert.match(page.url(), /rnGroup=multi/)
  // A newer reading must not silently replace the evidence behind the open finding.
  await page.route(
    '**/keywords/' + ids[0],
    async (route) => {
      const response = await route.fetch()
      const data = Detail.parse(await response.json())
      assert.ok(data.results)
      await route.fulfill({
        response,
        json: { ...data, results: { ...data.results, observedAt: now + 1 } },
      })
    },
    { times: 1 },
  )
  await results.click()
  await p.dialog.getByText('Die Anfrage hat sich geändert. Bitte öffne die Website erneut.').waitFor()
  assert.equal(await p.dialog.locator('.kl-results').count(), 0)
  await p.accept('Erneut versuchen')
  await p.dialog.getByText('https://garten.example/pflege/', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await click('URL-Wechsel')
  await panel.getByText('https://garten.example/alt/', { exact: true }).waitFor()
  assert.equal(await panel.locator('time').count(), 2)
  await screens('ranking-changes')
  await click('Wettbewerber')
  await click('Keywords für nachbar.example')
  await panel.getByText('2 von 2', { exact: true }).waitFor()
  assert.equal(await panel.getByText('Beide gefunden', { exact: true }).count(), 1)
  assert.equal(detailReads, 3)
  await screens('ranking-rivals')
  const handoff = page.waitForRequest((request) => request.url().endsWith('/keywords/compare'))
  await click('nachbar.example vergleichen')
  assert.deepEqual(ComparisonQuery.parse((await handoff).postDataJSON()), {
    market: 'DE',
    language: 'de',
    device: 'desktop',
    location: null,
    domains: ['nachbar.example'],
    tracking: {},
    page: 1,
    since: dashboardStart(Date.now(), 7),
  })
  await visible('garten.example im Vergleich mit nachbar.example')
  await page.getByText(/^Nur beobachtete Keywords/).waitFor()
  await page.goBack()
  await panel.getByText('nachbar.example', { exact: true }).waitFor()
  await click('Positionsverlauf')
  await panel.getByRole('combobox', { name: 'Geprüfte Tiefe' }).selectOption('5')
  await visible('Keine Messung in diesem Zeitraum.')
  await click('Wettbewerber')
  await visible('Für diese Auswahl liegen keine passenden Trefferlisten vor.')
  assert.equal(await panel.locator('.rn-expand').count(), 0)
  await click('Positionsverlauf')
  await visible('Keine Messung in diesem Zeitraum.')
  await panel
    .getByRole('combobox', { name: 'Alle Märkte und Geräte' })
    .selectOption({ label: 'DE · DE · Desktop' })
  await visible('2 von 21 gemessen')
  await panel.getByRole('button', { name: 'Rosen schneiden', exact: true }).click()
  assert.match(page.url(), /zeit=7/)
  await visible('Mehrere eigene Seiten im selben Suchergebnis')
  assert.equal(await page.locator('.kl-history').first().locator('tbody tr').count(), 2)
  await page.getByRole('combobox', { name: 'Zeitraum', exact: true }).selectOption('30')
  await page.locator('.kl-history').first().locator('tbody tr').nth(2).waitFor()
  await page.locator('.kl-bread').getByRole('button', { name: 'Rankings' }).click()
  await visible('3 von 22 gemessen')
  assert.match(page.url(), /zeit=30/)
  assert.doesNotMatch(page.url(), /Rosen|Kompost/)
  await click('Dunkle Darstellung')
  await click('Sprache wechseln · EN')
  await visible('Top 10 visibility')
  await click('Landing pages')
  await click('Multiple URLs')
  await panel.getByText('https://garten.example/pflege/', { exact: true }).waitFor()
  await screens('ranking-overlap-dark')
  await click('Position history')
  await panel.locator('.rn-matrix').waitFor()
  await screens('ranking-history-dark')
  assert.deepEqual(paid, [])
  p.clean()
})

await test('competitive comparison retains the tracked population, exact depth and final UTC readings', async () => {
  await using p = await product()
  const { site, page, click, dialog } = p
  const owner = await featureClient(site, 'owner')
  const day = 86400000
  const noon = Math.floor(Date.now() / day) * day - day / 2
  const add = async (phrase: string, tracked: boolean) =>
    MutationResult.parse(
      await ok(
        await owner.call('keywords/import', {
          market: 'DE',
          device: 'desktop',
          language: 'de',
          engine: 'google',
          location: null,
          source: 'manual',
          list: null,
          tracked,
          maximumCents: 0,
          entries: [{ phrase, topic: null }],
        }),
      ),
    ).ids[0]
  const term = await add('Holunder', true)
  const other = await add('Rose', false)
  const tracked = await add('Tulpe', true)
  async function save(
    id: typeof term,
    observedAt: number,
    depth: number,
    landing: string,
    rank: number,
  ) {
    await ok(
      await owner.call('keywords/readings', {
        id,
        reading: {
          source: 'manual',
          kind: 'serp',
          costCents: 0,
          observedAt,
          value: {
            depth,
            results: Array.from({ length: depth }, (_, i) => ({
              organic: i + 1,
              absolute: i + 1,
              title: null,
              url: i + 1 === rank ? 'https://garten.example/' + landing : 'https://nachbar.example/' + i,
            })),
          },
        },
      }),
    )
  }
  await save(term, noon - day, 3, 'vortag', 3)
  await save(term, noon - 60000, 3, 'frueh', 1)
  await save(term, noon, 3, 'mittag', 2)
  await save(term, noon + 60000, 4, 'tiefer', 4)
  await save(other, noon, 3, 'rose', 1)
  await save(tracked, noon, 3, 'tulpe', 3)
  await page.goto(site.origin + '/#/rankings?site=' + site.fixture.a + '&rnDepth=3&zeit=7')
  await click('Wettbewerber')
  const compare = () => page.waitForResponse((r) => r.url().endsWith('/keywords/compare'))
  const inspect = page.getByRole('button', { name: 'nachbar.example vergleichen' })
  await inspect.waitFor()
  const narrow = compare()
  await inspect.click()
  const response = await narrow
  assert.deepEqual(ComparisonQuery.parse(response.request().postDataJSON()).tracking, { depth: 3 })
  const data = Comparison.parse(await response.json())
  assert.equal(data.total, 2)
  assert.deepEqual(
    data.rows.map((row) => row.id),
    [term, tracked],
  )
  assert.equal(data.rows[0]?.prior?.observedAt, noon - day)
  assert.equal(data.rows[0]?.latest.observedAt, noon)
  await click('Trefferseiten für Holunder')
  await dialog.getByText(/garten.example\/mittag/).waitFor()
  assert.doesNotMatch(await dialog.innerText(), /tiefer|frueh/)
  await page.keyboard.press('Escape')
  const all = compare()
  await click('Alle gespeicherten Keywords vergleichen')
  const unfiltered = Comparison.parse(await (await all).json())
  assert.equal(unfiltered.total, 3)
  assert.equal(unfiltered.rows.find((row) => row.id === term)?.latest.depth, 4)
  await page.getByRole('button', { name: 'Trefferseiten für Rose' }).waitFor()
  p.clean()
})
