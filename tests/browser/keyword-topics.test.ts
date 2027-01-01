// The topics of a keyword research: the switch to its keywords, order and filters in the
// browser, an open topic beside the list, own topics, and nothing that moves on the way.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { product } from './product.ts'
import { verifyLayout, accessibility } from './checks.ts'
import { discovery, topicIds, topicNames } from './keyword-discovery-fixture.ts'

const shots = '.agent-work/staging/topics/shots/'
const sizes = [
  [1440, 900],
  [1280, 720],
  [390, 844],
] as const
// Every state at three sizes, dark and light. Pictures are for people and taken only on request.
async function look(page: Page, name: string) {
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height })
    await verifyLayout(page, name + ' ' + String(width))
    if (!process.env.CF_SHOTS) continue
    for (const dark of [true, false]) {
      await page.evaluate((on) => {
        document.documentElement.dataset.theme = on ? 'dark' : 'light'
      }, dark)
      await page.screenshot({
        path: shots + [name, width, dark ? 'dunkel' : 'hell'].join('-') + '.png',
        fullPage: true,
      })
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 })
}

await test('topics of a research: switch, order, one open topic, own topics and states', async (suite) => {
  await using p = await product()
  const { page, context, site, dialog } = p
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  assert.ok(release)
  const fake = discovery(site.fixture.a, release)
  await context.route('**/api/v1/workspaces/*/keyword-discovery/**', fake.handle)
  await page.goto(site.origin + '/')
  const nav = page.getByRole('navigation', { name: 'Navigation' }).first()
  const overview = await nav.getByRole('link', { name: 'Übersicht', exact: true }).getAttribute('href')
  assert.ok(overview)
  const run = site.origin + overview + '/keywords/r/7'
  const main = page.getByRole('main')
  const frame = main.locator('.kd-results')
  const rows = main.locator('.kd-topic-list tbody tr')
  const pane = main.locator('.kv-detail')
  const looks = main.getByRole('group', { name: 'Ansicht' })
  const names = () => rows.locator('.kd-topic-name bdi').allInnerTexts()
  const address = (name: string) => new URL(page.url()).searchParams.get(name)
  // Where everything stands that must not move: head, tools and the first columns.
  const places = () =>
    page.evaluate(() =>
      Object.fromEntries(
        [
          ...['.page-head', '.kd-search', '.table-filter-row', '.kd-results .segment'],
          ...['.kd-results .segment .btn:first-child', '.kd-results .segment .btn:last-child'],
          ...['.table-filter-row > .field', '.table-filter-end > .btn:last-child'],
          ...['.kd-topic-list th.col-name', '.kd-topic-list th.col-volume'],
          ...['.kd-topic-list th.col-opportunity', '.kd-topic-list tbody tr:nth-child(2) td.col-name'],
        ].map((part) => {
          const box = document.querySelector(part)?.getBoundingClientRect()
          const { x = 0, y = 0, width = 0, height = 0 } = box ?? {}
          // Rows only keep their place, the frame below them may grow.
          return [part, [x, y + scrollY, width, height].map(Math.round).join(' ')]
        }),
      ),
    )
  const start = async (query = '') => {
    await page.goto(run + query)
    await frame.locator('.table-filter-row').waitFor()
  }
  await start()
  await rows.nth(7).waitFor()

  await suite.test('the best topics first, every head sorts and nothing moves', async () => {
    assert.deepEqual(await names(), topicNames)
    assert.deepEqual(await looks.locator('.btn').allInnerTexts(), ['Themen\n8', 'Keywords\n1.000'])
    assert.equal(
      await main.getByRole('columnheader', { name: /Chance/ }).getAttribute('aria-sort'),
      'descending',
    )
    const before = await places()
    for (const [column, sort, first] of [
      ['Volumen', '-volume', topicNames[0]],
      ['Volumen', 'volume', topicNames[7]],
      ['Schwierigkeit', 'difficulty', topicNames[0]],
      ['Thema', 'name', 'Leasing Anbieter'],
    ] as const) {
      await main.locator('.kd-topic-list thead').getByRole('button', { name: column }).click()
      await page.waitForURL((url) => url.searchParams.get('topicsort') === sort)
      assert.equal((await names())[0], first, sort)
      assert.deepEqual(await places(), before, sort)
    }
    await look(page, 'themen')
    await accessibility(page)
  })

  await suite.test('search and filters narrow the topics in place', async () => {
    await start()
    await rows.nth(7).waitFor()
    await frame.getByRole('searchbox', { name: 'Thema suchen' }).fill('steuer')
    await page.waitForURL((url) => url.searchParams.get('topicname') === 'steuer')
    assert.deepEqual(await names(), ['Leasing Selbstständige', 'Leasing Steuer'])
    await frame.getByRole('searchbox', { name: 'Thema suchen' }).fill('')
    await page.waitForURL((url) => !url.searchParams.has('topicname'))
    await frame.getByRole('button', { name: 'Filter' }).click()
    await dialog.getByRole('group', { name: 'Nächster Schritt' }).getByText('Seite schreiben').click()
    await dialog.getByRole('group', { name: 'Schwierigkeit' }).getByRole('spinbutton').last().fill('25')
    await dialog.getByRole('button', { name: 'Anwenden' }).click()
    await page.waitForURL((url) => url.searchParams.get('step') === 'create_content')
    assert.equal(address('effort'), '-25')
    assert.deepEqual(await names(), topicNames.slice(0, 2))
    await frame.getByRole('searchbox', { name: 'Thema suchen' }).fill('gibt es nicht')
    await frame.getByText('Kein Thema passt zu deinen Filtern').waitFor()
    await frame.getByRole('button', { name: 'Filter zurücksetzen' }).click()
    await rows.nth(7).waitFor()
  })

  await suite.test('a topic opens at the right, the first columns keep their place', async () => {
    await start()
    await rows.nth(7).waitFor()
    const before = await places()
    await rows.nth(1).getByRole('button').first().click()
    await page.waitForURL((url) => url.searchParams.get('cluster') === topicIds[1])
    await pane.getByRole('heading', { name: topicNames[1]! }).waitFor()
    assert.deepEqual(await places(), before)
    await pane.getByText('125 Keywords').first().waitFor()
    await pane.getByText('Seite schreiben').waitFor()
    // The page of the best keyword, with the way it was found.
    await pane.getByText(/Am besten steht/).waitFor()
    assert.equal(await pane.locator('a.url-link').innerText(), '/leasing/')
    await pane.getByText(/^Platz \d+$/).hover()
    await page
      .getByText('Abgeleitet aus dem Keyword des Themas, mit dem du am besten stehst.', { exact: false })
      .first()
      .waitFor()
    await page.mouse.move(0, 0)
    const words = pane.locator('tbody tr')
    assert.equal(await words.count(), 10)
    // Its keywords have an order of their own.
    const top = await words.first().innerText()
    const inside = await pane.boundingBox()
    await pane.getByRole('button', { name: 'Nach Position sortieren' }).click()
    await page.waitForFunction(
      (text) => document.querySelector<HTMLElement>('.kd-topic-words tbody tr')?.innerText !== text,
      top,
    )
    assert.deepEqual(await pane.boundingBox(), inside)
    assert.deepEqual(await places(), before)
    await look(page, 'thema')
    await accessibility(page)
    // Another one takes its place, Escape closes it and leads back to its row.
    await rows.nth(3).locator('.col-volume').click()
    await pane.getByRole('heading', { name: topicNames[3]! }).waitFor()
    assert.deepEqual(await places(), before)
    await pane.press('Escape')
    await pane.waitFor({ state: 'detached' })
    assert.deepEqual(await places(), before)
    // A keyword shows its details, the content plan starts with the strongest one.
    await rows.nth(1).getByRole('button').first().click()
    await words.first().getByRole('button').first().click()
    await dialog.getByText('Nachfrage').waitFor()
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    await pane.getByRole('button', { name: 'Inhalt planen' }).click()
    await page.waitForURL((url) => url.pathname.includes('/content/planning/'))
    await page.goBack()
    await pane.waitFor()
  })

  await suite.test('all keywords of a topic, back to the topics, those without a topic', async () => {
    for (const row of fake.rows.slice(0, 38)) row.topic = null
    await start('?cluster=' + topicIds[1])
    await pane.locator('tbody tr').first().waitFor()
    const pending = Promise.withResolvers<void>()
    await page.route('**/keyword-discovery/runs/7/candidates', async (route) => {
      await pending.promise
      await route.fallback()
    })
    try {
      await pane.getByRole('button', { name: /^Alle 12\d Keywords$/ }).click()
      await page.waitForURL((url) => url.searchParams.get('topic') === topicIds[1])
      await pane.waitFor({ state: 'detached' })
      assert.equal(await main.locator('.kd-table tbody tr').count(), 0)
    } finally {
      pending.resolve()
    }
    await main.locator('.kd-table tbody tr').first().waitFor()
    await frame
      .locator('.table-tag')
      .getByText('Thema: ' + topicNames[1]!)
      .waitFor()
    const before = await places()
    await looks.getByRole('button', { name: /^Themen/ }).click()
    await pane.waitFor()
    const tools = await places()
    for (const part of ['.page-head', '.kd-search', '.table-filter-row', '.kd-results .segment'])
      assert.equal(tools[part], before[part], part)
    for (const part of ['first', 'last'])
      assert.equal(
        tools['.kd-results .segment .btn:' + part + '-child'],
        before['.kd-results .segment .btn:' + part + '-child'],
      )
    assert.equal(
      tools['.table-filter-end > .btn:last-child'],
      before['.table-filter-end > .btn:last-child'],
    )
    await main.getByText('38 Keywords gehören zu keinem Thema.').waitFor()
    await main.getByRole('button', { name: 'Ansehen' }).click()
    await page.waitForURL((url) => url.searchParams.get('topic') === 'none')
    await main.getByText('1 bis 38 von 38').waitFor()
    await frame.locator('.table-tag').getByText('Thema: Ohne Thema').waitFor()
    // Without its last filter the table of the keywords stays.
    await frame.locator('.table-tag').getByRole('button').click()
    await main.getByText('1 bis 50 von 1.000').waitFor()
    assert.equal(
      await looks.getByRole('button', { name: /^Keywords/ }).getAttribute('aria-pressed'),
      'true',
    )
  })

  await suite.test('chosen topics stand for all their keywords', async () => {
    await start()
    await rows.nth(7).waitFor()
    const before = await places()
    const bar = page.locator('.floating-selection')
    for (const name of topicNames.slice(0, 2))
      await main.getByRole('checkbox', { name: 'Thema „' + name + '“ auswählen' }).check()
    await bar
      .getByText(/^2 Themen, 24\d Keywords$/)
      .first()
      .waitFor()
    assert.equal(await pane.count(), 0, 'choosing a topic opens none')
    assert.deepEqual(await places(), before)
    await look(page, 'auswahl')
    await bar.getByRole('button', { name: 'Liste', exact: true }).click()
    await dialog
      .getByRole('button', { name: /speichern/ })
      .last()
      .click()
    await dialog.waitFor({ state: 'detached' })
    const { filter } = fake.saved.at(-1) as { filter?: { tab: string; topics: string[] } }
    assert.deepEqual([filter?.tab, filter?.topics], ['all', topicIds.slice(0, 2)])
    await bar.waitFor({ state: 'detached' })
  })

  await suite.test('a late save refreshes the research without closing the next list', async () => {
    await start()
    const bar = page.locator('.floating-selection')
    await main.getByRole('checkbox', { name: 'Thema „' + topicNames[0] + '“ auswählen' }).check()
    const list = bar.getByRole('button', { name: 'Liste', exact: true })
    await list.click()
    const pending = Promise.withResolvers<void>()
    const saving = page.waitForRequest('**/keyword-discovery/runs/7/save')
    await page.route(
      '**/keyword-discovery/runs/7/save',
      async (route) => {
        await pending.promise
        await route.fallback()
      },
      { times: 1 },
    )
    try {
      await dialog
        .getByRole('button', { name: /speichern/ })
        .last()
        .click()
      await saving
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached' })
      await list.click()
      await dialog.getByRole('heading', { name: 'In Liste speichern' }).waitFor()
      const refreshed = page.waitForResponse('**/keyword-discovery/runs/7/topics')
      pending.resolve()
      await refreshed
      assert.ok(await dialog.isVisible())
      await page.keyboard.press('Escape')
    } finally {
      pending.resolve()
    }
  })

  await suite.test('own topics: from a word, renamed, dissolved', async () => {
    await start()
    await rows.nth(7).waitFor()
    await main.getByRole('button', { name: 'Eigenes Thema' }).click()
    await dialog.getByRole('textbox', { name: 'Name' }).fill('Privat')
    await dialog.getByText(/^\d+ Keywords kommen in das Thema\.$/).waitFor()
    if (process.env.CF_SHOTS) await page.screenshot({ path: shots + 'eigenes-1440-hell.png' })
    await accessibility(page)
    await dialog.getByRole('button', { name: 'Thema anlegen' }).click()
    await main.getByText('Thema „Privat“ angelegt').waitFor()
    const own = rows.filter({ hasText: 'Privat' })
    await own.getByText('Eigenes Thema').waitFor()
    await own.getByRole('button').first().click()
    await pane.getByRole('button', { name: 'Thema bearbeiten' }).click()
    await page.getByRole('menuitem', { name: 'Umbenennen' }).click()
    await dialog.getByRole('textbox', { name: 'Name' }).fill('Privatkauf')
    await dialog.getByRole('button', { name: 'Umbenennen' }).click()
    await rows.filter({ hasText: 'Privatkauf' }).waitFor()
    // Without its keywords the old name is gone from the list.
    assert.equal(await rows.locator('bdi').getByText('Privat', { exact: true }).count(), 0)
    await rows.filter({ hasText: 'Privatkauf' }).getByRole('button').first().click()
    await pane.getByRole('button', { name: 'Thema bearbeiten' }).click()
    await page.getByRole('menuitem', { name: 'Thema auflösen' }).click()
    await main.getByText('Thema aufgelöst, die Keywords bleiben').waitFor()
    await rows.filter({ hasText: 'Privatkauf' }).waitFor({ state: 'detached' })
    assert.equal(await pane.count(), 0)
  })

  await suite.test('without metrics a topic says so and names the highest price', async () => {
    const measured = structuredClone(fake.topics.list)
    for (const topic of fake.topics.list)
      Object.assign(topic, {
        ...{ volume: null, difficulty: null, measured: 0 },
        opportunity: {
          ...{ score: null, status: 'unmeasured', next: 'load_metrics' },
          parts: { volume: null, ease: null, position: 100 },
        },
      })
    await start('?cluster=' + topicIds[1])
    const buy = frame.locator('.table-filter-row').getByRole('button', { name: /^Zahlen holen/ })
    await buy.getByText('höchstens 1,80 €').waitFor()
    assert.deepEqual(
      (await rows.first().locator('td.col-volume, td.col-opportunity').allInnerTexts()).map((s) =>
        s.trim(),
      ),
      ['–', '–'],
    )
    await pane.getByText('Ohne Suchvolumen gibt es keine Bewertung.').waitFor()
    assert.equal(await pane.locator('a.url-link').innerText(), '/leasing/')
    await look(page, 'ohne-zahlen')
    await accessibility(page)
    // The click shows the itemized price, nothing is bought before it is confirmed.
    const bought = fake.posted.length
    await buy.click()
    await dialog.getByRole('button', { name: 'Für 1,80 € laden' }).waitFor()
    assert.equal(fake.posted.length, bought)
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    fake.topics.list = measured
  })

  await suite.test('no topics, still collecting and a failure stay in the frame', async () => {
    const all = fake.topics.list
    for (const row of fake.rows) row.topic = null
    fake.topics.list = []
    await page.goto(run)
    await main.getByRole('heading', { name: 'Hier haben sich keine Themen gebildet' }).waitFor()
    await look(page, 'leer')
    await accessibility(page)
    await main.getByRole('button', { name: 'Keywords ansehen' }).click()
    await main.locator('.kd-table tbody tr').first().waitFor()
    assert.equal(address('results'), 'keywords')
    fake.topics.list = all
    fake.rows.forEach((row, i) => (row.topic = topicIds[i % 8]!))
    fake.topics.fail = true
    await start()
    await frame.getByRole('button', { name: 'Erneut versuchen' }).waitFor()
    await look(page, 'fehler')
    fake.topics.fail = false
    await frame.getByRole('button', { name: 'Erneut versuchen' }).click()
    await rows.nth(7).waitFor()
    // While free sources still answer, the first topics are on their way and nothing says empty.
    Object.assign(fake.topics, { list: [], collecting: true })
    await start()
    await frame.getByText('Kostenlose Quellen werden abgefragt').waitFor()
    assert.equal(await main.getByText('Hier haben sich keine Themen gebildet').count(), 0)
    const before = await places()
    await look(page, 'laeuft')
    Object.assign(fake.topics, { list: all, collecting: false })
    await rows.nth(7).waitFor()
    const after = await places()
    for (const part of ['.page-head', '.kd-search', '.table-filter-row', '.kd-results .segment'])
      assert.equal(after[part]?.split(' ')[0], before[part]?.split(' ')[0], part)
  })

  await suite.test('who may only read sees the topics without anything that changes them', async () => {
    await context.route('**/api/v1/dashboard', async (route) => {
      const response = await route.fetch()
      const data = (await response.json()) as { sites: { canStart: boolean }[] }
      for (const own of data.sites) own.canStart = false
      await route.fulfill({ response, json: data })
    })
    await start('?cluster=' + topicIds[1])
    await pane.getByRole('heading', { name: topicNames[1]! }).waitFor()
    await pane.locator('tbody tr').first().waitFor()
    for (const name of ['Eigenes Thema', 'Thema bearbeiten', 'Inhalt planen', /^Zahlen holen/])
      assert.equal(await main.getByRole('button', { name }).count(), 0, String(name))
    await pane.getByRole('button', { name: /^Alle 125 Keywords$/ }).waitFor()
    await look(page, 'leser')
  })
  p.clean()
})
