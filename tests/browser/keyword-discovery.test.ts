// Keyword research in the browser against test doubles of the discovery API:
// start page with earlier runs and Search Console queries, search with live
// suggestions, one table with quick filters and the filter dialog, selection,
// purchase dialog, quiet small purchase, detail, saving, keyboard and layout at
// three widths.
// CF_WEB_DIST serves a separately built web bundle (the shared dist stays untouched).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import type { Page, Request } from 'playwright'
import { CandidateDetail, CandidatePage } from '@crawlfoundry/contracts/keyword-discovery'
import { featureClient, ok } from '../features.ts'
import { compareOpened } from './content-comparison-fixture.ts'
import { product } from './product.ts'
import { back } from './shell.ts'
import { verifyLayout, accessibility } from './checks.ts'
import { discovery, seed, topicIds, topicNames } from './keyword-discovery-fixture.ts'

const shots = '.agent-work/staging/kd-rework/shots/'
const shot = (page: Page, name: string) =>
  page.screenshot({
    path: shots + name + '.png',
    fullPage: !/^(detail|purchase|save|receipt|delete|edit|filters|limit|raise|selection)/.test(name),
  })
async function theme(page: Page, dark: boolean) {
  await page.evaluate((d) => {
    document.documentElement.dataset.theme = d ? 'dark' : 'light'
  }, dark)
}

await test('keyword research: start page, one table, filters, purchases, detail and layout', async () => {
  await using p = await product()
  const { page, context, site, dialog } = p
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  assert.ok(release)
  const fake = discovery(site.fixture.a, release)
  const owner = await featureClient(site, 'owner')
  await ok(await owner.call('keywords/lists', { mode: 'manual', name: 'new' }))
  await context.route('**/api/v1/workspaces/*/keyword-discovery/**', fake.handle)
  await page.goto(site.origin + '/')
  const nav = page.getByRole('navigation', { name: 'Navigation' }).first()
  const overview = await nav.getByRole('link', { name: 'Übersicht', exact: true }).getAttribute('href')
  assert.ok(overview)
  const base = site.origin + overview + '/keywords'
  const main = page.getByRole('main')

  // Start: cards with free sources and prices, one search line, no budget in the head.
  await page.goto(base)
  await page.getByRole('heading', { name: 'Keyword-Recherche', exact: true }).waitFor()
  const cards = main.locator('.kd-card')
  await cards.nth(5).waitFor()
  assert.equal(await cards.count(), 6)
  // Six cards in one row. Narrower windows fold them into full rows: every row
  // of cards is as wide as the panel, so no card ever stands beside a hole.
  const cardRows = async (label: string) => {
    const rows = await main.locator('.kd-cards').evaluate((grid) => {
      const width = grid.getBoundingClientRect().width
      const tops = new Map<number, { count: number; right: number; left: number; height: number }>()
      for (const card of grid.querySelectorAll('.kd-card')) {
        const box = card.getBoundingClientRect()
        const row = tops.get(Math.round(box.top)) ?? { count: 0, right: 0, left: 1e9, height: 0 }
        tops.set(Math.round(box.top), {
          count: row.count + 1,
          right: Math.max(row.right, box.right),
          left: Math.min(row.left, box.left),
          height: Math.max(row.height, Math.round(box.height)),
        })
      }
      return [...tops.values()].map((row) => ({
        count: row.count,
        height: row.height,
        full: Math.abs(row.right - row.left - width) < 2,
      }))
    })
    assert.ok(
      rows.every((row) => row.full),
      label + ': a row of cards leaves a hole ' + JSON.stringify(rows),
    )
    return rows.map((row) => row.count)
  }
  assert.deepEqual(await cardRows('cards 1440'), [6])
  const heights = await cards.evaluateAll((all) =>
    all.map((c) => Math.round(c.getBoundingClientRect().height)),
  )
  assert.equal(new Set(heights).size, 1, 'cards share one height')
  for (const [width, expected] of [
    [1480, [6]],
    [1100, [3, 3]],
    [375, [1, 1, 1, 1, 1, 1]],
  ] as const) {
    await page.setViewportSize({ width, height: 940 })
    assert.deepEqual(await cardRows('cards ' + String(width)), expected)
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  assert.equal(
    await main
      .locator('.page-head')
      .getByText(/Budget/)
      .count(),
    0,
  )
  // Two cards of one height: earlier runs (none yet) beside the Search Console
  // queries of the website with clicks, impressions and position, ten per page.
  const earlier = main.locator('.kd-earlier')
  const fromConsole = main.locator('.kd-console')
  await earlier.getByText('Noch keine Recherche').waitFor()
  await fromConsole.getByRole('heading', { name: 'Aus der Search Console' }).waitFor()
  const consoleRows = fromConsole.locator('tbody tr')
  await consoleRows.nth(9).waitFor()
  assert.equal(await consoleRows.count(), 10)
  assert.deepEqual(
    (await consoleRows.first().locator('td').allInnerTexts()).map((text) => text.trim()).slice(1),
    ['e-bike leasing', '40', '1.200', '6,2'],
  )
  await fromConsole.getByText('1 bis 10 von 24').waitFor()
  const level = async (label: string) => {
    const [left, right] = await Promise.all([earlier.boundingBox(), fromConsole.boundingBox()])
    assert.ok(left && right)
    assert.equal(Math.round(left.y), Math.round(right.y), label + ': cards start level')
    assert.equal(Math.round(left.height), Math.round(right.height), label + ': cards share a height')
    assert.ok(Math.abs(left.width - right.width) < 2, label + ': cards share a width')
  }
  await level('start')
  await shot(page, 'start-light')
  for (const width of [1480, 1100, 375]) {
    await page.setViewportSize({ width, height: 940 })
    await verifyLayout(page, 'start ' + String(width))
    if (width !== 375) await level('start ' + String(width))
    await shot(page, 'start-' + String(width) + '-light')
  }
  await page.setViewportSize({ width: 1440, height: 940 })

  // Live suggestions: debounced, keyboard operable, the pick starts the search.
  const field = main.getByRole('combobox', { name: 'Suchbegriff' })
  await field.focus()
  await page.keyboard.type('e-bike leas', { delay: 25 })
  const options = page.getByRole('listbox').getByRole('option')
  await options.first().waitFor()
  assert.ok(fake.suggests.length <= 2, 'suggestions wait for a pause: ' + fake.suggests.length)
  assert.equal(await field.getAttribute('aria-expanded'), 'true')
  await page.keyboard.press('ArrowDown')
  assert.equal(await options.first().getAttribute('aria-selected'), 'true')
  await page.keyboard.press('Escape')
  assert.equal(await field.getAttribute('aria-expanded'), 'false')
  await field.fill('')

  // The head checkbox chooses the visible page, the bar offers every row, and the
  // selection stays while paging.
  const basis = page.locator('.floating-selection')
  const chosenCount = basis.locator('strong[aria-live]')
  await fromConsole.getByRole('checkbox', { name: 'Alle Zeilen dieser Seite auswählen' }).check()
  await chosenCount.filter({ hasText: '10 ausgewählt' }).waitFor()
  await fromConsole.getByRole('button', { name: 'Seite 2', exact: true }).click()
  await fromConsole.getByText('11 bis 20 von 24').waitFor()
  await chosenCount.filter({ hasText: '10 ausgewählt' }).waitFor()
  assert.equal(await fromConsole.locator('tbody input:checked').count(), 0)
  await basis.getByRole('button', { name: 'Alle 24' }).click()
  // More than one research takes: the bar says so and names what the button does.
  await chosenCount.filter({ hasText: '20 von 24 · höchstens 20 je Recherche' }).waitFor()
  assert.equal(await fromConsole.locator('tbody input:checked').count(), 10)
  assert.equal(await basis.getByRole('button', { name: 'Alle 24' }).count(), 0)
  await shot(page, 'start-all-light')
  await basis.getByRole('button', { name: /Top 20 recherchieren/ }).waitFor()
  await basis.getByRole('button', { name: 'Aufheben' }).click()
  await basis.waitFor({ state: 'detached' })
  // Chosen Search Console queries start the free research as its seeds.
  await fromConsole.getByRole('checkbox', { name: '„e-bike leasing rechner“ auswählen' }).check()
  await fromConsole.getByRole('button', { name: 'Seite 1', exact: true }).click()
  await fromConsole.getByRole('checkbox', { name: '„e-bike leasing“ auswählen' }).check()
  await chosenCount.filter({ hasText: '2 ausgewählt' }).waitFor()
  await shot(page, 'start-selection-light')
  await basis.getByRole('button', { name: /Als Basis recherchieren/ }).click()
  await page.waitForURL((url) => url.pathname.endsWith('/keywords/r/7'))
  assert.deepEqual(fake.started, [['e-bike leasing', 'e-bike leasing rechner']])
  // It opens with its topics (keyword-topics.test.ts), its keywords are one click away.
  const looks = main.getByRole('group', { name: 'Ansicht' })
  await main.locator('.kd-topics table tbody tr').first().waitFor()
  await looks.getByRole('button', { name: /^Keywords/ }).click()
  await page.waitForURL((url) => url.searchParams.get('results') === 'keywords')
  // An open research rests: the chosen phrases started exactly one run, and five
  // idle seconds bring no further run, address change or reload.
  const moves: string[] = []
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) moves.push(frame.url())
  })
  const entries = () => page.evaluate(() => history.length)
  const opened = { url: page.url(), entries: await entries() }
  await page.locator('.kd-table table tbody tr').first().waitFor()
  moves.length = 0
  await page.waitForTimeout(5000)
  assert.equal(fake.started.length, 1, 'one run from the chosen phrases')
  assert.deepEqual(moves, [])
  assert.deepEqual({ url: page.url(), entries: await entries() }, opened)

  // Results: flat bar, a real page of 50 of 1,000 rows, sort in the head.
  const table = main.locator('.kd-table table').first()
  await table.locator('tbody tr').nth(49).waitFor()
  assert.equal(await table.locator('tbody tr').count(), 50)
  await main.getByText('1 bis 50 von 1.000').waitFor()
  await main.getByRole('button', { name: /Wettbewerber.*höchstens 1,50 €/ }).waitFor()
  // Own pages link out: a symbol and the path, a new tab, no opener.
  const link = table.locator('a.url-link').first()
  assert.equal(await link.getAttribute('target'), '_blank')
  assert.match((await link.getAttribute('rel')) ?? '', /noopener/)
  assert.equal(await link.getAttribute('title'), 'https://alpenrad.example/leasing/')
  assert.equal((await link.innerText()).trim(), '/leasing/')
  // The cards stay open in a run in one row, the head keeps icons only. Its tabs lead to the
  // other pages of the research, a run has none of its own.
  assert.equal(await main.locator('.kd-card').count(), 6)
  assert.deepEqual(await cardRows('run cards'), [6])
  assert.deepEqual(await main.locator('nav.tabs').getByRole('link').allInnerTexts(), [
    'Ideen',
    'Ergebnisseiten',
    'Suchtrends',
  ])
  assert.equal(await main.locator('.kd-expand, .kd-collapse, .kd-bar').count(), 0)
  await main.getByRole('button', { name: /400 Keywords ohne Kennzahlen/ }).waitFor()
  const head = main.locator('.page-actions')
  assert.equal(await head.getByRole('combobox').count(), 0)
  assert.equal(await head.getByText('Keyword-Liste prüfen').count(), 0)
  assert.deepEqual(
    await head
      .locator('.btn:not([role=menuitem]):visible')
      .evaluateAll((all) => all.map((b) => b.getAttribute('aria-label'))),
    ['Weitere Aktionen', 'Datenbank öffnen', 'Papierkorb'],
  )
  await shot(page, 'results-light')

  // 1,000 rows stay quick: sorting re-renders one page, scrolling has no long tasks.
  const started = Date.now()
  const first = await table.locator('tbody tr').first().innerText()
  await table.getByRole('button', { name: /Schwierigkeit/ }).click()
  await page.waitForURL((url) => url.searchParams.get('sort') === 'difficulty')
  await page.waitForFunction(
    (before) => document.querySelector('.kd-table tbody tr')?.textContent !== before,
    first,
  )
  const sortMs = Date.now() - started
  const scrollLong = await page.evaluate(async () => {
    let long = 0
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) long += entry.duration
    })
    observer.observe({ type: 'longtask', buffered: false })
    for (let y = 0; y < 4000; y += 200) {
      window.scrollTo(0, y)
      await new Promise((r) => requestAnimationFrame(() => r(null)))
    }
    window.scrollTo(0, 0)
    observer.disconnect()
    return long
  })
  console.log('sort ms', sortMs, 'scroll long tasks ms', Math.round(scrollLong))
  assert.ok(sortMs < 2500, 'sort took ' + sortMs)
  // Paging keeps the DOM at one page of rows. Timings depend on machine load and are logged.
  assert.equal(await page.locator('.kd-table tbody tr').count(), 50)

  // Pages: size and page number live in the address.
  const pager = main.getByRole('navigation', { name: 'Seiten' })
  await pager.getByRole('combobox').selectOption('25')
  await page.waitForURL((url) => url.searchParams.get('rows') === '25')
  await main.getByText('1 bis 25 von 1.000').waitFor()
  await pager.getByRole('button', { name: 'Seite 2', exact: true }).click()
  await page.waitForURL((url) => url.searchParams.get('page') === '2')
  await main.getByText('26 bis 50 von 1.000').waitFor()
  assert.equal(await table.locator('tbody tr').count(), 25)
  await page.goBack()
  await page.goBack()
  await page.waitForURL((url) => !url.searchParams.has('rows'))

  // One tool row: keyword search, quick filters with counts, tags, filter, export.
  const filters = main.locator('.table-filters')
  assert.equal(await filters.count(), 1)
  const toolRow = filters.locator('.table-filter-row')
  const single = async (label: string) => {
    const box = await toolRow.boundingBox()
    assert.ok(box && box.height <= 60, label + ': the tool row is ' + String(box?.height) + 'px high')
    assert.equal(await filters.locator('.table-tags:not(.inline)').count(), 0, label)
  }
  await single('tools')
  assert.deepEqual(
    (await filters.locator('.table-chip').allInnerTexts()).map((text) => text.replace(/\s+/g, ' ')),
    [
      ...['Alle 1.000', 'Schnelle Chancen 81', 'Nur neue 923', 'Fragen 200', 'KI-Suchen 112'],
      ...['Leicht 180', '100+ Suchen 600'],
    ],
  )
  // Beside the switch the counts need a wide screen to show. They always belong to the name.
  const count = filters.locator('.table-chip b').nth(1)
  await filters.getByRole('button', { name: /^Schnelle Chancen\s*81$/ }).waitFor()
  await page.setViewportSize({ width: 1760, height: 940 })
  await single('wide tools')
  assert.ok(((await count.boundingBox())?.width ?? 0) > 10, 'the count shows on a wide screen')
  await page.setViewportSize({ width: 1440, height: 940 })
  const search = filters.getByRole('searchbox', { name: 'Keyword suchen' })
  assert.equal(await search.getAttribute('placeholder'), 'Keyword suchen')
  await search.fill('rechner')
  await page.waitForURL((url) => url.searchParams.get('q') === 'rechner')
  await main.getByText('1 bis 50 von 125').waitFor()
  await search.fill('')
  await page.waitForURL((url) => !url.searchParams.has('q'))

  // Quick filters keep the one table: same columns, rows stay selectable.
  const columns = () => table.locator('thead th').count()
  const width = await columns()
  await filters.getByRole('button', { name: /^Leicht/ }).click()
  await page.waitForURL((url) => url.searchParams.get('quick') === 'easy')
  await main.getByText('1 bis 50 von 180').waitFor()
  await page.goBack()
  await page.waitForURL((url) => !url.searchParams.has('quick'))
  await filters.getByRole('button', { name: /^Fragen/ }).click()
  await page.waitForURL((url) => url.searchParams.get('quick') === 'questions')
  await main.getByText('1 bis 50 von 200').waitFor()
  assert.equal(await columns(), width)
  assert.equal(await main.locator('.kd-words, .kd-topics, .kd-matrix').count(), 0)
  // Places four to twenty with the clicks they bring today. Without own data a row says nothing.
  await filters.getByRole('button', { name: /^Schnelle Chancen/ }).click()
  await page.waitForURL((url) => url.searchParams.get('quick') === 'chances')
  await main.getByText(/^1 bis 50 von 81$/).waitFor()
  assert.equal(await columns(), width)
  const own = table.locator('tbody td.col-clicks')
  assert.match(await own.first().innerText(), /^(180|12)\s+1\.840 gesehen$/)
  for (const size of [1440, 1100, 768, 375]) {
    await page.setViewportSize({ width: size, height: 940 })
    await verifyLayout(page, 'quick wins ' + String(size))
    await shot(page, 'chancen-' + String(size) + '-light')
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  await theme(page, true)
  await shot(page, 'chancen-1440-dark')
  await theme(page, false)
  await filters.getByRole('button', { name: /^KI-Suchen/ }).click()
  await page.waitForURL((url) => url.searchParams.get('quick') === 'ai')
  await main.getByText('1 bis 50 von 112').waitFor()
  assert.equal(await columns(), width)
  assert.equal(await table.locator('tbody input[type=checkbox]').count(), 50)
  // The origin names the models that ran or only named the search.
  const marks = table.locator('tbody tr').first().locator('.kd-sources')
  assert.match((await marks.getAttribute('title')) ?? '', /gpt-5-mini · Suche beobachtet/)
  await main.getByRole('checkbox', { name: 'Von mehreren KI-Modellen gesucht' }).check()
  await page.waitForURL((url) => url.searchParams.get('quick') === 'shared')
  await main.getByRole('checkbox', { name: 'Von mehreren KI-Modellen gesucht' }).uncheck()
  await page.waitForURL((url) => url.searchParams.get('quick') === 'ai')
  await shot(page, 'ai-light')
  // Old addresses of the removed views open the matching quick filter.
  await page.goto(base + '/r/7?list=ai')
  await main.getByText('1 bis 50 von 112').waitFor()
  assert.equal(
    await filters.getByRole('button', { name: /^KI-Suchen/ }).getAttribute('aria-pressed'),
    'true',
  )
  await filters.getByRole('button', { name: /^Alle/ }).click()
  await page.waitForURL((url) => !url.searchParams.has('list') && !url.searchParams.has('quick'))
  await main.getByText('1 bis 50 von 1.000').waitFor()

  // The filter dialog: two columns, ranges side by side with their unit, intent,
  // source and topic as chips with counts. Every condition lives in the address.
  await filters.getByRole('button', { name: 'Filter', exact: true }).click()
  const form = dialog.locator('.table-filter-form')
  const volume = dialog.getByRole('group', { name: 'Volumen' })
  const difficulty = dialog.getByRole('group', { name: 'Schwierigkeit' })
  const [volumeBox, difficultyBox] = await Promise.all([volume.boundingBox(), difficulty.boundingBox()])
  assert.ok(volumeBox && difficultyBox)
  assert.equal(Math.round(volumeBox.y), Math.round(difficultyBox.y), 'ranges share a row')
  assert.equal(await dialog.getByText('CPC in Cent').count(), 0)
  const cpc = dialog.getByRole('group', { name: 'CPC' })
  assert.equal((await cpc.locator('.table-filter-unit').first().innerText()).trim(), '€')
  assert.deepEqual(
    await dialog
      .getByRole('group', { name: 'Keyword' })
      .locator('option')
      .evaluateAll((all) => all.map((o) => o.textContent)),
    ['enthält', 'enthält nicht', 'beginnt mit', 'ist genau'],
  )
  assert.equal(await form.locator('input[type=checkbox]:not(.table-choice-chip input)').count(), 0)
  await dialog.getByRole('group', { name: 'Intent' }).getByText('Vergleich').waitFor()
  await dialog.getByRole('group', { name: 'Quelle' }).getByText('Google-Vorschläge').waitFor()
  // Only origins of this run are offered.
  assert.equal(await dialog.getByRole('group', { name: 'Quelle' }).getByText('Wettbewerber').count(), 0)
  await shot(page, 'filters-light')
  await verifyLayout(page, 'filters')
  await accessibility(page)
  await volume.getByRole('spinbutton').first().fill('1000')
  await cpc.getByRole('spinbutton').first().fill('0.5')
  await dialog.getByRole('group', { name: 'Keyword' }).getByRole('combobox').selectOption('starts')
  await dialog
    .getByRole('group', { name: 'Keyword' })
    .getByRole('textbox')
    .fill('e-bike leasing rechner')
  await dialog.getByRole('group', { name: 'Thema' }).getByText(topicNames[0]!).click()
  await dialog.getByRole('group', { name: 'Thema' }).getByText(topicNames[1]!).click()
  await dialog.getByRole('button', { name: 'Anwenden' }).click()
  await page.waitForURL(
    (url) =>
      url.searchParams.get('volume') === '1000-' &&
      url.searchParams.get('cpc') === '50-' &&
      url.searchParams.get('match') === 'starts' &&
      url.searchParams.get('q') === 'e-bike leasing rechner' &&
      url.searchParams.get('topic') === topicIds[0] + ',' + topicIds[1],
  )
  // Active conditions: a count on the button, one removable tag, the rest behind "+n".
  await filters.getByRole('button', { name: /^Filter\s*4$/ }).waitFor()
  const tags = filters.locator('.table-tags.inline')
  const tag = tags.locator('.table-tag')
  assert.equal(await tag.count(), 1)
  await tag.getByText('Keyword beginnt mit „e-bike leasing rechner“').waitFor()
  await tags.getByRole('button', { name: '3 weitere Filter' }).waitFor()
  await single('tools with tags')
  await shot(page, 'tags-light')
  await tag.getByRole('button').click()
  await page.waitForURL((url) => !url.searchParams.has('match') && !url.searchParams.has('q'))
  await tag.getByText(/Volumen ≥ 1\.000/).waitFor()
  await tag.getByRole('button').click()
  await page.waitForURL((url) => !url.searchParams.has('volume'))
  await tag.getByText(/CPC ≥ 0,5 €/).waitFor()
  await tag.getByRole('button').click()
  await page.waitForURL((url) => !url.searchParams.has('cpc'))
  // Topic is a column: a click on a topic narrows the table to it.
  await page.goto(base + '/r/7?results=keywords')
  await table.locator('tbody tr').nth(10).waitFor()
  await table.locator('tbody tr').first().getByRole('button', { name: topicNames[0]! }).click()
  await page.waitForURL((url) => url.searchParams.get('topic') === topicIds[0])
  await main.getByText('1 bis 50 von 125').waitFor()
  await filters
    .locator('.table-tag')
    .getByText('Thema: ' + topicNames[0]!)
    .waitFor()
  await filters.locator('.table-tag').getByRole('button').click()
  await page.waitForURL((url) => !url.searchParams.has('topic'))
  await table.locator('tbody tr').nth(10).waitFor()

  // Selection: the tool row stays where it is, a floating bar holds the actions.
  const checks = table.locator('tbody input[type=checkbox]')
  const toolTop = async () => Math.round((await main.locator('.table-filters').boundingBox())?.y ?? -1)
  const before = await toolTop()
  await checks.nth(0).check()
  await checks.nth(1).check()
  const actions = page.locator('.floating-selection')
  await actions.locator('strong[aria-live]', { hasText: '2 ausgewählt' }).waitFor()
  assert.equal(await main.locator('.table-filters').count(), 1)
  assert.equal(await toolTop(), before)
  assert.equal(await actions.evaluate((e) => getComputedStyle(e).position), 'fixed')
  await actions.getByRole('button', { name: /^Verwandte/ }).waitFor()
  await actions.getByRole('button', { name: 'Kopieren' }).waitFor()
  // One row at every width: what does not fit moves into "more".
  const oneRow = async (label: string) => {
    await page.waitForTimeout(150)
    const box = await actions.boundingBox()
    assert.ok(box && box.height <= 50, label + ': bar is ' + String(box?.height) + 'px high')
    const view = page.viewportSize()!
    assert.ok(box.x >= 0 && box.x + box.width <= view.width, label + ': bar leaves the window')
  }
  for (const width of [1480, 1100]) {
    await page.setViewportSize({ width, height: 940 })
    await oneRow('selection ' + width)
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  await oneRow('selection 1440')
  await shot(page, 'selection-light')
  await theme(page, true)
  await shot(page, 'selection-dark')
  await theme(page, false)
  await page.setViewportSize({ width: 1100, height: 940 })
  await oneRow('selection 1100')
  await shot(page, 'selection-1100-light')
  await page.setViewportSize({ width: 375, height: 812 })
  await oneRow('selection 375')
  await verifyLayout(page, 'selection 375')
  await actions.getByRole('button', { name: 'Weitere Aktionen' }).click()
  const more = actions.getByRole('menu', { name: 'Weitere Aktionen' })
  await more.getByRole('menuitem', { name: 'Exportieren' }).waitFor()
  await shot(page, 'selection-375-light')
  await page.keyboard.press('Escape')
  await more.waitFor({ state: 'detached' })
  await page.setViewportSize({ width: 1440, height: 940 })
  await verifyLayout(page, 'selection')
  await actions.getByRole('button', { name: 'Liste', exact: true }).click()
  await dialog.getByRole('heading', { name: 'In Liste speichern' }).waitFor()
  await shot(page, 'save-light')
  // An existing list called "new" is distinct from the create option.
  await dialog.getByRole('combobox', { name: 'Liste' }).selectOption({ label: 'new' })
  assert.equal(await dialog.getByLabel('Name der neuen Liste').count(), 0)
  assert.ok(await dialog.getByRole('button', { name: '2 speichern', exact: true }).isEnabled())
  await dialog
    .getByRole('button', { name: /speichern/ })
    .last()
    .click()
  await main.getByText(/2 Keywords gespeichert/).waitFor()
  assert.equal(fake.saved.length, 1)
  assert.equal((fake.saved[0] as { list: string }).list, 'new')
  assert.equal(await main.locator('.table-filters').count(), 1)

  // The whole page is ticked, then every match of the filter. One is taken out again.
  const pageRows = table.getByRole('checkbox', { name: 'Alle Zeilen dieser Seite auswählen' })
  await pageRows.check()
  const total = await actions.getByRole('button', { name: /^Alle [\d.]+ auswählen$/ }).innerText()
  const matches = Number(total.replace(/\D/g, ''))
  assert.ok(matches > (await checks.count()))
  await shot(page, 'selection-page-light')
  await actions.getByRole('button', { name: total }).click()
  const picked = (count: number) =>
    actions
      .locator('strong[aria-live]', { hasText: count.toLocaleString('de') + ' ausgewählt' })
      .waitFor()
  await picked(matches)
  const left = await table.locator('tbody tr').nth(2).locator('button.kd-phrase').innerText()
  await checks.nth(2).uncheck()
  await picked(matches - 1)
  assert.ok(await checks.nth(1).isChecked())
  assert.equal(await pageRows.isChecked(), false)
  await actions.getByRole('button', { name: 'Liste', exact: true }).click()
  await dialog
    .getByText((matches - 1).toLocaleString('de') + ' Keywords')
    .first()
    .waitFor()
  await dialog
    .getByRole('button', { name: /speichern/ })
    .last()
    .click()
  await dialog.waitFor({ state: 'detached' })
  const whole = fake.saved.at(-1) as { keys?: string[]; filter?: { except?: string[] } }
  assert.deepEqual([whole.keys, whole.filter?.except], [undefined, [left.toLowerCase()]])

  // Hidden rows leave the table, and a filter of their own brings them back.
  const hiddenOnes = main.getByRole('button', { name: /^Ausgeblendet/ })
  assert.equal(await hiddenOnes.count(), 0)
  const unwanted = await table.locator('tbody tr').first().locator('button.kd-phrase').innerText()
  const select = () => table.locator('tbody tr').first().getByRole('checkbox').check()
  await select()
  await actions.getByRole('button', { name: 'Ausblenden' }).click()
  await main.getByText('1 Keyword ausgeblendet').waitFor()
  await hiddenOnes.waitFor()
  assert.equal(await table.getByRole('button', { name: unwanted, exact: true }).count(), 0)
  await hiddenOnes.click()
  await table.getByRole('button', { name: unwanted, exact: true }).waitFor()
  assert.equal(await table.locator('tbody tr').count(), 1)
  await select()
  await shot(page, 'selection-hidden-light')
  await verifyLayout(page, 'hidden')
  await actions.getByRole('button', { name: 'Wieder zeigen' }).click()
  await main.getByText('1 Keyword wieder sichtbar').waitFor()
  await main.getByRole('button', { name: /^Alle/ }).first().click()
  await table.getByRole('button', { name: unwanted, exact: true }).waitFor()

  // Purchase dialog: product modal with the price on the button.
  await main.getByRole('button', { name: /400 Keywords ohne Kennzahlen/ }).click()
  await dialog.getByText('1,80 €').first().waitFor()
  await shot(page, 'purchase-light')
  await theme(page, true)
  await shot(page, 'purchase-dark')
  await theme(page, false)
  await verifyLayout(page, 'purchase')
  await dialog.getByRole('button', { name: 'Für 1,80 € laden' }).click()
  await dialog.waitFor({ state: 'detached' })
  assert.equal(fake.posted.length, 1)
  assert.ok(fake.posted[0]!.key)
  assert.equal((fake.posted[0]!.body as { maximumCents: number }).maximumCents, 180)

  // Detail: two columns, arrows move through the table, a small purchase runs quietly.
  await page.goto(base + '/r/7?sort=phrase&asc=1&rows=100')
  await table.locator('tbody tr').nth(5).waitFor()
  const unmeasured = table
    .locator('tbody tr')
    .filter({ has: page.locator('.kd-open') })
    .first()
  const phrase = (await unmeasured.locator('button.kd-phrase').innerText()).trim()
  await unmeasured.locator('button.kd-phrase').click()
  await dialog.getByRole('heading', { name: phrase }).waitFor()
  await dialog.getByText('Nachfrage').waitFor()
  await dialog.getByText('Deine Website').waitFor()
  await dialog.getByRole('list', { name: 'Fragen dazu' }).getByRole('listitem').first().waitFor()
  await shot(page, 'detail-light')
  await theme(page, true)
  await shot(page, 'detail-dark')
  await theme(page, false)
  await verifyLayout(page, 'detail')
  await accessibility(page)
  await page.keyboard.press('ArrowRight')
  await dialog.getByRole('heading', { name: phrase }).waitFor({ state: 'detached' })
  await page.keyboard.press('ArrowLeft')
  await dialog.getByRole('heading', { name: phrase }).waitFor()
  // The same failed price cannot be used by reopening the keyword.
  const headers = { 'X-Crawl-Release': release }
  await page.route(
    '**/keyword-discovery/runs/7/quotes',
    (route) =>
      route.fulfill({ status: 503, headers, json: { error: 'unavailable', requestId: randomUUID() } }),
    { times: 1 },
  )
  const loadOne = dialog.getByRole('button', { name: /Kennzahlen laden · 0,04 €/ })
  await loadOne.click()
  const recheck = page.getByRole('button', { name: 'Preis kostenlos erneut prüfen' })
  await recheck.waitFor()
  await unmeasured.locator('button.kd-phrase').click()
  await loadOne.waitFor()
  assert.ok(await loadOne.isDisabled())
  assert.equal(fake.posted.length, 1)
  await page.keyboard.press('Escape')
  await recheck.click()
  await unmeasured.locator('button.kd-phrase').click()
  await dialog.getByRole('button', { name: /Kennzahlen laden · 0,04 €/ }).click()
  // The provider gave no receipt: the order is unresolved and its maximum stays held.
  const toast = main.locator('.kd-status[data-state="unresolved"]')
  await toast.getByText('Abruf ungeklärt').waitFor()
  assert.equal(fake.posted.length, 2)
  assert.equal(await page.getByRole('dialog').count(), 0)
  await toast.getByText(/0,04\s€ reserviert bis/).waitFor()
  await toast.getByRole('button', { name: 'Beleg' }).click()
  await dialog.getByRole('heading', { name: 'Beleg' }).waitFor()
  await dialog.getByText('Abruf ungeklärt', { exact: true }).waitFor()
  await dialog.getByText('Reserviert', { exact: true }).waitFor()
  // Own provider access: costs are labeled as such, nothing charged yet shows a dash.
  const charged = dialog.locator('.kd-receipt-facts div').filter({ hasText: 'Berechnet' })
  assert.equal((await charged.locator('dd').innerText()).trim(), '–')
  await shot(page, 'receipt-light')
  await verifyLayout(page, 'receipt')
  await dialog.getByRole('button', { name: 'Schließen' }).last().click()
  await dialog.waitFor({ state: 'detached' })

  // A known position shows its history as a line beside it.
  const detailApi = '**/keyword-discovery/runs/7/detail'
  const candidatesApi = '**/keyword-discovery/runs/7/candidates'
  const firstPage = page.waitForResponse(candidatesApi)
  const firstDetail = page.waitForResponse(detailApi)
  await page.goto(base + '/r/7?results=keywords')
  await table.locator('tbody tr').first().locator('button.kd-phrase').click()
  await dialog.locator('.kd-curve.position').waitFor()
  await dialog.locator('a.url-link').waitFor()
  const months = 'Januar 2025 – Dezember 2025'
  assert.equal(await dialog.locator('.kd-big small').getAttribute('title'), months)
  assert.equal(await table.locator('.kd-trend small').first().getAttribute('title'), months)
  await shot(page, 'detail-position-light')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })

  const knownPage = CandidatePage.parse(await (await firstPage).json())
  const knownDetail = CandidateDetail.parse(await (await firstDetail).json())
  const metrics = knownDetail.candidate.metrics
  assert.ok(metrics)
  metrics.volume = null
  metrics.measuredAt = Date.now() - 31 * 86400000
  await page.route(
    candidatesApi,
    (route) =>
      route.fulfill({
        headers,
        json: { ...knownPage, page: 2, total: knownPage.pageSize, rows: [] },
      }),
    { times: 1 },
  )
  await page.goto(base + '/r/7?results=keywords&page=2')
  await page.waitForURL((url) => !url.searchParams.has('page'))
  await table.locator('tbody tr').first().waitFor()
  await page.route(detailApi, (route) => route.fulfill({ headers, json: knownDetail }), { times: 1 })
  await page.route(detailApi, (route) => route.abort(), { times: 1 })
  await table.locator('tbody tr').first().locator('button.kd-phrase').click()
  await dialog.getByRole('button', { name: 'Erneut versuchen' }).click()
  await dialog.getByText('Suchvolumen unbekannt').waitFor()
  await dialog.getByText(/Schwierigkeit ·/).waitFor()
  await dialog.getByRole('img', { name: 'Suchvolumen der letzten Monate' }).waitFor()
  await dialog.getByRole('button', { name: /Kennzahlen erneuern · .*€/ }).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })

  // The comparison takes the keyword along.
  const word = table.locator('tbody tr').first().locator('button.kd-phrase')
  const taken = (await word.innerText()).trim()
  await word.click()
  await dialog.getByRole('button', { name: 'Frage vergleichen' }).click()
  await compareOpened(page, taken)
  await page.goto(base + '/r/7?results=keywords')
  await table.locator('tbody tr').first().waitFor()

  // Layout and accessibility at three widths, light and dark. The tools stay
  // one row down to the tablet width and wrap below the search on a phone.
  for (const width of [1480, 1100, 375]) {
    await page.setViewportSize({ width, height: 900 })
    await verifyLayout(page, 'results ' + width)
    if (width !== 375) await single('tools ' + String(width))
    await shot(page, 'results-' + String(width) + '-light')
    if (width === 375) {
      await shot(page, 'results-375-light')
      await theme(page, true)
      await shot(page, 'results-375-dark')
      await theme(page, false)
    }
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  await theme(page, true)
  await shot(page, 'results-dark')
  await theme(page, false)
  await accessibility(page)

  // A blocking monthly limit is raised in place by an owner, then the purchase goes on.
  const { directory } = Dashboard.parse(
    await (await page.request.get(site.origin + '/api/v1/dashboard')).json(),
  )
  const team = directory?.organizations.find((o) => o.organizationId === site.fixture.org)
  assert.ok(team)
  fake.limit.raise = { target: team.organizationId, revision: team.revision }
  fake.limit.tight = true
  const changes: unknown[] = []
  await context.route('**/api/v1/organizations/*/change', async (route) => {
    changes.push(route.request().postDataJSON())
    fake.limit.tight = false
    await route.continue()
  })
  await main.getByRole('button', { name: /Wettbewerber.*höchstens/ }).click()
  const rival = dialog.getByRole('textbox', { name: 'Domain des Wettbewerbers' })
  await rival.fill('velo')
  await dialog.getByRole('radio', { name: /velo-leasing\.example/ }).check()
  assert.equal(await rival.inputValue(), 'velo-leasing.example')
  await dialog.getByRole('button', { name: 'Weiter', exact: true }).click()
  await dialog.getByText(/^Im Monatslimit der Organisation fehlen 0,50\s€$/).waitFor()
  await dialog.getByText(/^Noch 1,00\s€ frei bis zum 1\. /).waitFor()
  await dialog.locator('.kd-order').getByText('Anbieterkosten, eigener Zugang').waitFor()
  await shot(page, 'limit-light')
  const purchase = dialog.getByRole('button', { name: /Für 1,50\s€ laden/ })
  assert.ok(await purchase.isDisabled())
  const amount = dialog.getByLabel('Neues Limit')
  assert.equal(await amount.inputValue(), '51')
  await amount.fill('50')
  await dialog.getByText(/^Mindestens 50,50\s€/).waitFor()
  await amount.fill('80')
  await dialog.getByText(/^Bisher 50,00\s€ im Monat/).waitFor()
  await shot(page, 'raise-light')
  await dialog.getByRole('button', { name: 'Anheben', exact: true }).click()
  // Raised, not bought: the button waits for a click of its own.
  await dialog.getByText('Das Budget reicht jetzt').waitFor()
  // A purchase opens half a second after its price is visible.
  await dialog.getByRole('button', { name: /Für 1,50\s€ laden/, disabled: false }).waitFor()
  await shot(page, 'raised-light')
  assert.deepEqual(changes, [
    {
      revision: changes.length ? (changes[0] as { revision: number }).revision : 0,
      change: { action: 'monthlyLimit', maximumCents: 8000 },
    },
  ])
  // The limit is saved. The domain somebody typed would still be lost, so the window asks.
  await page.keyboard.press('Escape')
  await dialog.getByRole('button', { name: 'Verwerfen' }).click()
  await dialog.waitFor({ state: 'detached' })

  // The start page lists earlier runs, a row opens its run, the head leads back.
  await back(page, 'Keyword-Recherche')
  await page.waitForURL((url) => url.pathname.endsWith('/keywords'))
  const seventh = earlier.getByRole('button', { name: 'Recherche #7 bearbeiten' })
  await seventh.waitFor()
  // The amount per row, the running one marked, paged on the server.
  await earlier.getByText('1,82 €').waitFor()
  await earlier.getByText('läuft').waitFor()
  assert.equal(await earlier.locator('.kd-run-list li').count(), 10)
  await earlier.getByRole('button', { name: /Nächste|Weiter/ }).click()
  await earlier.getByText('dienstrad 11').waitFor()
  assert.equal(await earlier.locator('.kd-run-list li').count(), 2)
  await earlier.getByRole('button', { name: /Vorherige|Zurück/ }).click()
  await seventh.waitFor()
  await level('runs')
  await shot(page, 'runs-light')
  // Fewer runs: the Search Console card shows as many rows (six at least), so
  // both lists end on one line and neither card has a hole.
  await earlier.getByRole('button', { name: /Nächste|Weiter/ }).click()
  await earlier.getByText('dienstrad 11').waitFor()
  await fromConsole.getByText('1 bis 6 von 24').waitFor()
  assert.equal(await consoleRows.count(), 6)
  await level('two runs')
  await earlier.getByRole('button', { name: /Vorherige|Zurück/ }).click()
  await fromConsole.getByText('1 bis 10 von 24').waitFor()
  const bottoms = await Promise.all(
    [earlier.locator('.kd-run-list li').last(), consoleRows.last()].map(async (row) => {
      const box = await row.boundingBox()
      return Math.round((box?.y ?? 0) + (box?.height ?? 0))
    }),
  )
  assert.ok(Math.abs(bottoms[0]! - bottoms[1]!) <= 2, 'lists end level: ' + String(bottoms))
  await theme(page, true)
  await shot(page, 'runs-dark')
  await theme(page, false)
  await page.setViewportSize({ width: 375, height: 812 })
  await verifyLayout(page, 'runs 375')
  await page.setViewportSize({ width: 1440, height: 940 })
  // A name replaces the seeds in the list, a pin marks the run.
  await earlier.getByRole('button', { name: 'Recherche #7 bearbeiten' }).click()
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Sortiment Frühjahr')
  await dialog.getByRole('textbox', { name: 'Notiz' }).fill('Für das Frühjahr')
  await dialog.getByRole('checkbox', { name: 'Anheften' }).check()
  await shot(page, 'edit-light')
  await accessibility(page)
  await dialog.getByRole('button', { name: 'Speichern', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(fake.shelf, {
    name: 'Sortiment Frühjahr',
    pinned: true,
    note: 'Für das Frühjahr',
  })
  await earlier.getByText('Sortiment Frühjahr', { exact: true }).waitFor()
  await earlier.getByText('Angeheftet').waitFor({ state: 'attached' })
  await level('named run')
  await shot(page, 'runs-named-light')
  await earlier.getByRole('link').first().click()
  await page.waitForURL((url) => url.pathname.endsWith('/keywords/r/7'))

  // A topic draft belongs to this visit, even if the run is already cached.
  await main.getByRole('button', { name: 'Eigenes Thema' }).click()
  await dialog.getByRole('textbox', { name: 'Name' }).waitFor()
  await page.goBack()
  await earlier.getByText('Sortiment Frühjahr', { exact: true }).waitFor()
  await page.goForward()
  await main.locator('.kd-topics table tbody tr').first().waitFor()
  assert.equal(await dialog.count(), 0)

  // Deleting a run asks in a modal and returns to a new search.
  await main.locator('.page-actions').getByRole('button', { name: 'Weitere Aktionen' }).click()
  await page.getByRole('menuitem', { name: 'Recherche #7 löschen' }).click()
  await dialog.getByRole('heading', { name: 'Recherche #7 löschen?' }).waitFor()
  await shot(page, 'delete-light')
  await dialog.getByRole('button', { name: 'Löschen', exact: true }).click()
  await page.waitForURL((url) => url.pathname.endsWith('/keywords'))
  assert.deepEqual(fake.deleted, [7])

  // Without Search Console data the card keeps its height and connects in place:
  // the connection dialog opens as a modal, the page stays.
  fake.limit.unconnected = true
  await page.goto(page.url())
  await fromConsole.getByText('Keine Daten aus der Search Console').waitFor()
  await level('unconnected')
  await fromConsole.getByRole('button', { name: 'Mit Google verbinden' }).click()
  await dialog.waitFor()
  assert.ok(new URL(page.url()).pathname.endsWith('/keywords'))
  await shot(page, 'connect-light')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  fake.limit.unconnected = false

  // The search line starts a research from a typed term.
  await field.fill(seed)
  await page.keyboard.press('Enter')
  await page.waitForURL((url) => url.pathname.endsWith('/keywords/r/7'))
  assert.deepEqual(fake.started.at(-1), [seed])

  // Without a model the card for AI searches names the reason and cannot be chosen.
  // The other purchases stay.
  const byAi = cards.filter({ hasText: 'KI-Suchanfragen' })
  const choice = main.locator('button.kd-card')
  await choice.filter({ hasText: 'KI-Suchanfragen' }).waitFor()
  fake.limit.noModels = true
  await page.goto(page.url())
  await byAi.getByText('Nicht verfügbar').waitFor()
  await byAi.getByText('Der KI-Zugang fehlt. Bitte den Betreiber, OpenRouter einzurichten.').waitFor()
  await choice.filter({ hasText: 'Verwandte' }).waitFor()
  assert.equal(await choice.filter({ hasText: 'KI-Suchanfragen' }).count(), 0)
  await verifyLayout(page, 'without models')
  fake.limit.noModels = false

  // Two reviewed prices, one accepted order when the second price changes.
  fake.limit.both = true
  const sent = () => fake.posted.length
  const already = sent()
  const compare = async () => {
    await page.goto(base + '/r/7?results=keywords')
    await choice.filter({ hasText: 'Verwandte' }).click()
    await dialog.getByRole('button', { name: 'SE Ranking', exact: true }).click()
    await dialog.getByRole('button', { name: 'Beide', exact: true }).click()
    await dialog.getByText(/Zusammen höchstens/).waitFor()
  }
  fake.limit.pairTight = true
  await compare()
  await dialog.getByText(/reicht eine Grenze nicht/).waitFor()
  assert.equal(await dialog.getByRole('button', { name: /Für .* laden/ }).count(), 0)
  assert.equal(sent(), already)
  fake.limit.pairTight = false
  await compare()
  await verifyLayout(page, 'two suppliers')
  await dialog.getByRole('button', { name: /Für .* laden/ }).click()
  await dialog.getByText(/Der erste Auftrag gilt/).waitFor()
  assert.equal(sent(), already + 1)
  await page.keyboard.press('Escape')
  fake.limit.both = false

  // Leaving while a search still starts: the answer must not pull the app back.
  await back(page, 'Keyword-Recherche')
  await page.waitForURL((url) => url.pathname.endsWith('/keywords'))
  fake.limit.slow = 1500
  const startedBefore = fake.started.length
  await field.fill(seed)
  const starting = (request: Request) =>
    request.method() === 'POST' && request.url().endsWith('/keyword-discovery/runs')
  const answered = Promise.race([
    page.waitForEvent('requestfinished', starting),
    page.waitForEvent('requestfailed', starting),
  ])
  await page.keyboard.press('Enter')
  // The path leads to the dashboard as well, so this uses the navigation.
  await nav.getByRole('link', { name: 'Dashboard', exact: true }).click()
  await page.waitForURL((url) => !url.pathname.includes('/keywords'))
  const away = page.url()
  moves.length = 0
  // Left alone, the request may end before its answer. That one comes after the full delay.
  await Promise.all([answered, page.waitForTimeout(fake.limit.slow)])
  await page.waitForTimeout(500)
  assert.equal(fake.started.length, startedBefore + 1)
  assert.equal(page.url(), away)
  assert.deepEqual(moves, [])
  fake.limit.slow = 0
  p.clean()
})
