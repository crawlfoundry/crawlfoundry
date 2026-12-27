// The history over all keywords, beside the clicks Search Console counted for the whole website.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  LocalDays,
  LocalDaysQuery,
  type LocalClicks,
  type LocalClicksLoaded,
} from '@crawlfoundry/contracts/documents'
import { localRecords, ranksOf, webGrid } from '../local-fixture.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'

const day = 86_400_000
const none = { scope: null, loaded: 0, loadedAt: null, issue: null, canLoad: false, days: [] }

await test('the history joins all keywords and names the clicks for what they are', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, screens } = p
  await using records = await localRecords(site)
  const now = Date.now()
  for (const [i, phrase] of ['gartencenter', 'heckenpflanzen'].entries())
    for (const [n, ago] of [23, 16, 9, 2].entries())
      await records.keep(webGrid(phrase, now - ago * day + i * 1000, ranksOf(i + n)))
  const berlin = { center: { lat: 52.52, lon: 13.405 }, radiusM: 5000, grid: '3x3' as const }
  await records.keep(
    webGrid('gartencenter', now - 5 * day, ranksOf(1), { spot: berlin, location: 'Berlin' }),
  )

  // Google is not asked here. Everything but the clicks is the real answer.
  let clicks: LocalClicks | undefined
  const asked: LocalDaysQuery[] = []
  let headers: Record<string, string> = {}
  await page.route('**/documents/local-days', async (route) => {
    asked.push(LocalDaysQuery.parse(route.request().postDataJSON()))
    const response = await route.fetch()
    headers = response.headers()
    const answer = LocalDays.parse(await response.json())
    return route.fulfill({
      response,
      json: LocalDays.parse({ ...answer, clicks: clicks ?? answer.clicks }),
    })
  })
  const loads: LocalClicksLoaded['state'][] = []
  let state: LocalClicksLoaded['state'] = 'failed'
  await page.route('**/sources/local-clicks', (route) => {
    loads.push(state)
    // The real server refuses a command that does not say it is JSON.
    assert.equal(route.request().headers()['content-type'], 'application/json')
    if (state === 'loaded') clicks = loaded
    return route.fulfill({
      // The browser only trusts answers of its own release.
      headers: { 'X-Crawl-Release': headers['x-crawl-release'] ?? '' },
      json: { workspaceId: site.fixture.a, state, issue: null } satisfies LocalClicksLoaded,
    })
  })
  const loaded: LocalClicks = {
    ...{
      scope: 'all',
      reason: null,
      keywords: 2,
      loaded: 2,
      loadedAt: now,
      issue: null,
      canLoad: false,
    },
    days: Array.from({ length: 28 }, (_, n) => ({
      day: new Date(now - (29 - n) * day).toISOString().slice(0, 10),
      clicks: n % 5,
      impressions: 40 + n,
    })),
  }

  // Without Search Console the chart offers the connection right where the clicks belong.
  await page.goto(site.origin + '/#/gebiet?site=' + site.fixture.a)
  const course = page.locator('.lr-course')
  const [position, count] = [course.locator('.rk-history').first(), course.locator('.rk-history').nth(1)]
  await position.getByText('Ø Position in der Websuche').waitFor()
  // One check makes no line yet. The other place has four.
  await position.getByText('Ab der zweiten Messung siehst du den Verlauf').waitFor()
  await page.locator('.lr-place-main').filter({ hasText: 'Hamburg-Altona' }).click()
  await position.getByRole('img').first().waitFor()
  await count.getByText('Klicks kommen aus der Search Console').waitFor()
  await count.getByRole('button', { name: 'Verbinden' }).waitFor()
  await verifyLayout(page, 'course without clicks')
  await accessibility(page)
  assert.deepEqual(loads, [])

  // Connected, but these keywords were never asked for. They are loaded once, free of charge.
  clicks = { ...none, reason: 'not_loaded', keywords: 2, canLoad: true }
  await page.reload()
  await count.getByText('Klicks ließen sich nicht laden').waitFor()
  assert.deepEqual(loads, ['failed'])
  state = 'loaded'
  await count.getByRole('button', { name: 'Neu laden' }).click()
  // The chart takes the place of the button. A pointer over it would read one day only.
  await page.mouse.move(0, 0)
  await count.getByText('alle Länder, diese Suchbegriffe').waitFor()
  await count.getByText('Klicks der ganzen Website').first().waitFor()
  const sum = loaded.days.reduce((all, entry) => all + entry.clicks, 0)
  await count
    .locator('header b')
    .filter({ hasText: new RegExp('^' + sum + '$') })
    .waitFor()
  assert.deepEqual(loads, ['failed', 'loaded'])
  await screens('local-course')
  // Opening the page again asks for nothing that is there.
  await page.reload()
  await count.getByText('alle Länder, diese Suchbegriffe').waitFor()
  assert.equal(loads.length, 2)

  // One place first, then all of them. The clicks never claim to belong to a place.
  assert.ok(asked.at(-1)?.location)
  await click('Alle Standorte')
  await count.getByText('alle Länder, diese Suchbegriffe').waitFor()
  await page.waitForFunction(
    () => document.querySelector('.lr-course [aria-pressed="true"]')?.textContent === 'Alle Standorte',
  )
  assert.deepEqual([asked.at(-1)?.location, asked.at(-1)?.surface], [undefined, 'organic'])

  // Missing keywords and a proven country are said, and so is a missing right.
  for (const [next, text] of [
    [{ ...loaded, loaded: 1 }, '1 von 2 Suchbegriffen geladen'],
    [{ ...loaded, scope: 'country' }, 'dieses Land, diese Suchbegriffe'],
    [
      { ...none, reason: 'no_right', keywords: 2 },
      'Du darfst die Search Console dieser Website nicht sehen',
    ],
  ] as const) {
    clicks = next
    await page.reload()
    await count.getByText(text).waitFor()
  }
  assert.equal(loads.length, 2)
  clicks = { ...loaded, canLoad: true }
  state = 'failed'
  await page.reload()
  await count.getByText(/Laden fehlgeschlagen · Stand/).waitFor()
  state = 'loaded'
  await count.getByRole('button', { name: 'Neu laden' }).click()
  await count.getByText('alle Länder, diese Suchbegriffe').waitFor()
  assert.deepEqual(loads.slice(-2), ['failed', 'loaded'])
  p.clean()
})
