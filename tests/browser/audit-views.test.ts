import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Page, Route } from 'playwright'
import { auditFindings, startSiteCrawl } from '@crawlfoundry/core'
import { AuditInsights } from '@crawlfoundry/contracts/audit-insights'
import { local } from '../../tools/local.ts'
import { auditSite } from './audit-views-site.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { switchTheme } from './language.ts'

const insights = '**/audits/*/insights?*'
const widths = [1440, 1024, 768, 375]
async function sizes(page: Page, name: string) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 })
    await verifyLayout(page, `${name} at ${width}`)
  }
  await page.setViewportSize({ width: 1440, height: 940 })
}
const tools = (page: Page) => ({
  button: (name: string | RegExp) => page.getByRole('button', { name, exact: true }).first(),
  show: (text: string | RegExp) =>
    page.getByText(text, { exact: true }).filter({ visible: true }).first().waitFor(),
  first: page.locator('.af-first'),
  ranks: page.locator('.af-first .af-ranks li'),
})
// Answers one part of the insights differently and leaves the others alone.
const answer = (part: string, change: (route: Route) => Promise<void>) => (route: Route) =>
  new URL(route.request().url()).searchParams.get('part') === part ? change(route) : route.fallback()

await test('findings, structure and comparison lead to the page, the fix and the task', async () => {
  await using t = await local({ worker: false, web: true })
  await using cleanup = new AsyncDisposableStack()
  const { a, page, errors, before, after, route, open } = await auditSite(t, cleanup, {
    search: true,
  })
  const { button, show, first, ranks } = tools(page)
  // A wrong target names where it led instead.
  const leads = (to: RegExp) => page.waitForURL(to).catch(() => assert.match(page.url(), to))

  // Errors come first, then the clicks of the affected pages.
  await open(route(after))
  await ranks.first().getByRole('button').waitFor()
  const rows = await ranks.allInnerTexts()
  assert.match(rows[0]!, /^1\s+3 Seiten mit Google-Klicks auf noindex/)
  assert.match(rows[0]!, /1\.350\s+Google-Klicks$/)
  assert.match(rows[1]!, /schwerer erreichbar/)
  const levels = await Promise.all(
    (await ranks.locator('.af-value b').all()).map((value) => value.getAttribute('class')),
  )
  assert.deepEqual(
    levels,
    levels.toSorted((a, b) => Number(b === 'red') - Number(a === 'red')),
  )
  assert.equal(await page.getByRole('heading', { name: 'Zuerst beheben' }).count(), 0)
  assert.equal(await page.getByText(/^Pro Lauf prüfen wir/).count(), 0)
  // The runs differ in their pages, so only what both checked shows a change.
  const change = page.locator('.ahc-delta-text')
  assert.match(await change.innerText(), /^↘ −\d+ zum Vorlauf$/)
  assert.equal(await change.getAttribute('title'), 'Nur Prüfungen, die beide Läufe haben')
  await sizes(page, 'overview')
  await accessibility(page)

  // The choice changes the proof beside it and moves nothing.
  const box = () => first.boundingBox()
  const height = (await box())?.height
  await ranks.nth(1).getByRole('button').click()
  await first.getByRole('heading', { name: 'Weg von der Startseite' }).waitFor()
  assert.equal((await box())?.height, height)
  await ranks.first().getByRole('button').click()

  // One click to the page.
  await first.getByRole('button', { name: /^\/ratgeber\/ratgeber-1\// }).click()
  await leads(/[?&]detail=history/)
  await page.goBack()
  // One click to all pages with the explanation.
  await first.getByRole('button', { name: '3 Seiten ansehen' }).click()
  await leads(/findings\/index$/)
  await show('noindex entfernen')
  await show('Erledigt, wenn der nächste Crawl die Seiten wieder als indexierbar zeigt.')
  assert.equal(await page.locator('.af-table tbody tr').count(), 3)
  await sizes(page, 'finding')
  await accessibility(page)
  // One click to the task.
  await button('Aufgabe anlegen').click()
  await leads(/\/actions/)
  await page
    .getByText(/noindex entfernen|Google-Klicks auf noindex/)
    .first()
    .waitFor()

  // A rule has the same page, its course and the way to the comparison.
  await page.goto(route(after, '&ansicht=findings&rule=title_missing'))
  await show('Nächster Schritt')
  await show('Befund im Verlauf')
  // The page with most clicks comes first, also across the pages of the list.
  const affected = page.locator('.audit-affected tbody')
  assert.deepEqual(await affected.locator('.col-clicks').allInnerTexts(), ['60', '51', '42', '33'])
  assert.deepEqual(new Set(await affected.locator('.col-value').allInnerTexts()), new Set(['fehlt']))
  const target = { workspaceId: a, auditId: after, rule: 'title_missing', limit: 2 } as const
  const half = await auditFindings(t.db, t.fixture.owner, target)
  const cursor = half.nextCursor ?? undefined
  const rest = await auditFindings(t.db, t.fixture.owner, { ...target, cursor })
  assert.deepEqual(
    [...half.findings, ...rest.findings].map(({ observation }) => observation.path),
    [1, 2, 3, 4].map((n) => `/leistungen/leistungen-${n}/`),
  )
  assert.deepEqual([half.total, rest.total, rest.nextCursor], [4, 4, null])
  await sizes(page, 'rule')
  await button('Läufe vergleichen').click()
  await show('Dieser Befund in beiden Läufen')
  assert.match(page.url(), /\/audit\/compare\/\d+\.\.\.\d+/)

  // The structure opens the area that needs work and shows the earlier run as an outline.
  await page.goto(route(after, '&ansicht=links&auditMap=depth'))
  const matrix = page.getByRole('table', { name: 'Bereiche nach Klicks von der Startseite' })
  await matrix.waitFor()
  assert.ok(await matrix.locator('.was').count())
  // The homepage alone is no area. Runs of one day differ by their number.
  assert.equal(await matrix.getByText('Ohne Ordner').count(), 0)
  const labels = page.locator('.ax-depth-extra .as-label')
  assert.deepEqual(
    (await labels.allInnerTexts()).map((label) => label.split(',')[0]),
    ['Nr. 1', 'Nr. 2'],
  )
  const size = (await matrix.boundingBox())?.height
  await button('Letzter Lauf').click()
  assert.equal(await matrix.locator('.was').count(), 0)
  assert.equal((await matrix.boundingBox())?.height, size)
  await button(/^\/shop\/\s*19 Seiten$/).click()
  await show('Bereich näher an die Startseite holen')
  await sizes(page, 'structure')
  await accessibility(page)
  await button('19 Seiten').click()
  await leads(/[?&]folder=/)
  await page.locator('.audit-depth-panel tbody tr').nth(18).waitFor()
  await show('Bereich näher an die Startseite holen')
  await sizes(page, 'pages of an area')
  await accessibility(page)

  // The comparison counts every finding once and opens the pages of a rule.
  await page.goto(route(after, '&ansicht=vergleich&entry=' + before))
  const rules = page.getByRole('table', { name: 'Befunde nach Regel' })
  await rules.waitFor()
  const findings = page.getByText('Vergleichbare Befunde', { exact: true })
  assert.match((await findings.getAttribute('title')) ?? '', /^Zählt nur Prüfungen, die beide/)
  await show('Klicktiefe (Median)')
  const older = page.getByRole('combobox', { name: 'Früherer Lauf' }).locator('option:checked')
  assert.match((await older.textContent()) ?? '', /^Nr\. 1, .*\d{4}/)
  await page.setViewportSize({ width: 375, height: 900 })
  await older.filter({ hasText: /^Nr\. 1, \d+\. \S+$/ }).waitFor({ state: 'attached' })
  await page.setViewportSize({ width: 1440, height: 940 })
  await page.getByRole('button', { name: /^Behoben/ }).click()
  await page.getByRole('heading', { name: 'Befunde nach Regel, behoben zuerst' }).waitFor()
  await sizes(page, 'comparison')
  await accessibility(page)
  await switchTheme(page, 'dark')
  await accessibility(page)
  await rules.getByRole('button', { name: 'Seitentitel fehlt' }).click()
  await show('Dieser Befund in beiden Läufen')
  await page.locator('.af-table tbody tr').nth(3).waitFor()
  assert.equal(await page.locator('.af-table tbody tr').count(), 4)
  await sizes(page, 'comparison of a rule')
  await accessibility(page)
  assert.deepEqual(errors, [])
})

await test('every state explains itself without a jump', async () => {
  await using t = await local({ worker: false, web: true })
  await using cleanup = new AsyncDisposableStack()
  const { a, page, errors, after, crawl, website, route, open } = await auditSite(t, cleanup, {
    runs: 1,
  })
  const { button, show, first, ranks } = tools(page)

  // One run without Search Console: the number of pages decides and nothing claims a change.
  await open(route(after))
  await ranks.first().getByRole('button').waitFor()
  for (const row of await ranks.allInnerTexts()) assert.match(row, /\d\s+Seiten?$/)
  assert.equal(
    await ranks.first().locator('.af-value').getAttribute('title'),
    'Ohne Search Console sind keine Google-Klicks bekannt.',
  )
  assert.equal(await page.getByText('±0').count(), 0)
  await page.goto(route(after, '&ansicht=vergleich'))
  await show('Für einen Vergleich braucht es mindestens zwei Läufe')
  await page.goto(route(after, '&ansicht=links&auditMap=depth'))
  await button('Letzter Lauf').waitFor()
  assert.ok(await button('Letzter Lauf').isDisabled())
  await show('Dafür fehlt die Search Console')

  // The frame keeps its height from loading to the list.
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  const wait = answer('priorities', async (hold) => {
    await held
    await hold.continue()
  })
  await page.route(insights, wait)
  await page.goto('about:blank')
  await page.goto(route(after))
  await first.locator('.af-wait').first().waitFor()
  const below = async () => (await page.getByRole('heading', { name: 'Health Score' }).boundingBox())?.y
  const loading = await below()
  release()
  await ranks.first().getByRole('button').waitFor()
  assert.equal(await below(), loading)
  await page.unroute(insights, wait)

  const replace = async (part: string, change: (route: Route) => Promise<void>) => {
    await page.goto('about:blank')
    await page.unrouteAll({ behavior: 'wait' })
    await page.route(insights, answer(part, change))
  }
  const edit = (change: (value: AuditInsights) => unknown) => async (hold: Route) => {
    const response = await hold.fetch()
    await hold.fulfill({ response, json: change(AuditInsights.parse(await response.json())) })
  }
  // Nothing to fix.
  await replace(
    'priorities',
    edit((value) => ({ ...value, items: [] })),
  )
  await page.goto(route(after))
  await show('Keine Fehler und keine Warnungen')
  await verifyLayout(page, 'no findings')
  // A failed read stays inside the frame and can be repeated.
  await replace('priorities', (hold) => hold.abort())
  await page.goto(route(after))
  await first.getByRole('button', { name: /Erneut/ }).waitFor()
  await verifyLayout(page, 'failed priorities')
  await replace('structure', (hold) => hold.abort())
  await page.goto(route(after, '&ansicht=links&auditMap=depth'))
  await page
    .locator('.af-structure')
    .getByRole('button', { name: /Erneut/ })
    .waitFor()

  // Thousands of pages stay readable and only the listed pages are counted as listed.
  const many = edit((value) => {
    if (value.part === 'priorities')
      return {
        ...value,
        items: value.items.map((item) => ({ ...item, affected: 4870, clicks: 1284500 })),
      }
    assert.ok(value.part === 'structure' && value.areas)
    const [area] = value.areas
    return {
      ...value,
      checked: 5000,
      areas: Array.from({ length: 12 }, (_, i) => ({
        ...area,
        folder: i < 11 ? `/sehr-langer-ordnername-${i}/` : null,
        pages: 4870 - i * 400,
        buckets: {
          zero: 0,
          one: 12,
          two: 340,
          three: 1200,
          fourFive: 2100,
          sixPlus: 900,
          unreachable: 318,
        },
      })),
    }
  })
  await replace('priorities', many)
  await page.goto(route(after))
  await first.getByRole('button', { name: '4.870 Seiten ansehen' }).waitFor()
  await sizes(page, 'thousands of affected pages')
  await replace('structure', many)
  await page.goto(route(after, '&ansicht=links&auditMap=depth'))
  await show('Weitere Ordner')
  await sizes(page, 'twelve areas')
  await page.goto('about:blank')
  await page.unrouteAll({ behavior: 'wait' })

  // A run with a limit cannot be compared. The reason stands instead of a zero.
  const partial = await crawl(website(false), 10)
  await page.goto(route(partial))
  await ranks.first().getByRole('button').waitFor()
  assert.equal(await page.getByText(/±0/).count(), 0)
  assert.ok(await page.getByTitle('Die beiden Läufe haben nicht dieselben Seiten geprüft.').count())
  await verifyLayout(page, 'partial run')

  // A running crawl keeps the last result on screen.
  await startSiteCrawl(t.db, t.fixture.owner, a, randomUUID(), { pageLimit: 100, rendering: 'off' })
  await page.goto('about:blank')
  await page.goto(route(after))
  await ranks.first().getByRole('button').waitFor()
  await sizes(page, 'running crawl')

  // Reading alone offers no task.
  const reader = await page.context().request.post(t.origin + '/api/v1/demo', {
    headers: { origin: t.origin },
    data: { profile: 'reader' },
  })
  assert.equal(reader.status(), 200)
  await page.goto('about:blank')
  await page.goto(route(after))
  await ranks.first().getByRole('button').waitFor()
  await first.getByRole('button', { name: /ansehen$/ }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Aufgabe anlegen' }).count(), 0)
  await sizes(page, 'read only')
  assert.deepEqual(errors, [])
})
