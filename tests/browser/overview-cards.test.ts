// The visitor and Google cards with the amount of rows a real website has: figures
// stay on one line, names are not cut, and neighbouring cards end level without
// stretched rows or empty halves.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { test } from 'node:test'
import { OAuthStart } from '@crawlfoundry/contracts/google'
import type { GoogleReport, TrafficReport } from '@crawlfoundry/contracts/monitoring'
import type { SourceState } from '@crawlfoundry/contracts/sources'
import { googleFixture } from '../google.ts'
import { analyticsFixture } from '../tracking.ts'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'

const ranked = (rows: [string, number, number][]) => {
  const sum = rows.reduce((n, [, value]) => n + value, 0)
  return rows.map(([name, value, before]) => ({ name, value, before, share: (100 * value) / sum }))
}
const traffic = (report: TrafficReport): TrafficReport => ({
  ...report,
  groups: {
    page: ranked([
      ['/', 1284, 1100],
      ['/rosen/pflege-im-sommer-und-winter', 279, 310],
      ['/stauden', 96, 80],
      ['/kontakt', 7, 9],
    ]),
    channel: ranked([
      ['Organic Search', 1502, 1310],
      ['Direct Entry', 420, 400],
      ['Social Networks', 61, 12],
      ['Referral', 33, 40],
    ]),
    referrer: ranked([
      ['google.com', 1490, 1300],
      ['bing.com', 12, 10],
      ['gartenforum.example', 9, 3],
    ]),
    device: ranked([
      ['desktop', 1100, 990],
      ['mobile', 870, 760],
      ['tablet', 40, 12],
      ['unknown', 6, 0],
    ]),
    browser: ranked([
      ['Chrome', 1200, 1000],
      ['Safari', 600, 610],
      ['Firefox', 216, 152],
    ]),
    country: ranked([
      ['DE', 1500, 1400],
      ['AT', 210, 180],
      ['CH', 150, 120],
      ['US', 80, 30],
      ['NL', 40, 20],
      ['FR', 20, 10],
      ['IT', 10, 2],
      ['ES', 6, 0],
    ]),
    language: ranked([
      ['de-DE', 1800, 1600],
      ['en-US', 216, 162],
    ]),
  },
  events: ranked([
    ['newsletter_signup', 1284, 900],
    ['outbound_click', 279, 300],
    ['download', 12, 0],
  ]),
})
const search = (report: GoogleReport): GoogleReport => {
  const row = (name: string, clicks: number, impressions: number) => ({
    name,
    clicks,
    impressions,
    position: impressions ? 6.2 : null,
    previous: {
      clicks: Math.round(clicks * 0.8),
      impressions,
      position: impressions ? 7 : null,
    },
  })
  const { from, to } = report.current.period
  const length = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1
  const series = (base: number) => Array.from({ length }, (_, day) => base + (day % 5))
  const part = (name: string, base: number) => ({
    name,
    clicks: series(base),
    impressions: series(base * 12),
  })
  return {
    ...report,
    groups: {
      ...report.groups,
      device: [row('MOBILE', 14812, 229104), row('DESKTOP', 9120, 120330), row('TABLET', 310, 4100)],
      country: [
        // Alphabetical on purpose: the card has to order by clicks.
        row('arg', 0, 14),
        row('aze', 0, 3),
        row('aut', 2100, 30120),
        row('che', 1404, 22000),
        row('deu', 19800, 280000),
        row('nld', 320, 4100),
        row('usa', 610, 12000),
        row('zaf', 0, 0),
      ],
      type: [row('web', 23900, 340000), row('image', 310, 12000), row('video', 0, 0)],
      appearance: [row('PRODUCT_SNIPPETS', 5200, 61000), row('REVIEW_SNIPPET', 410, 9000)],
    },
    daily: {
      device: { from, parts: [part('MOBILE', 40), part('DESKTOP', 25), part('TABLET', 1)] },
      country: { from, parts: [part('deu', 50), part('aut', 6), part('che', 4), part('usa', 2)] },
    },
  }
}

await test('cards with real amounts of rows stay level, uncut and on one line', async () => {
  const google = googleFixture()
  google.state.daily = true
  const analytics = analyticsFixture()
  const googleSend = google.providers.externalSend
  const analyticsSend = analytics.providers.externalSend
  await using p = await product({
    ...google.providers,
    ...analytics.providers,
    externalSend: (input) =>
      (/google/.test(new URL(input.url).hostname) ? googleSend : analyticsSend)!(input),
  })
  const { page, site } = p
  const owner = await featureClient(site, 'owner')
  await ok(
    await owner.call('sources/connect', { request: randomUUID(), input: { provider: 'tracking' } }),
  )
  const begin = OAuthStart.parse(
    await ok(await owner.call('google/begin', { provider: 'gsc', label: 'Search', shared: false })),
  )
  const state = new URL(begin.url).searchParams.get('state') ?? ''
  const auth = await owner.callback(new URLSearchParams({ state, code: 'fixture-gsc' }))
  const account = new URLSearchParams(auth.headers.get('location')?.split('?')[1]).get('google')
  await ok(
    await owner.call('sources/connect', {
      request: randomUUID(),
      input: { login: { provider: 'gsc', account }, target: google.property },
    }),
  )
  const api = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/sources/'
  await page.route(api + 'monitoring', async (route) => {
    const response = await route.fetch()
    const json = (await response.json()) as SourceState
    const report = json.source?.snapshot
    if (json.source && report?.kind === 'traffic') json.source.snapshot = traffic(report)
    await route.fulfill({ response, json })
  })
  await page.route(api + 'googleSearch', async (route) => {
    const response = await route.fetch()
    const json = (await response.json()) as SourceState
    const report = json.source?.snapshot
    if (json.source && report?.kind === 'search') json.source.snapshot = search(report)
    await route.fulfill({ response, json })
  })
  const shots = '.agent-work/staging/overview-rework/shots/'
  mkdirSync(shots, { recursive: true })
  const main = page.getByRole('main')
  // The space between the last line of a card and its lower edge.
  const slack = (card: ReturnType<typeof main.locator>) =>
    card.evaluate((node) => {
      const last = [...node.querySelectorAll('tbody tr')].at(-1)
      return last ? node.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom : -1
    })
  const rowHeights = (card: ReturnType<typeof main.locator>) =>
    card
      .locator('tbody tr')
      .evaluateAll((rows) => rows.map((row) => Math.round(row.getBoundingClientRect().height)))
  const cut = (card: ReturnType<typeof main.locator>) =>
    card
      .locator('tbody th, thead th, tbody td')
      .evaluateAll((cells) =>
        cells
          .filter((cell) => cell.scrollWidth > cell.clientWidth + 1)
          .map((cell) => cell.textContent ?? ''),
      )

  for (const width of [1480, 1100]) {
    await page.setViewportSize({ width, height: 940 })
    await page.goto(site.origin + '/#/uebersicht?tab=besucher&site=' + site.fixture.a)
    const pages = main.locator('.mv-pages')
    await pages.getByText('1.284').waitFor()
    // Three and four digits stay on one line beside their bar.
    for (const figure of ['1.284', '279']) {
      const box = await pages.locator('.mv-bar').filter({ hasText: figure }).first().boundingBox()
      assert.ok(box && box.height < 30, `${figure} wraps at ${width}: ${box?.height}`)
    }
    const shares = main.locator('.mv-shares .mv-card')
    assert.equal(await shares.count(), 2)
    for (const card of await shares.all()) {
      assert.deepEqual(await cut(card), [], 'no name or figure is cut at ' + width)
      // Five rows and the rest, or a short list followed by the next view.
      assert.ok((await card.locator('tbody tr').count()) <= 6)
      const free = await slack(card)
      assert.ok(free >= 0 && free < 56, `share card leaves ${free}px free at ${width}`)
    }
    await shares.nth(1).getByText('3 weitere').waitFor()
    // Channels and events take the place of the pages, and the card keeps its size.
    const card = main.locator('.mv-table').filter({ has: page.locator('.mv-pages') })
    const size = await card.boundingBox()
    await card.getByRole('button', { name: 'Kanäle' }).click()
    await card.getByText('Organische Suche').waitFor()
    await card.getByText('Soziale Netzwerke').waitFor()
    assert.equal(await pages.isVisible(), false)
    assert.deepEqual(await card.boundingBox(), size)
    await card.getByRole('button', { name: 'Ereignisse' }).click()
    assert.deepEqual(await card.boundingBox(), size)
    // One line per event: one bar, the earlier figure in the tooltip.
    const events = main.locator('.mv-events')
    await events.getByText('newsletter_signup').waitFor()
    const event = events.locator('tbody tr').first()
    assert.equal(await event.locator('.mv-bar').count(), 1)
    assert.equal(await event.locator('.mv-bar').getAttribute('title'), 'Vorzeitraum · 900')
    assert.ok(Math.max(...(await rowHeights(events))) < 60)
    await page.screenshot({ path: shots + 'cards-besucher-' + width + '.png', fullPage: true })

    await page.goto(site.origin + '/#/uebersicht?tab=google&site=' + site.fixture.a)
    const cards = main.locator('.gd-grid .gd-card')
    await cards.first().getByText('Smartphone').waitFor()
    assert.equal(await cards.count(), 2)
    const [devices, countries] = [cards.nth(0), cards.nth(1)]
    // Rows keep their height in both cards, the chart takes the difference.
    for (const card of [devices, countries]) {
      assert.ok(Math.max(...(await rowHeights(card))) <= 60, 'rows are not stretched at ' + width)
      const free = await slack(card)
      assert.ok(free >= 0 && free < 32, `dimension card leaves ${free}px free at ${width}`)
      assert.deepEqual(await cut(card), [])
      await card.locator('.stack-chart svg').waitFor()
    }
    // By clicks, then impressions, without rows that have neither.
    assert.deepEqual(
      (await countries.locator('tbody th').allInnerTexts()).map((name) => name.trim()),
      ['Deutschland', 'Österreich', 'Schweiz', 'Vereinigte Staaten', '3 weitere'],
    )
    const kinds = main.locator('.gd-kinds')
    await kinds.getByText('Produkt-Snippets').waitFor()
    await kinds.getByText('Rezensions-Snippets').waitFor()
    assert.equal(await kinds.getByText('Video', { exact: true }).count(), 0)
    assert.deepEqual(await cut(kinds), [])
    assert.equal(await main.locator('details').count(), 0)
    await page.screenshot({ path: shots + 'cards-google-' + width + '.png', fullPage: true })
  }
  p.clean()
})
