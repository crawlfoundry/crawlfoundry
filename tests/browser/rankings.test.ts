// Rankings in the browser against test doubles of the rankings read model and the
// keyword order routes: tiles and chart, one period for the whole page in the
// address, quick and column filters, saved views, sorting, real pages, selection,
// detail with page band and links, adding, measuring with a price, the states,
// keyboard and layout at three widths. 1,240 and 10,000 keywords keep one page in the DOM.
// CF_WEB_DIST serves a separately built web bundle (the shared dist stays untouched).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { accessibility, verifyLayout } from './checks.ts'
import { noOverflow, open, periodOf, sent, shot, theme } from './ranking-fixture.ts'
import { comparison } from './period.ts'
import { days } from './ranking-rows.ts'
import { checkRankingKeywords } from './ranking-keywords.ts'
import { steady } from './steady.ts'

await test('rankings: tiles, one period, filters, pages, selection, detail and adding', async () => {
  const session = await open()
  const { p: opened, ranks, terms, base, main, table, url } = session
  await using p = opened
  const { page, dialog } = p

  // Head: one row with areas, device, period, schedule, measuring and adding.
  await page.setViewportSize({ width: 1480, height: 960 })
  await page.goto(base)
  await page.getByRole('heading', { name: 'Rankings', exact: true }).waitFor()
  const areas = main.getByRole('navigation', { name: 'Bereiche der Rankings' })
  const oneRow = async (selector: string) =>
    page.evaluate((s) => {
      const row = document.querySelector(s)!
      const kids = [...row.querySelectorAll(':scope > *, :scope > * > *')].filter(
        (e) => e.getBoundingClientRect().height > 0,
      )
      const tops = kids.map((e) => {
        const box = e.getBoundingClientRect()
        return Math.round(box.top + box.height / 2)
      })
      return Math.max(...tops) - Math.min(...tops)
    }, selector)
  // The head looks for its shape again with every part that arrives, so all of them come first.
  await main.locator('.page-head .auto-ctl').waitFor()
  await main.getByRole('button', { name: /Messen\s*[\d.,]+\s*€/ }).waitFor()
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  )
  assert.equal(await page.locator('.page-bar').getAttribute('data-fit'), 'row')
  // With six areas the period folds into a compact choice when its buttons do not fit.
  const picker = main.getByRole('group', { name: 'Zeitraum' })
  const periodSelect = picker.getByRole('combobox')
  const choose = async (name: string) => {
    const values: Record<string, string> = {
      '7 Tage': '7d',
      '1 Monat': '1m',
      '3 Monate': '3m',
      '6 Monate': '6m',
      '24 Monate': '24m',
    }
    if (await periodSelect.count()) await periodSelect.selectOption(values[name]!)
    else await picker.getByRole('button', { name, exact: true }).click()
  }
  assert.equal(await periodSelect.inputValue(), '3m')
  const space = await page.evaluate(() => {
    const head = document.querySelector('.page-head')!.getBoundingClientRect()
    const next = document.querySelector('.page-head + *')!.getBoundingClientRect()
    return Math.round(next.top - head.bottom)
  })
  assert.equal(space, 12, 'head to content')
  assert.equal(await page.locator('.rk [class*=handeln]').count(), 0)

  // Overview (round 5): six histories with one hover, distribution over every
  // measurement, demand, scatter, competitors, movers, top keywords and pages.
  const histories = main.locator('.rk-history')
  await histories.nth(5).locator('svg').waitFor()
  assert.deepEqual(await histories.locator('.rk-history-name > span:first-child').allInnerTexts(), [
    'Klicks/Monat',
    'Ø Position',
    'Sichtbarkeit',
    'Top 10',
    'Kurz vor Top 10',
    'Nicht in der Messtiefe',
  ])
  // The name says what the figure counts: tracked keywords outside the measured depth.
  assert.match(
    (await histories.nth(5).locator('.rk-history-name').getAttribute('title')) ?? '',
    /\d+ nicht in den gemessenen Top 100 · 0 bei kürzerer Messung nicht gefunden/,
  )
  const firstPlot = histories.first().locator('input[type=range]')
  const plotBox = (await firstPlot.boundingBox())!
  await page.mouse.move(plotBox.x + plotBox.width * 0.3, plotBox.y + plotBox.height / 2)
  const hovered = await histories.locator('.rk-history-name .sub').allInnerTexts()
  assert.ok(
    hovered.every((text) => /^\d\d\.\d\d\.$/.test(text) && text === hovered[0]),
    'one hovered day in every history: ' + hovered.join(', '),
  )
  await page.mouse.move(0, 0)
  // Twelve weeks of daily sums condense to one column per week, joined by flows.
  const dist = main.locator('.rk-dist')
  await dist.locator('rect.rk-dist-bar').first().waitFor()
  assert.ok((await dist.locator('path.rk-flow').count()) > 20, 'flows between the columns')
  await dist.getByText(/· 1[234] Säulen verdichtet/).waitFor()
  const overviewUrl = page.url()
  await dist.locator('rect.rk-dist-bar.heat-top3').first().dispatchEvent('click')
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  )
  assert.equal(page.url(), overviewUrl)
  await dist.locator('rect.rk-dist-bar.heat-top3').last().hover()
  await dist
    .getByRole('tooltip')
    .getByText(/^Messung vom /)
    .waitFor()
  await main.locator('.rk-demand svg[aria-label^="Suchnachfrage gesamt"]').waitFor()
  await main.locator('.rk-ov-scatter svg circle').nth(5).waitFor()
  // Competitors as lines over the period, one per host.
  const rivalCard = main.locator('.rk-rivals')
  await rivalCard.locator('svg[aria-label="Sichtbarkeit im Vergleich mit Wettbewerbern"]').waitFor()
  assert.equal(await rivalCard.locator('path.other').count(), 4)
  assert.equal(await rivalCard.locator('.rk-rival-list li').count(), 5)
  const topKeywords = main.locator('.rk-top-keywords')
  await topKeywords.locator('tbody tr').nth(7).waitFor()
  assert.equal(await topKeywords.locator('tbody tr').count(), 8)
  await sent(ranks.fake.requests, 'keywords', (b) => b.sort === 'traffic' && b.pageSize === 8)
  await topKeywords.getByRole('button', { name: 'Kurz vor Top 10' }).click()
  await sent(ranks.fake.requests, 'keywords', (b) => b.position?.min === 11 && b.position.max === 20)
  await main.locator('.rk-top-pages tbody tr').nth(2).waitFor()
  assert.equal(await main.locator('.rk-overview-table, .rk-table-panel').count(), 0)
  await verifyLayout(page, 'overview')
  await shot(page, 'main-light')
  await theme(page, true)
  await shot(page, 'main-dark')
  await theme(page, false)
  // A class of the distribution opens the Keywords tab with that filter.
  await dist.getByRole('button', { name: /^4–10/ }).click()
  await page.waitForURL(
    () => url().searchParams.get('view') === 'keywords' && url().searchParams.get('pos') === '4-10',
  )
  await page.goto(base)
  await periodSelect.waitFor()

  // The period controls every card, the table and the detail, and lives in the address.
  await choose('24 Monate')
  await page.waitForURL(() => url().searchParams.get('range') === '24m')
  await sent(ranks.fake.requests, 'timeline', (b) => days(b.period!).length === 731)
  assert.match(
    await main.locator('.rk-movers header .rk-num').innerText(),
    /\d{2}\.\d{2}\.\d{2} → \d{2}\.\d{2}\.\d{2}/,
  )
  await choose('1 Monat')
  await page.waitForURL(() => url().searchParams.get('range') === '1m')
  const periodPaths = ['summary', 'timeline', 'movers', 'competitors/timeline', 'keywords']
  for (const path of periodPaths)
    // 30 complete days up to yesterday and the running day with its fresh measurements.
    await sent(ranks.fake.requests, path, (b) => days(b.period!).length === 31)
  for (const path of periodPaths) assert.equal(periodOf(ranks.fake.requests, path), 31, path)
  assert.equal(await main.getByRole('heading', { name: 'Gewinner und Verlierer' }).count(), 1)
  // Regression: measured new keywords in an open order show "neu", on one line.
  const movers = main.locator('.rk-movers')
  await movers.locator('.rk-list').getByText('neu', { exact: true }).first().waitFor()
  assert.equal(await movers.getByText('wird gemessen').count(), 0)
  for (const box of await movers
    .locator('.rk-list .btn')
    .evaluateAll((list) => list.map((e) => e.getBoundingClientRect().height)))
    assert.ok(box <= 40, 'mover row wraps: ' + box)
  await choose('7 Tage')
  await page.waitForURL(() => url().searchParams.get('range') === '7d')
  await main.getByRole('heading', { name: 'Seit der letzten Messung' }).waitFor()
  await sent(ranks.fake.requests, 'keywords', (b) => b.baseline === 'previous')
  // Choosing a comparison moves nothing beside the icon.
  const compare = comparison(page)
  const head = steady(page, '.page-bar, .page-actions > *, .period-picker > *')
  assert.equal(await compare.state(), 'Ohne Vergleich')
  await head('Zeitraum davor', async () => {
    await compare.choose('Zeitraum davor')
    await page.waitForURL(() => url().searchParams.get('compare') === 'previous')
  })
  assert.equal(await compare.state(), 'Vergleich: Zeitraum davor')
  await main.locator('.rk-history .compare path').first().waitFor()
  await choose('3 Monate')
  await page.waitForURL(() => url().searchParams.get('range') === null)
  assert.equal(url().searchParams.get('compare'), 'previous')
  await head('Ohne Vergleich', async () => {
    await compare.choose('Ohne Vergleich')
    await page.waitForURL(() => !url().searchParams.has('compare'))
  })

  // Device switch right of the period, also in the address.
  await main.getByRole('button', { name: 'Mobil', exact: true }).click()
  await page.waitForURL(() => url().searchParams.get('device') === 'mobile')
  await sent(ranks.fake.requests, 'keywords', (b) => b.filter?.device === 'mobile')
  await main.getByRole('button', { name: 'Desktop', exact: true }).click()
  await page.waitForURL(() => !url().searchParams.has('device'))

  // A table card that fills the window: no scrollbar inside, no fat band
  // below. Alone on the page it ends at the window edge, so the page does
  // not scroll, below other cards it fills one screen under the top bar.
  const fitted = async (selector: string, label: string, alone: boolean) => {
    await page.waitForTimeout(400)
    const m = await main
      .locator(selector)
      .first()
      .evaluate((node) => {
        const card = node.closest('.panel') ?? node
        const box = card.getBoundingClientRect()
        const body = card.querySelector('tbody')
        const rows = body ? body.rows.length : 0
        return {
          top: box.top + scrollY,
          bottom: box.bottom + scrollY,
          height: box.height,
          inner: card.scrollHeight - card.clientHeight,
          row: body && rows ? body.getBoundingClientRect().height / rows : 0,
          view: innerHeight,
          page: document.documentElement.scrollHeight,
          bar: document.querySelector<HTMLElement>('.top')?.offsetHeight ?? 0,
        }
      })
    assert.ok(m.inner <= 1, label + ': no scrollbar inside the card')
    assert.ok(m.row > 0, label + ': rows')
    if (alone) {
      assert.ok(m.page <= m.view + 1, label + ': the page does not scroll ' + JSON.stringify(m))
      assert.ok(m.view - m.bottom < 49, label + ': no empty band below ' + JSON.stringify(m))
    } else {
      const room = m.view - m.bar
      assert.ok(m.height <= room + 1, label + ': the card fits one screen ' + JSON.stringify(m))
      assert.ok(room - m.height < m.row + 64, label + ': and fills it ' + JSON.stringify(m))
    }
  }

  // Keywords tab: without a chosen size the rows fill the window at any
  // height. One tool row with search, four quick filters, filter, views,
  // layout and export.
  await areas.getByRole('button', { name: 'Keywords' }).click()
  await page.waitForURL(() => url().searchParams.get('view') === 'keywords')
  await table.locator('tbody tr').nth(4).waitFor()
  for (const height of [900, 1300]) {
    await page.setViewportSize({ width: 1480, height })
    await fitted('.rk-table-panel', 'keywords ' + height, true)
  }
  const sizes = main.getByRole('navigation', { name: 'Seiten der Tabelle' }).getByRole('combobox')
  assert.equal(await sizes.inputValue(), 'auto')
  await sizes.selectOption('25')
  await page.waitForURL(() => url().searchParams.get('size') === '25')
  await table.locator('tbody tr').nth(24).waitFor()
  assert.equal(await table.locator('tbody tr').count(), 25)
  await main.getByText('1 bis 25 von 1.240').waitFor()
  // Areas and actions share one row. Areas without room wait behind "Mehr",
  // nothing is cut.
  await page.setViewportSize({ width: 1200, height: 960 })
  await page.waitForTimeout(150)
  assert.ok((await oneRow('.page-bar')) <= 4, 'head in one row at 1200')
  const clippedTools = () =>
    page.evaluate(() => {
      const row = document.querySelector('.rk .table-filter-row')!
      const end = row.getBoundingClientRect().right
      return (
        Math.max(...[...row.querySelectorAll('.btn')].map((e) => e.getBoundingClientRect().right)) - end
      )
    })
  for (const width of [1480, 1100]) {
    await page.setViewportSize({ width, height: 960 })
    await page.waitForTimeout(150)
    assert.ok((await oneRow('.page-bar')) <= 4, 'head in one row at ' + width)
    await page.getByRole('heading', { name: 'Rankings', level: 1 }).waitFor()
    await noOverflow(page, 'head at ' + width)
    assert.ok((await oneRow('.rk .table-filter-row')) <= 4, 'tools in one row at ' + width)
    const clipped = await clippedTools()
    assert.ok(clipped <= 0, 'tools inside the row at ' + width + ': ' + clipped)
  }
  // Between these widths the labels fold away before the tools leave their row.
  for (const width of [1160, 1200, 1240, 1280, 1340]) {
    await page.setViewportSize({ width, height: 960 })
    await page.waitForTimeout(100)
    const clipped = await clippedTools()
    assert.ok(clipped <= 0, 'tools inside the row at ' + width + ': ' + clipped)
  }
  await page.setViewportSize({ width: 1480, height: 960 })
  const pages = await checkRankingKeywords(session)

  // No child reaches past the edge of its card, and no card table scrolls sideways.
  const contained = async (label: string) => {
    const out = await main.locator('.panel').evaluateAll((cards) =>
      cards.flatMap((card) => {
        const box = card.getBoundingClientRect()
        const name: string = card.querySelector('h2')?.textContent ?? String(card.className)
        const wide = [...card.querySelectorAll<HTMLElement>('.rk-ov-table')]
          .filter((e) => e.scrollWidth > e.clientWidth + 1)
          .map(() => name + ': table scrolls')
        const past = [...card.querySelectorAll<HTMLElement>('*')]
          .filter((e) => {
            const r = e.getBoundingClientRect()
            return r.width > 1 && r.height > 1 && (r.right > box.right + 1 || r.left < box.left - 1)
          })
          .slice(0, 2)
          .map((e) => name + ': ' + e.tagName + '.' + String(e.className))
        return [...wide, ...past]
      }),
    )
    assert.deepEqual(out, [], label)
  }

  const views = async (name: string, widths = [1480, 1100, 375]) => {
    for (const width of widths) {
      await page.setViewportSize({ width, height: 1000 })
      await verifyLayout(page, name + ' ' + width)
      await shot(page, name + '-' + width + '-light')
      if (width !== 1100) {
        await theme(page, true)
        await shot(page, name + '-' + width + '-dark')
        await theme(page, false)
      }
    }
    await page.setViewportSize({ width: 1480, height: 1000 })
    await accessibility(page)
  }

  // Keywords tab: the one list with full data depth, as table, heatmap or scatter.
  await areas.getByRole('button', { name: 'Keywords' }).click()
  await page.waitForURL(() => url().searchParams.get('view') === 'keywords')
  await table.locator('tbody tr').nth(4).waitFor()
  for (const column of ['CPC', 'Klicks/Monat', 'Merkmale'])
    await table
      .getByRole('columnheader', { name: new RegExp(column) })
      .first()
      .waitFor()
  assert.ok((await table.locator('.rk-features').count()) > 0, 'SERP features per row')
  await views('keywords-table')
  const layout = main.getByRole('group', { name: 'Ansicht' })
  await layout.getByRole('button', { name: 'Heatmap' }).click()
  await page.waitForURL(() => url().searchParams.get('layout') === 'heatmap')
  const heat = main.locator('.rk-heat table')
  await heat.locator('tbody tr').nth(4).waitFor()
  await fitted('.rk-table-panel', 'heatmap', true)
  // The fitted rows are cut from server pages of 50 or 100.
  await sent(ranks.fake.requests, 'heatmap', (x) => x.pageSize === 50 || x.pageSize === 100)
  await page.goto(base + '?view=keywords&layout=heatmap&size=50')
  await heat.locator('tbody tr').nth(49).waitFor()
  assert.ok((await heat.locator('thead th.rk-heat-day').count()) >= 5, 'one column per period')
  assert.ok((await heat.locator('td.heat-top3').count()) > 0)
  assert.ok((await heat.locator('td.heat-none').count()) > 0, 'unmeasured cells are hatched')
  assert.ok((await heat.locator('td.switched').count()) > 0, 'a changed ranking page is marked')
  assert.match(
    (await heat.locator('td.switched').first().getAttribute('title')) ?? '',
    /\/[a-z]+\/[a-z0-9/]*\/ · Seite gewechselt$/,
  )
  await views('keywords-heatmap')
  await layout.getByRole('button', { name: 'Streuung' }).click()
  await page.waitForURL(() => url().searchParams.get('layout') === 'streuung')
  const cloud = main.locator('svg[aria-label="Position und Suchvolumen der Keywords"]')
  await cloud.locator('circle').nth(10).waitFor()
  await main.getByText(/dargestellt · \d+ ohne Suchvolumen/).waitFor()
  // Over 240 keywords fold into cells with their count, hover names the strongest.
  assert.ok((await cloud.locator('.rk-dot-count').count()) > 0, 'cells carry their count')
  const cell = cloud
    .locator('.rk-dot')
    .filter({ has: page.locator('.rk-dot-count') })
    .first()
  await cell.locator('circle').hover()
  const tip = main.locator('.rk-scatter-tip')
  await tip.getByText(/Keywords · /).waitFor()
  assert.ok((await tip.locator('span').count()) >= 2, 'top keywords of the cell')
  await views('keywords-scatter', [1480, 375])

  // Pages tab: one dense table, competing own pages as chips with a modal.
  await areas.getByRole('button', { name: 'Seiten' }).click()
  await page.waitForURL(() => url().searchParams.get('view') === 'seiten')
  const groupsTable = main.locator('table').first()
  await groupsTable.locator('tbody tr').nth(2).waitFor()
  await fitted('.rk-table-panel', 'pages', true)
  assert.equal(await groupsTable.locator('a.url-link').first().getAttribute('target'), '_blank')
  for (const column of ['Bestes Keyword', 'Kannibalisiert mit'])
    await groupsTable.getByRole('columnheader', { name: column }).waitFor()
  await groupsTable.getByRole('columnheader', { name: 'Nach Positionen sortieren' }).waitFor()
  // Average position and distribution share one column, every row is one line high.
  assert.equal(await groupsTable.getByRole('columnheader', { name: /Verteilung|Ø Pos/ }).count(), 0)
  const spreadTitle = (await groupsTable.locator('.rk-spread').first().getAttribute('title')) ?? ''
  assert.match(spreadTitle, /^Ø Position \S+ · .*: \d+/)
  const rowHeights = await groupsTable
    .locator('tbody tr')
    .evaluateAll((rows) => rows.map((r) => Math.round(r.getBoundingClientRect().height)))
  assert.equal(new Set(rowHeights).size, 1, 'row heights ' + rowHeights.join(','))
  assert.equal(await main.locator('table').count(), 1, 'no second block below')
  assert.equal(await main.getByRole('heading', { name: 'Kannibalisierung' }).count(), 0)
  // Competing pages and the conflict filter come from the server.
  await groupsTable.locator('.rk-chip').first().waitFor()
  const conflictChip = main.getByRole('button', { name: /^Mit Konflikt \d+$/ })
  await conflictChip.click()
  await page.waitForURL(() => url().searchParams.get('conflict') === '1')
  await sent(ranks.fake.requests, 'groups', (x) => x.conflicted === true)
  const chip = groupsTable.locator('.rk-chip').first()
  await chip.waitFor()
  assert.ok((await groupsTable.locator('tbody tr').count()) > 0)
  await chip.click()
  await dialog.locator('.rk-pair-key').waitFor()
  await sent(ranks.fake.requests, 'cannibalization', (x) => x.pageSize === 100)
  await dialog.locator('tbody tr').first().waitFor()
  assert.ok((await dialog.locator('.rk-cband svg rect').count()) >= 2, 'page band per keyword')
  await shot(page, 'pages-conflict-light', false)
  await page.keyboard.press('Escape')
  await main.locator('.rk-pages-head').getByRole('button', { name: 'Alle' }).click()
  await page.waitForURL(() => !url().searchParams.has('conflict'))
  await views('pages')
  await main
    .getByRole('group', { name: 'Gruppieren nach' })
    .getByRole('button', { name: 'Verzeichnisse' })
    .click()
  await page.waitForURL(() => url().searchParams.get('group') === 'verzeichnisse')
  await sent(ranks.fake.requests, 'groups', (x) => x.by === 'directory')
  await main.locator('code.rk-path').first().waitFor()
  await shot(page, 'pages-directories-light')

  // Competitors tab (W1) without a followed competitor: discovered domains
  // fill both places as one-click suggestions.
  const firstFixed = ranks.fake.fixed
  ranks.fake.fixed = []
  await areas.getByRole('button', { name: 'Wettbewerber' }).click()
  await page.waitForURL(() => url().searchParams.get('view') === 'wettbewerber')
  await main.getByRole('heading', { name: 'Vor und hinter uns' }).waitFor()
  // Suggestions follow the open suggestions of the competitor pool.
  await main.locator('.rk-ahead-list li.suggested').nth(4).waitFor()
  assert.equal(
    await main.locator('.rk-ahead-list li.suggested').count(),
    5,
    'five suggestions with their bars',
  )
  const cardHeights = await main
    .locator('.rk-cards > .panel')
    .evaluateAll((list) => list.map((e) => Math.round(e.getBoundingClientRect().height)))
  assert.equal(new Set(cardHeights).size, 1, 'three cards of one height: ' + cardHeights.join())
  const suggest = main.locator('.rk-suggest')
  await suggest.getByRole('button', { name: 'rosenhof.example als Wettbewerber verfolgen' }).waitFor()
  await verifyLayout(page, 'rivals empty')
  await shot(page, 'rivals-empty-light')
  await theme(page, true)
  await shot(page, 'rivals-empty-dark')
  await theme(page, false)
  await suggest.getByRole('button', { name: 'rosenhof.example als Wettbewerber verfolgen' }).click()
  await suggest.waitFor({ state: 'detached' })
  assert.equal(ranks.fake.fixed.at(-1)?.host, 'rosenhof.example')
  assert.equal(firstFixed[0]?.host, 'rosenhof.example')

  // Competitors tab (W1): all in the history, ahead/behind, discovered, matrix.
  await main.locator('.rk-ahead-list').getByText('rosenhof.example').waitFor()
  await main.locator('.cp-pool').getByRole('heading', { name: 'Wettbewerber', exact: true }).waitFor()
  await main.locator('.cp-pool').getByText('rosenhof.example').waitFor()
  const matrix = main.locator('.rk-vs-table table')
  await matrix.locator('tbody tr').nth(4).waitFor()
  // Positions as chips in their class colour, the gap as chip and scale.
  assert.ok((await matrix.locator('td.rk-vs-pos .rk-pos').count()) > 0, 'position chips')
  assert.equal(
    await matrix.locator('td.rk-vs-pos.own').count(),
    await matrix.locator('tbody tr').count(),
    'own column',
  )
  assert.ok((await matrix.locator('.rk-gap-chip.up, .rk-gap-chip.down').count()) > 0, 'gap chips')
  assert.ok((await matrix.locator('svg.rk-dumbbell').count()) > 0, 'gap scale')
  assert.equal(await main.locator('.rk-matrix .rk-heat-legend').count(), 0, 'no legend needed')
  await matrix.getByRole('columnheader', { name: 'Suchvolumen' }).waitFor()
  // Rows of one screen, the largest deficit first, by volume from the head,
  // a preferred group by tag.
  await fitted('.rk-matrix', 'matrix', false)
  await sent(ranks.fake.requests, 'competitors/heatmap', (x) => x.gap === 'behind')
  const firstGap = matrix.locator('tbody tr').first().locator('.rk-gap-chip')
  assert.match((await firstGap.getAttribute('class')) ?? '', /down/, 'largest deficit first')
  await matrix.getByRole('button', { name: /Suchvolumen/ }).click()
  await page.waitForURL(() => url().searchParams.get('by') === 'volume')
  await sent(
    ranks.fake.requests,
    'competitors/heatmap',
    (x) => x.sort === 'volume' && x.desc === true && x.gap === undefined,
  )
  await matrix.getByRole('button', { name: /Abstand/ }).click()
  await page.waitForURL(() => !url().searchParams.has('by'))
  await main.locator('.rk-matrix').getByRole('button', { name: 'Filter', exact: true }).click()
  await dialog.getByRole('group', { name: 'Listen' }).getByText('Kern').click()
  await dialog.getByRole('button', { name: 'Anwenden' }).click()
  await page.waitForURL(() => url().searchParams.get('tag') === 'Kern')
  await sent(ranks.fake.requests, 'competitors/heatmap', (x) => x.lists?.join() === 'Kern')
  await main.locator('.rk-matrix .table-tags').getByRole('button', { name: 'Alle entfernen' }).click()
  await page.waitForURL(() => !url().searchParams.has('tag'))
  const relationChips = main.locator('.rk-matrix .table-quick')
  await relationChips.getByRole('button', { name: /^Nur Wettbewerber \d+$/ }).click()
  await page.waitForURL(() => url().searchParams.get('relation') === 'onlyThem')
  await sent(ranks.fake.requests, 'competitors/heatmap', (x) => x.relation === 'onlyThem')
  await relationChips.getByRole('button', { name: 'Alle' }).click()
  await page.waitForURL(() => !url().searchParams.has('relation'))
  await views('rivals')
  // Suggestions of the shared competitor pool join with one click.
  const pool = main.locator('.cp-pool')
  await pool.getByRole('button', { name: /^Vorschläge \d+$/ }).click()
  await pool.getByRole('button', { name: 'pflanzenwelt.example aufnehmen' }).click()
  await main.locator('.rk-ahead-list').getByText('pflanzenwelt.example').waitFor()
  assert.equal(ranks.fake.fixed.at(-1)?.host, 'pflanzenwelt.example')
  // A domain of one's own joins right there, without a second window.
  await pool.getByRole('textbox', { name: 'Domain des Wettbewerbers' }).fill('www.Neu.example')
  await pool.getByRole('button', { name: 'Aufnehmen', exact: true }).click()
  await pool.getByText('neu.example ist dabei').waitFor()
  assert.equal(ranks.fake.fixed.at(-1)?.host, 'neu.example')

  // Search results tab (F1, lean): features, who appears, changes, feature columns.
  await areas.getByRole('button', { name: 'Suchergebnisse' }).click()
  await page.waitForURL(() => url().searchParams.get('view') === 'suchergebnisse')
  await main.getByRole('heading', { name: 'SERP-Merkmale' }).waitFor()
  await main.getByRole('heading', { name: 'Wer in den Merkmalen erscheint' }).waitFor()
  await main.getByRole('heading', { name: 'SERP-Änderungen' }).waitFor()
  const serpTable = main.locator('.rk-serp-table table')
  await serpTable.locator('tbody tr').nth(4).waitFor()
  // Low enough that the table starts too far down for its smallest page.
  await page.setViewportSize({ width: 1480, height: 900 })
  await fitted('.rk-serp-table', 'serp', false)
  await page.setViewportSize({ width: 1480, height: 1000 })
  for (const column of [
    'Keyword',
    'Suchvolumen, national',
    'Position',
    'Wir erscheinen in',
    'Merkmale',
    'Änderung',
    'Letzte Messung',
  ])
    await serpTable.getByRole('columnheader', { name: column, exact: true }).waitFor()
  // Features as chips with their names, the own ones highlighted.
  await serpTable.locator('.rk-feature-chip.own').getByText('KI-Übersicht').first().waitFor()
  // Changes name their feature, green when new, red when gone.
  await main
    .locator('.table-quick')
    .getByRole('button', { name: /^Geändert\s*\d+/ })
    .waitFor()
  const changeChip = main.locator('.rk-serp-changes .rk-feature-chip.added').first()
  assert.match((await changeChip.textContent()) ?? '', /^\+\S/)
  assert.equal(await main.locator('.rk-serp-changes .rk-change-mark').count(), 0)
  await page.goto(base + '?view=suchergebnisse&size=50')
  await serpTable.locator('tbody tr').nth(49).waitFor()
  assert.ok((await serpTable.locator('.rk-feature-chip.added').count()) > 0, 'new features')
  const otherChip = serpTable.locator('.rk-feature-chip:not(.own):not(.added):not(.removed)').first()
  assert.match((await otherChip.innerText()).trim(), /^\p{L}/u, 'feature chips carry a name')
  await page.goto(base + '?view=suchergebnisse')
  await serpTable.locator('tbody tr').nth(4).waitFor()
  await main.locator('.rk-owners').getByText('wiki.example').waitFor()
  await views('serp')
  await main
    .locator('.table-quick')
    .getByRole('button', { name: /^KI-Übersicht/ })
    .click()
  await page.waitForURL(() => url().searchParams.get('feature') === 'ai_overview')
  await sent(ranks.fake.requests, 'serp/keywords', (x) => x.type === 'ai_overview')
  // Measurements from before element types were stored: one calm state with
  // the next measurement and its price, no "not stored" per row, no empty columns.
  ranks.fake.bare = true
  await page.goto(base + '?view=suchergebnisse')
  await main.getByText('Merkmale ab der nächsten Messung').waitFor()
  await main.getByRole('button', { name: /^Neu messen · 1\.240 Keywords\s*37,20\s€$/ }).waitFor()
  await serpTable.locator('tbody tr').nth(4).waitFor()
  assert.equal(await main.getByText('nicht gespeichert').count(), 0)
  assert.equal(await main.locator('.rk-cards').count(), 0)
  assert.deepEqual(await serpTable.getByRole('columnheader').allInnerTexts(), [
    'Keyword',
    'Suchvolumen, national',
    'Position',
    'Letzte Messung',
  ])
  await views('serp-later', [1480, 1100])
  await main.getByRole('button', { name: /^Neu messen/ }).click()
  await dialog.getByText('1.240 Keywords jetzt messen').waitFor()
  await page.keyboard.press('Escape')
  await page.goto(base + '?view=suchergebnisse&q=schneiden')
  await main.getByRole('button', { name: /^Neu messen · 155 Keywords\s*4,65\s€$/ }).click()
  await dialog.getByText('155 Keywords jetzt messen').waitFor()
  await dialog.getByRole('button', { name: 'Für höchstens 4,65 € messen' }).waitFor()
  const priced = await sent(
    ranks.fake.requests,
    'measure/price',
    (b) => b.selection?.query?.filter?.search === 'schneiden',
  )
  const quoted = await sent(
    ranks.fake.requests,
    'measure/quotes',
    (b) => b.selection?.query?.filter?.search === 'schneiden',
  )
  assert.deepEqual(quoted.selection, priced.selection)
  await page.keyboard.press('Escape')
  await page.goto(base + '?view=suchergebnisse&q=nothingmatches')
  await main.getByText('Kein Treffer', { exact: true }).waitFor()
  await main.getByRole('button', { name: 'Filter zurücksetzen' }).waitFor()
  assert.equal(await main.getByRole('button', { name: /^Neu messen/ }).count(), 0)
  ranks.fake.bare = false

  // Measurements: the history button of the head opens the runs in a dialog, the tab is
  // gone and its former address opens the overview with the dialog.
  terms.fake.orders = [
    terms.order(randomUUID(), 50, 'partial', 40),
    terms.order(randomUUID(), 100, 'completed', 100),
  ]
  await page.goto(base + '?view=messungen')
  await dialog.getByRole('heading', { name: 'Messungen', exact: true }).waitFor()
  await page.waitForURL(() => !url().searchParams.has('view'))
  assert.equal(await areas.getByRole('button', { name: 'Messungen' }).count(), 0)
  await main.locator('.rk-history svg').first().waitFor()
  const runs = dialog.locator('.rk-runs-list table')
  await runs.getByText('teilweise').waitFor()
  assert.equal(await runs.locator('tbody tr').count(), 2)
  for (const column of ['Gestartet', 'Umfang', 'Ergebnis', 'Kosten'])
    await runs.getByRole('columnheader', { name: column, exact: true }).waitFor()
  await runs.getByText('40 / 50').waitFor()
  // The incomplete run is open: its keywords, the missing ones first with the reason.
  const runKeywords = dialog.locator('.rk-run-keywords')
  await runKeywords
    .locator('header')
    .getByText(/^Messung vom /)
    .waitFor()
  await runKeywords.locator('tbody tr').nth(11).waitFor()
  assert.equal(await runKeywords.locator('tbody tr').count(), 12)
  const firstRun = runKeywords.locator('tbody tr').first()
  await firstRun.getByText('fehlt').waitFor()
  await firstRun.getByText('kein vollständiges Ergebnis geliefert').waitFor()
  await runKeywords.getByText('>100').first().waitFor()
  assert.equal(await dialog.locator('details').count(), 0)
  await shot(page, 'runs-light', false)
  await runKeywords.getByRole('button', { name: '10 nachmessen' }).click()
  await dialog.getByText('10 Keywords nachmessen').waitFor()
  await sent(ranks.fake.requests, 'measure/retry', (b) => b.orderId === terms.fake.orders[0]!.id)
  await page.keyboard.press('Escape')
  await dialog.getByText('10 Keywords nachmessen').waitFor({ state: 'detached' })
  // Another run shows its own keywords in the same place.
  await runs.locator('tbody tr').nth(1).getByRole('button').click()
  await sent(ranks.fake.requests, 'orders/' + terms.fake.orders[1]!.id + '/keywords', () => true)
  assert.equal(await runKeywords.getByRole('button', { name: /nachmessen/ }).count(), 0)
  await noOverflow(page, 'runs dialog')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  // Schedule and measurements are two buttons of the head, each with its name.
  // The history button carries a dot while the newest measurement is incomplete.
  const clock = main.getByRole('button', { name: 'Messungen · letzte Messung unvollständig' })
  assert.equal(await clock.locator('.rk-runs-dot.amber').count(), 1)
  const schedule = main.locator('.page-head .auto-ctl')
  assert.equal(await schedule.count(), 1)
  assert.ok(await schedule.getAttribute('title'), 'schedule tooltip')
  assert.equal(await dialog.locator('.auto-ctl').count(), 0)
  await shot(page, 'runs-clock-light', false)
  await clock.click()
  // All jobs: filtered to this website's ranking measurements.
  await dialog.getByRole('button', { name: 'In Alle Aufträge öffnen' }).click()
  await page.waitForURL(() => url().pathname.endsWith('/jobs'))
  assert.equal(url().searchParams.get('service'), 'tracking')
  terms.fake.orders = []
  await page.goto(base)
  await main.locator('.rk-history svg').first().waitFor()
  assert.equal(await main.locator('.rk-runs-dot').count(), 0)
  await areas.getByRole('button', { name: 'Keywords' }).click()
  await page.waitForURL(() => url().searchParams.get('view') === 'keywords')

  // Keyboard: the period choice and the table pages work without a pointer.
  await periodSelect.focus()
  await periodSelect.selectOption('6m')
  await page.waitForURL(() => url().searchParams.get('range') === '6m')
  const secondPage = pages.getByRole('button', { name: 'Seite 2', exact: true })
  await secondPage.focus()
  await page.keyboard.press('Enter')
  await page.waitForURL(() => url().searchParams.get('page') === '2')
  await secondPage.and(page.locator('[aria-current="page"]')).waitFor()
  await table.locator('button.rk-phrase').first().focus()
  await page.keyboard.press('Enter')
  await dialog.waitFor()
  await page.keyboard.press('Escape')

  await dialog.waitFor({ state: 'detached' })
  // The row carries its own or the researched click price, also for a keyword with a place.
  // Only the detail knows a price from the domain profile. See ranking-rows.ts and detail().
  // By volume the rows follow their number, so the first page holds both kinds. Sorted by
  // position every row of a page could share the same remainder.
  const reopened = page.url()
  await page.goto(base + '?view=keywords&by=volume&dir=desc')
  const phrases = table.locator('button.rk-phrase')
  await phrases.first().getByText('rosen schneiden 0', { exact: true }).waitFor()
  const numbers = (await phrases.allInnerTexts()).map((text) => Number(/(\d+)\s*$/.exec(text)?.[1]))
  for (const [index, price] of [
    [numbers.findIndex((i) => i % 4 === 0), () => 85],
    [numbers.findIndex((i) => i % 9 === 0 && i % 4 !== 0), (i: number) => 40 + i],
  ] as const) {
    assert.ok(index >= 0)
    await phrases.nth(index).click()
    const text = (price(numbers[index]!) / 100).toLocaleString('de', { minimumFractionDigits: 2 })
    await dialog
      .locator('.rk-facts > div', { hasText: 'CPC, national' })
      .getByText(text, { exact: false })
      .waitFor()
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
  }
  // A volume names its supplier and its day only in the tip. Without a source it has none.
  const origin = page.getByRole('tooltip')
  for (const [i, supplier] of ['DataForSEO', 'SE Ranking'].entries()) {
    const line = table.locator('tbody tr').nth(i)
    await line.locator('.src-v').first().hover()
    await origin.getByText('Suchvolumen im Monat').waitFor()
    assert.deepEqual(await origin.locator('dt').allTextContents(), [supplier])
    assert.match(await origin.innerText(), /3\. (Nov\.|November) 2026|03\.11\.2026/)
    await shot(page, 'herkunft-tabelle-' + i)
    await page.mouse.move(0, 0)
    await origin.waitFor({ state: 'hidden' })
  }
  assert.equal(await table.locator('tbody tr').nth(2).locator('.src-v').count(), 0)
  await phrases.nth(1).click()
  await dialog.locator('.rk-facts > div', { hasText: 'CPC, national' }).locator('.src-v').hover()
  await origin.getByText('Klickpreis').waitFor()
  assert.deepEqual(await origin.locator('dt').allTextContents(), ['Keyword-Recherche'])
  await shot(page, 'herkunft-einzelansicht')
  await page.mouse.move(0, 0)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  await page.goto(reopened)

  // Layout at four widths, light and dark. Beside six areas the period is a select until the
  // row has room for its segments. The title stands in the path above and takes none of it.
  for (const width of [1480, 1100, 375, 1920]) {
    await page.setViewportSize({ width, height: 900 })
    await table.locator('tbody tr').first().waitFor()
    await page.waitForTimeout(150)
    await verifyLayout(page, 'rankings ' + width)
    const folded = await main.locator('.period-picker select').count()
    assert.equal(folded, width === 1920 ? 0 : 1, 'period at ' + width)
    if (width === 1920)
      assert.equal(await page.locator('.page-bar [data-over]').count(), 0, 'every tab and tool')
    await shot(page, 'rankings-' + width + '-light')
    await theme(page, true)
    await shot(page, 'rankings-' + width + '-dark')
    await theme(page, false)
  }
  await page.setViewportSize({ width: 1480, height: 960 })
  await accessibility(page)

  // Overview at every width, and with a single measurement: one column, no hole.
  await areas.getByRole('button', { name: 'Überblick' }).click()
  await page.waitForURL(() => !url().searchParams.has('view'))
  await dist.locator('rect.rk-dist-bar').first().waitFor()
  await views('overview', [1480, 1100, 375])
  for (const width of [1480, 1240, 1100]) {
    await page.setViewportSize({ width, height: 1000 })
    await main.locator('.rk-top-keywords tbody tr').nth(7).waitFor()
    await page.waitForTimeout(150)
    await contained('overview cards ' + width)
  }
  ranks.fake.points = 1
  await page.goto(base)
  await dist.locator('rect.rk-dist-bar').first().waitFor()
  assert.equal(await dist.locator('path.rk-flow').count(), 0)
  const bars = await dist
    .locator('rect.rk-dist-bar')
    .evaluateAll((list) => new Set(list.map((e) => e.getAttribute('x'))).size)
  assert.equal(bars, 1, 'one column')
  await verifyLayout(page, 'overview one measurement')
  await shot(page, 'overview-one-light')
  await theme(page, true)
  await shot(page, 'overview-one-dark')
  await theme(page, false)
  ranks.fake.points = undefined
  assert.deepEqual(ranks.fake.rejected, [], 'every request passes its request schema')
  p.clean()
})

await test('rankings: 10,000 keywords, measuring states and empty states', async () => {
  const { p: opened, ranks, terms, base, main, table } = await open()
  await using p = opened
  const { page, dialog } = p
  await page.setViewportSize({ width: 1480, height: 960 })

  // 10,000 keywords: the browser holds one page, sorting and paging stay quick.
  ranks.fake.total = 10000
  await page.goto(base + '?view=keywords&size=50')
  await main.getByText('1 bis 50 von 10.000').waitFor()
  assert.equal(await table.locator('tbody tr').count(), 50)
  await main.getByRole('button', { name: /Messen\s*300,00 €/ }).click()
  // One preview and one click cover 30 orders, the rest follows with its own price.
  await dialog.getByText('3.000 Keywords jetzt messen').waitFor()
  await dialog.getByText(/30 Aufträge zu höchstens 100 Keywords/).waitFor()
  await dialog.getByText('7.000 bleiben für den nächsten Abruf').waitFor()
  await dialog.getByRole('button', { name: 'Für höchstens 90,00 € messen' }).waitFor()
  const all = await sent(ranks.fake.requests, 'measure/quotes', (b) => !!b.selection?.query)
  assert.equal(all.selection?.query?.filter?.device, 'desktop')
  await page.keyboard.press('Escape')
  let started = Date.now()
  await table
    .locator('thead')
    .getByRole('button', { name: /Keyword/ })
    .click()
  await page.waitForURL((u) => u.searchParams.get('by') === 'phrase')
  await page.waitForFunction(() => !document.querySelector('.rk-table')?.closest('[aria-busy=true]'))
  const sortMs = Date.now() - started
  started = Date.now()
  const pages = main.getByRole('navigation', { name: 'Seiten der Tabelle' })
  await pages.getByRole('button', { name: 'Seite 200', exact: true }).click()
  await main.getByText('9.951 bis 10.000 von 10.000').waitFor()
  const pageMs = Date.now() - started
  console.log('10k sort ms', sortMs, 'page ms', pageMs)
  assert.ok(pageMs < 2500, 'page change took ' + pageMs)
  assert.equal(await page.locator('.rk-table tbody tr').count(), 50)
  await shot(page, 'rankings-10000-light')

  // 67 keywords: every area at the usual width, light and dark.
  ranks.fake.total = 67
  for (const view of ['', 'keywords', 'seiten', 'wettbewerber', 'suchergebnisse']) {
    await page.goto(base + (view ? '?view=' + view : ''))
    await main.locator('table tbody tr, .rk-history svg').first().waitFor()
    await page.waitForTimeout(300)
    await verifyLayout(page, '67 ' + (view || 'overview'))
    await shot(page, 'k67-' + (view || 'overview') + '-light')
    await theme(page, true)
    await shot(page, 'k67-' + (view || 'overview') + '-dark')
    await theme(page, false)
    if (view !== 'keywords') continue
    await page.setViewportSize({ width: 375, height: 900 })
    await main.getByRole('columnheader', { name: 'Sichtbarer Platz' }).waitFor()
    await verifyLayout(page, 'visible place 375')
    await shot(page, 'k67-keywords-375-light')
    await page.setViewportSize({ width: 1480, height: 960 })
  }

  // Measuring: the button of the head opens the running measurement, which says when
  // positions appear. It counts the checked keywords once the first one is done.
  ranks.fake.total = 1240
  terms.fake.orders = [
    terms.order(randomUUID(), 50, 'waiting'),
    terms.order(randomUUID(), 50, 'partial', 40),
  ]
  await page.goto(base)
  const measuring = main.getByRole('button', { name: 'Messung läuft · 50 Keywords' })
  await measuring.waitFor()
  await shot(page, 'state-running-light', false)
  await measuring.click()
  await dialog.getByText(/^Google-Ergebnisse werden abgerufen/).waitFor()
  // Exact texts, because "40 / 50" of the finished run contains "0 / 50".
  await dialog.getByText('40 / 50', { exact: true }).waitFor()
  assert.equal(await dialog.getByText('0 / 50', { exact: true }).count(), 0)
  await shot(page, 'state-running-dialog-light', false)
  await page.keyboard.press('Escape')
  terms.fake.orders = [{ ...terms.order(randomUUID(), 50, 'waiting'), measured: 20 }]
  await page.goto(base)
  const counted = main.getByRole('button', { name: 'Messung läuft · 20 von 50 Keywords geprüft' })
  await counted.getByText('20 / 50').waitFor()
  await shot(page, 'state-running-count-light', false)

  // A run still waiting for the supplier can be stopped in its measurement, nothing is charged.
  const waiting = { ...terms.order(randomUUID(), 50, 'queued'), canCancel: true }
  terms.fake.orders = [waiting]
  await page.goto(base)
  await main.getByRole('button', { name: /^Messungen/ }).click()
  await dialog.locator('.rk-run-keywords').getByRole('button', { name: 'Abruf abbrechen' }).click()
  await dialog.getByText('Abgebrochen · es wurde nichts berechnet').waitFor()
  assert.deepEqual(terms.fake.cancelled, [waiting.id])
  await dialog.locator('.rk-runs-list table').getByText('abgebrochen').waitFor()
  await page.keyboard.press('Escape')

  // Partial failure: "N nachmessen" quotes exactly the missing keywords of that order.
  terms.fake.orders = [terms.order(randomUUID(), 50, 'partial', 40)]
  await page.goto(base)
  await main.getByRole('button', { name: '10 nachmessen' }).click()
  await dialog.getByText('10 Keywords nachmessen').waitFor()
  await dialog.getByRole('button', { name: 'Für höchstens 0,30 € messen' }).waitFor()
  await sent(ranks.fake.requests, 'measure/retry', (b) => b.orderId === terms.fake.orders[0]!.id)
  await shot(page, 'state-partial-light', false)
  await theme(page, true)
  await shot(page, 'state-partial-dark', false)
  await theme(page, false)
  await page.keyboard.press('Escape')

  // Own provider access: the balance pays nothing, every price shows the provider
  // cost in euro as an estimate, the quiet threshold counts that cost.
  terms.fake.operator = true
  terms.fake.orders = [terms.order(randomUUID(), 50, 'completed', 50)]
  await page.goto(base)
  // 50 keywords cost 0.10 USD = 9 cents, so 1,240 cost about 2.24 €.
  await main.getByRole('button', { name: /Messen\s*ca\. 2,24\s€/ }).click()
  await dialog.getByText('Eigener Anbieterzugang').waitFor()
  await dialog.getByRole('button', { name: /^Für ca\. 2,24\s€ messen$/ }).waitFor()
  assert.equal(await dialog.getByText(/0,00\s€/).count(), 0)
  await shot(page, 'operator-measure-light', false)
  await page.keyboard.press('Escape')
  await main.locator('.page-actions').getByRole('button', { name: 'Keywords', exact: true }).click()
  const depth = dialog.getByRole('combobox', { name: 'Suchtiefe' })
  await dialog.getByRole('textbox', { name: /Keywords, eines je Zeile/ }).fill('rosen a\nrosen b')
  for (const label of [/^Top 100 · ca\. 0,01\s€$/, /^Top 10 · ca\. 0,01\s€$/])
    await depth.locator('option', { hasText: label }).waitFor({ state: 'attached' })
  await depth.selectOption('10')
  // The own access is priced in euros. The invoice in dollars and the rate stand in the tip.
  await dialog.getByRole('button', { name: 'Weiter' }).click()
  await dialog.getByText(/· Top 10$/).waitFor()
  const bill = (await dialog.innerText()).replace(/\s+/g, ' ')
  assert.match(bill, /Eigener Anbieterzugang/)
  assert.doesNotMatch(bill, /USD/)
  await dialog.locator('[aria-description*="1 USD = 0,9 EUR"]').first().waitFor()
  await dialog.getByRole('button', { name: /^Messen · ca\. 0,01\s€$/ }).waitFor()
  await shot(page, 'operator-add-light', false)
  await dialog.getByRole('button', { name: 'Zurück' }).click()
  await dialog.getByRole('button', { name: 'Abbrechen' }).click()
  await main.getByRole('button', { name: 'Messungen', exact: true }).click()
  await dialog
    .locator('.rk-runs-list table')
    .getByText(/^0,09\s€$/)
    .waitFor()
  await shot(page, 'operator-runs-light', false)
  await page.keyboard.press('Escape')
  terms.fake.operator = false

  // Market data not set up: positions stay, no loose notice, measuring opens
  // the set-up modal, which names who can set it up.
  terms.fake.orders = []
  terms.fake.enabled = false
  await page.goto(base)
  await main.getByRole('button', { name: 'Marktdaten einrichten' }).click()
  const setup = page.getByRole('dialog', { name: 'Käufe nicht verfügbar' })
  await setup.getByText(/Der Betreiber dieser Installation/).waitFor()
  assert.equal(await main.getByText('Marktdaten sind nicht eingerichtet').count(), 0)
  assert.equal(await main.getByText(/DataForSEO/i).count(), 0)
  await page.keyboard.press('Escape')
  await verifyLayout(page, 'no market data')
  await shot(page, 'state-market-light')
  await theme(page, true)
  await shot(page, 'state-market-dark')
  await theme(page, false)

  // Empty: one way in, no period or device controls without keywords.
  terms.fake.enabled = true
  ranks.fake.only = 'mobile'
  await page.goto(base)
  await page.waitForURL(() => new URL(page.url()).searchParams.get('device') === 'mobile')
  await main.getByRole('button', { name: 'Desktop', exact: true }).click()
  await main.getByRole('button', { name: 'Keywords für Desktop beobachten' }).waitFor()
  await main.getByRole('button', { name: 'Mobil', exact: true }).click()
  await main.getByRole('button', { name: 'Mobil', pressed: true }).waitFor()
  ranks.fake.only = undefined
  ranks.fake.total = 0
  await page.goto(base)
  await main.getByText('Noch kein Keyword wird beobachtet').waitFor()
  assert.equal(await main.locator('.period-picker').count(), 0)
  await verifyLayout(page, 'empty')
  await main.getByRole('button', { name: 'Keywords hinzufügen' }).click()
  await dialog.getByRole('heading', { name: 'Keywords hinzufügen' }).waitFor()
  await page.keyboard.press('Escape')
  await shot(page, 'state-empty-light')
  await theme(page, true)
  await shot(page, 'state-empty-dark')
  await theme(page, false)
  await page.setViewportSize({ width: 375, height: 900 })
  await verifyLayout(page, 'empty 375')
  await accessibility(page)
  p.clean()
})

await test('failed histories and lists offer a retry in each affected card', async () => {
  const { p: opened, base, main } = await open()
  await using p = opened
  const { page } = p
  const intercept = /\/rankings\/(timeline|movers|competitors\/timeline|groups|keywords)$/
  await page.route(intercept, (route) => route.abort())
  await page.goto(base)
  for (const card of ['histories', 'dist', 'movers', 'rivals', 'top-keywords', 'top-pages']) {
    await main
      .locator('.rk-' + card)
      .getByRole('alert')
      .getByRole('button')
      .waitFor()
  }
  await page.unroute(intercept)
  await main.locator('.rk-dist').getByRole('alert').getByRole('button').click()
  await main.locator('.rk-dist-bar').first().waitFor()
  await main.locator('.rk-movers').getByRole('alert').getByRole('button').click()
  await main.locator('.rk-movers .rk-list').waitFor()
  await page.route('**/rankings/serp', (route) => route.abort())
  await page.route('**/keywords/orders', (route) => route.abort())
  await page.goto(base + '?view=suchergebnisse')
  await main.locator('.rk-serp-changes').getByRole('alert').getByRole('button').waitFor()
  await main.locator('.page-head').getByRole('alert').getByRole('button').waitFor()
  p.clean()
})
