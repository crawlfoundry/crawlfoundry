// The losses of the rankings against the real server: the list, the open keyword on one time axis,
// its reasons and next step, the way in from the keyword table, the empty states, two widths, both
// themes and both languages. Another keyword must never move a card, a column or the page.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import type { Page } from 'playwright'
import { seedLosses, seedSteady, story } from '../ranking-losses-fixture.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { pictures } from './browser.ts'
import { product } from './product.ts'
import { theme } from './ranking-fixture.ts'

const shot = async (page: Page, name: string) => {
  if (pictures)
    await page.screenshot({
      path: `.agent-work/staging/browser/rueckgaenge-${name}.png`,
      fullPage: true,
    })
}
// Everything that must stay where it is and as large as it is.
const parts = [
  ...['.rl-list', '.rl-detail', '.rl-figures', '.lanes', '.rl-assessment', '.rl-reasons'],
  ...['.rl-ahead', '.rl-next', '.rl-stamp', '.rl-list .pager'],
]
const boxes = (page: Page) =>
  page.evaluate(
    (selectors) =>
      selectors.map((part) => {
        const box = document.querySelector(part)?.getBoundingClientRect()
        return [part, ...(box ? [box.left, box.top + scrollY, box.width, box.height] : [])].join(' ')
      }),
    parts,
  )

await test('losses: list, time axis, reasons, next step and empty states', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false, simulateKeywords: true })
  const { page, site } = p
  const { owner } = site.fixture
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  await using resources = new AsyncDisposableStack()
  resources.defer(() => admin.end())
  const system = { admin, epoch: site.epoch, fixture: site.fixture }
  await seedLosses(system, site.db, owner, 'https://garten.example')
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(site.origin + '/')
  const nav = page.getByRole('navigation', { name: 'Navigation' }).first()
  const overview = await nav.getByRole('link', { name: 'Übersicht', exact: true }).getAttribute('href')
  assert.ok(overview)
  const rankings = site.origin + overview + '/rankings'
  const list = page.locator('.rl-list')
  const detail = page.locator('.rl-detail')
  const rows = list.locator('tbody tr')
  const opened = async (phrase: string) => {
    await detail.getByRole('heading', { name: phrase, exact: true }).waitFor()
    await page.locator('.rl-detail:not(.rl-stale) .lanes').waitFor()
  }

  // Without a choice the largest loss is open.
  await page.goto(rankings)
  await page.getByRole('button', { name: 'Rückgänge', exact: true }).click()
  await page.waitForURL((url) => url.pathname.endsWith('/rankings/losses'))
  await detail.locator('.lanes').waitFor()
  assert.equal(await rows.count(), 18)
  assert.equal(await list.locator('tr.row-marked').count(), 1)
  await verifyLayout(page, 'losses')
  await accessibility(page)
  await shot(page, 'liste-1440-hell')
  // A volume names where it came from in the tip.
  await list.locator('.src-v').first().hover()
  const tip = page.getByRole('tooltip')
  await tip.getByText('Suchvolumen im Monat').waitFor()
  assert.deepEqual(await tip.locator('dt').allTextContents(), ['Eigene Eingabe'])
  await page.mouse.move(0, 0)
  await tip.waitFor({ state: 'hidden' })
  const before = await boxes(page)

  // The whole story of one keyword. The address names it.
  await list.getByRole('button', { name: 'Nach Suchen sortieren' }).click()
  await rows.first().getByRole('link', { name: story }).waitFor()
  await rows.first().click()
  await page.waitForURL(/\/rankings\/losses\/hochbeet%20bepflanzen/)
  await opened(story)
  await shot(page, 'hochbeet-1440-hell')
  const said = await detail.innerText()
  for (const text of [
    'KI-Übersicht seit',
    'Unsere Tipps rund ums Hochbeet',
    'dann 1.120',
    'pflanzenhof.example',
    'offen',
    'Das spricht dafür',
    'Das spricht dagegen',
  ])
    assert.ok(said.includes(text), text)
  assert.ok(await detail.locator('.lane-block.hatched').count())
  assert.equal(new URL(page.url()).searchParams.has('keyword'), false)
  assert.deepEqual(await boxes(page), before)
  await accessibility(page)
  await theme(page, true)
  await shot(page, 'hochbeet-1440-dunkel')
  await accessibility(page)
  await theme(page, false)

  // Hold a different keyword in flight while the story still occupies the card.
  const gate = Promise.withResolvers<void>()
  await page.route(
    '**/rankings/losses/detail',
    async (route) => {
      await gate.promise
      await route.continue()
    },
    { times: 1 },
  )
  await rows.nth(3).click()
  try {
    await page.locator('.rl-detail.rl-stale').waitFor()
    const actions = detail.locator('.rl-actions button')
    assert.equal(await actions.count(), 2)
    assert.equal(await detail.locator('.rl-actions button:enabled').count(), 0)
  } finally {
    gate.resolve()
  }
  await page.locator('.rl-detail.rl-stale').waitFor({ state: 'detached' })

  // Every kind of keyword: out of the list, without any list of results, without any hint.
  for (const phrase of [
    'gießkanne',
    'hecke immergrün',
    'rosen schneiden herbst',
    'pflanzerde torffrei',
  ]) {
    await page.goto(rankings + '/losses/' + encodeURIComponent(phrase))
    await opened(phrase)
    assert.deepEqual(await boxes(page), before, phrase)
    await shot(page, phrase.split(' ')[0]!.replace('ß', 'ss') + '-1440-hell')
  }
  p.clean()

  // What the pages ahead do differently. The worker cannot open them here, so the answer is given.
  await page.route('**/rankings/losses/detail', async (route) => {
    const answer = await route.fetch()
    const body = (await answer.json()) as { diagnosis: object }
    const ahead = {
      ...{ state: 'complete', startedAt: Date.now(), pages: 8 },
      measures: [
        { measure: 'words', own: 1120, ahead: 1960 },
        { measure: 'headings', own: 9, ahead: 17 },
        { measure: 'internalLinks', own: null, ahead: 42 },
      ],
      topics: ['Schichten', 'Mischkultur', 'Fruchtfolge', 'Pflanzplan für den Halbschatten', 'Drainage'],
    }
    await route.fulfill({ response: answer, json: { ...body, diagnosis: { ...body.diagnosis, ahead } } })
  })
  await page.goto(rankings + '/losses/' + encodeURIComponent(story))
  await opened(story)
  await detail.getByText('Mischkultur').waitFor()
  assert.deepEqual(await boxes(page), before)
  await shot(page, 'vergleich-1440-hell')
  await page.unroute('**/rankings/losses/detail')

  // A task for the keyword. The card keeps its size.
  await detail.getByRole('button', { name: 'Als Aufgabe anlegen' }).click()
  await detail.getByRole('button', { name: 'Aufgabe öffnen' }).waitFor()
  assert.deepEqual(await boxes(page), before)

  // Search and kind.
  await page.goto(rankings + '/losses')
  await list.getByLabel('Keyword suchen').fill('gibt es nicht')
  await list.getByText('Kein Rückgang passt dazu.').waitFor()
  await shot(page, 'kein-treffer-1440-hell')
  await page.goto(rankings + '/losses/unbekannt')
  await page.getByText('Dieses Keyword gibt es in dieser Auswahl nicht').waitFor()
  await shot(page, 'unbekannt-1440-hell')

  // The way in from the keyword table.
  await page.goto(rankings + '?view=keywords&q=hochbeet')
  await page
    .getByRole('main')
    .locator('td')
    .getByTitle(/Rückgang von hochbeet bepflanzen/)
    .click()
  await opened(story)

  await page.goto(rankings + '/losses/' + encodeURIComponent(story) + '?q=unrelated')
  await opened(story)
  type Lookup = { filter?: { ids?: string[] } } | null
  const lookup = page.waitForRequest(
    (req) => req.url().endsWith('/rankings/keywords') && !!(req.postDataJSON() as Lookup)?.filter?.ids,
  )
  await detail.getByRole('button', { name: 'Verlauf öffnen' }).click()
  assert.equal(((await lookup).postDataJSON() as Lookup)?.filter?.ids?.length, 1)
  await page.getByRole('dialog').getByRole('heading', { name: story }).waitFor()
  await page.keyboard.press('Escape')
  await page.goto(rankings + '/losses/' + encodeURIComponent(story))
  await opened(story)

  // English.
  await page.getByRole('button', { name: /· EN$/ }).click()
  await detail.getByRole('heading', { name: 'Next step' }).waitFor()
  await shot(page, 'hochbeet-1440-englisch')
  assert.deepEqual(await boxes(page), before)
  await page.getByRole('button', { name: /· DE$/ }).click()

  // On a phone the list and the keyword take turns.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(rankings + '/losses')
  await list.waitFor()
  assert.equal(await detail.isVisible(), false)
  await verifyLayout(page, 'losses-390')
  await shot(page, 'liste-390-hell')
  await page.goto(rankings + '/losses/' + encodeURIComponent(story))
  await opened(story)
  assert.equal(await list.isVisible(), false)
  await verifyLayout(page, 'loss-390')
  await shot(page, 'hochbeet-390-hell')
  await detail.getByRole('button', { name: 'Alle Rückgänge' }).click()
  await list.waitFor()
  await page.setViewportSize({ width: 1440, height: 1000 })

  // Too few measurements, then nothing lost.
  const measured = await seedSteady(system, site.db, owner)
  await measured([0])
  const other = (await page.evaluate(async (id) => {
    const data = (await (await fetch('/api/v1/dashboard')).json()) as {
      sites: { workspaceId: string; slug: string }[]
    }
    return data.sites.find((row) => row.workspaceId === id)?.slug
  }, site.fixture.b as string))!
  assert.ok(other)
  const steady = rankings.replace(/\/w\/[^/]+/, '/w/' + other) + '/losses'
  await page.goto(steady)
  await page.getByRole('button', { name: '7 Tage ansehen' }).waitFor()
  await shot(page, 'zu-wenig-1440-hell')
  await page.getByRole('button', { name: '7 Tage ansehen' }).click()
  await page.getByText('Noch nichts zu vergleichen').waitFor()
  await shot(page, 'zu-wenig-7-tage-1440-hell')
  await measured([98, 50, 7])
  await page.goto(steady)
  await page.getByText('Kein Keyword ist gefallen').waitFor()
  await shot(page, 'nichts-gefallen-1440-hell')
  await page.goto(steady + '/fahrradkorb')
  await detail.getByRole('heading', { name: 'fahrradkorb' }).waitFor()
  assert.equal(await detail.getByRole('button', { name: 'Als Aufgabe anlegen' }).count(), 0)
  p.clean()
})
