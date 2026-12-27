import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Locator } from 'playwright'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'
import { backlinkWorkspace, seedBacklinks } from './backlinks-seed.ts'

// What keeps a person from reading an element: nothing painted, text outside the screen or
// behind a clipping frame, or a word broken in the middle. The start page is a lone slash.
// An empty answer reads well.
async function unreadable(locator: Locator, clipped = false) {
  if (!(await locator.count())) return 'missing'
  return locator.first().evaluate((element, clipped) => {
    const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    let words = 0
    for (let node = texts.nextNode(); node; node = texts.nextNode())
      for (const word of (node.textContent ?? '').matchAll(/[^\s./-]+|^\/$/g)) {
        const range = document.createRange()
        range.setStart(node, word.index)
        range.setEnd(node, word.index + word[0].length)
        const boxes = [...range.getClientRects()].filter((box) => box.width > 0)
        if (!boxes.length) continue
        words++
        if (new Set(boxes.map((box) => Math.round(box.top))).size > 1) return 'broken word: ' + word[0]
        if (clipped) continue
        const { left, right } = range.getBoundingClientRect()
        if (left < 0 || right > innerWidth + 1) return 'outside the screen: ' + word[0]
        for (let frame = node.parentElement; frame; frame = frame.parentElement) {
          if (getComputedStyle(frame).overflowX === 'visible') continue
          const box = frame.getBoundingClientRect()
          if (left < box.left - 1 || right > box.right + 1) return 'cut off: ' + word[0]
        }
      }
    return words ? '' : 'nothing visible'
  }, clipped)
}

// The texts of a choice or the hint of an empty field that are wider than the space for them.
const tooLong = (control: Locator) =>
  control.evaluate((element) => {
    const style = getComputedStyle(element)
    const pen = document.createElement('canvas').getContext('2d')!
    pen.font = style.font
    const room = element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
    const texts =
      element instanceof HTMLSelectElement
        ? [...element.options].map((option) => option.text)
        : [(element as HTMLInputElement).placeholder]
    return texts.filter((text) => !text || pen.measureText(text).width > room)
  })

await test('backlinks on a phone: every list, the opened row and the purchase stay readable', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, dialog, visible } = p
  const { ws, own, confirmRivals } = await backlinkWorkspace(p)
  const rivals = ['gartenwelt.example', 'rosenhof.example']
  await confirmRivals(rivals)
  await seedBacklinks(site.urls.migrate, ws, own.domain, rivals, { gaps: true })
  await page.setViewportSize({ width: 375, height: 900 })
  const start = site.origin + '/#/backlinks?site=' + ws
  // All places are measured before the test fails, so one run names every unreadable one.
  const problems: string[] = []
  const read = async (name: string, locator: Locator, clipped = false) => {
    const problem = await unreadable(locator, clipped)
    if (problem) problems.push(name + ': ' + problem)
  }
  // Every domain of a list, up to 22 characters, and every price below one.
  const whole = async (width: number, list: string, names: Locator) => {
    await page.setViewportSize({ width, height: 900 })
    let seen = 0
    for (const item of await names.all()) {
      const text = (await item.textContent()) ?? ''
      if (text.length > 22) continue
      seen++
      const problem = await unreadable(item)
      if (problem) problems.push([list, width, text, problem].join(' '))
    }
    assert.ok(seen, list + ' has domains')
    await page.setViewportSize({ width: 375, height: 900 })
  }
  const rows = page.locator('.ln-panel .ln-table tbody tr')
  const side = page.locator('.ln-side')

  // The four lists: the name, the number they are sorted by and the way to all other values.
  const lists = [
    ['domains', 'domain', 'authority'],
    ['links', 'from', 'authority'],
    ['anchors', 'anchor', 'links'],
    ['pages', 'url', 'links'],
  ] as const
  for (const [table, name, main] of lists) {
    await page.goto(start + '&blView=links&blTable=' + table)
    // The previous list leaves the page only once this one has arrived.
    const row = page.locator('.ln-panel .ln-table tbody tr:has(.col-' + name + ')').first()
    await row.waitFor()
    // A title or an address keeps its one line, the opened row shows it whole. Domains are whole.
    const names = page.locator('.ln-panel .ln-table .col-' + name + ' .ln-open bdi')
    if (table !== 'domains') await read(table + ' name', names, true)
    else for (const width of [375, 390]) await whole(width, table, names)
    await read(table + ' number', row.locator('.col-' + main))
    await verifyLayout(page, 'backlinks phone ' + table)
    for (const text of await tooLong(page.getByRole('searchbox', { name: 'Suchen' })))
      problems.push('too long: ' + text)

    // The opened row is a step of its own: the list, its search and its filters make room.
    await row.click()
    await side.waitFor()
    assert.equal(await page.locator('.ln-duo-list').isVisible(), false, table)
    assert.equal(await page.locator('.ln-list-head').isVisible(), false, table)
    const back = side.getByRole('button', { name: 'Zurück zur Liste' })
    assert.ok(await back.evaluate((button) => button === document.activeElement), table)
    await side.locator('.ln-cards li, .ln-facts').first().waitFor()
    await read(table + ' facts', side.locator('.ln-line'))
    await verifyLayout(page, 'backlinks phone opened ' + table)
    await back.click()
    await side.waitFor({ state: 'detached' })
    await row.waitFor()
  }
  await accessibility(page)

  // The row far down keeps its place on the way back. A row with a price is as high as one
  // without, a name in two lines makes room for its second one only.
  await page.goto(start + '&blView=links')
  await rows.first().waitFor()
  const heights = await rows.evaluateAll((list) =>
    list.map((row) => {
      const name = row.querySelector('.ln-open')!.getBoundingClientRect().height
      return row.getBoundingClientRect().height - name
    }),
  )
  assert.ok(Math.max(...heights) - Math.min(...heights) <= 1, 'row heights: ' + heights.join(', '))
  const prices = page.locator('.ln-panel .ln-table .col-domain small .btn.link')
  await prices
    .filter({ hasText: /^Links holen · \d+,\d\d\s€$/ })
    .first()
    .waitFor()
  for (const width of [375, 390]) await whole(width, 'price', prices)
  const low = rows.nth(8)
  // The trial scrolls the row to where the click will find it.
  await low.click({ trial: true })
  const place = await page.evaluate(() => window.scrollY)
  await low.click()
  await side.waitFor()
  await side.getByRole('button', { name: 'Zurück zur Liste' }).click()
  await low.waitFor()
  const now = await page.evaluate(() => window.scrollY)
  assert.ok(Math.abs(now - place) <= 2, `the list keeps its place: ${place}, then ${now}`)

  // Filters stand in a window of their own, with the count of what they leave.
  await page.getByRole('button', { name: 'Filter', exact: true }).click()
  await dialog.getByRole('button', { name: 'Linkart' }).click()
  await verifyLayout(page, 'filters on a phone')
  await dialog.getByRole('button', { name: /^Nofollow/ }).click()
  await page.waitForURL(/linktype=nofollow/)
  await dialog.getByRole('button', { name: /^\d[\d.]* Zeilen? zeigen$/ }).click()
  await dialog.waitFor({ state: 'detached' })
  await page.getByRole('button', { name: /^1 Filter/ }).click()

  // The lists of one folder read the same way.
  for (const [table, name, main] of lists) {
    await page.goto(start + '&blView=links&blTable=' + table + '&tgScope=folder&tgPath=/magazin')
    const row = page.locator('.ln-panel .ln-table tbody tr:has(.col-' + name + ')').first()
    await row.waitFor()
    await read('folder ' + table + ' name', row.locator('.col-' + name + ' .ln-open'), true)
    await read('folder ' + table + ' number', row.locator('.col-' + main))
    await verifyLayout(page, 'backlinks phone folder ' + table)
  }

  // The overview: figures, next steps and the own sources.
  await page.goto(start)
  await visible('Nächste Schritte')
  for (const cell of await page.locator('.bl2-cells > *').all()) await read('figure', cell)
  await read('next step', page.locator('.ln-next'))
  for (const row of await page.locator('.ln-rows > li').all()) await read('row', row, true)
  // The months below the chart stay apart.
  const months = await page.locator('.bl2-chart .daily-marks span').evaluateAll((texts) => {
    const boxes = texts.map((text) => text.getBoundingClientRect())
    const low = Math.max(...boxes.map((box) => box.top))
    return boxes
      .filter((box) => low - box.top < 4)
      .map(({ left, right }) => ({ left, right }))
      .toSorted((a, b) => a.left - b.left)
  })
  assert.ok(months.length > 1, months.length + ' dates below the chart')
  if (months.some((box, i) => i > 0 && box.left < months[i - 1]!.right + 2))
    problems.push('chart dates: on top of each other')
  await verifyLayout(page, 'backlinks phone overview')

  // The chances, closed and opened.
  await page.goto(start + '&blView=chances')
  await rows.first().waitFor()
  const names = page.locator('.ln-panel .ln-table .col-domain bdi')
  for (const width of [375, 390]) {
    await whole(width, 'missing domain', names)
    await whole(width, 'competitor', page.locator('.ln-rival bdi'))
  }
  await read('missing authority', rows.first().locator('.col-authority'))
  await verifyLayout(page, 'backlinks phone chances')
  await page.goto(start + '&blView=chances&blWin=lost')
  await names.first().waitFor()
  for (const width of [375, 390]) await whole(width, 'lost domain', names)
  await page.goto(start + '&blView=chances')
  await rows.first().waitFor()
  await rows.first().click()
  await side.getByRole('button', { name: 'Aufgabe anlegen' }).waitFor()
  await read('linked competitors', side.locator('.ln-linked'))
  await verifyLayout(page, 'backlinks phone opened chance')

  // The purchase names every package, its stand and its price, then the lines of the offer.
  await page.goto(start + '&blDomain=blumenhaus.example')
  await visible('Wer verlinkt blumenhaus.example?')
  await page.getByRole('button', { name: 'Daten holen' }).click()
  const packs = dialog.locator('.ln-pack')
  await packs.first().waitFor()
  assert.equal(await packs.count(), 3)
  for (const [i, pack] of (await packs.all()).entries()) await read('package ' + (i + 1), pack)
  await verifyLayout(page, 'packages on a phone')
  await dialog.getByRole('button', { name: 'Weiter', exact: true }).click()
  await dialog.getByRole('button', { name: /^Holen · \d+,\d\d\s€$/ }).waitFor()
  await read('costs', dialog.locator('.ln-cost'))
  // A price below one cent reads per 1,000, any other one per unit.
  const costs = await dialog.locator('.ln-cost').innerText()
  assert.match(costs, /1\s×\s0,09\s€/)
  assert.match(costs, /1\.000 zu\s0,\d\d\s€ je\s1\.000/)
  assert.doesNotMatch(costs, /0,00\d/)
  await verifyLayout(page, 'costs on a phone')
  // The button that pays is in sight without scrolling, on a small notebook as well.
  for (const size of [
    { width: 375, height: 844 },
    { width: 1280, height: 720 },
  ]) {
    await page.setViewportSize(size)
    const { all, shown } = await dialog.evaluate(({ scrollHeight, clientHeight }) => ({
      all: scrollHeight,
      shown: clientHeight,
    }))
    assert.ok(all <= shown + 1, 'the costs scroll at ' + size.width + ': ' + all + ' in ' + shown)
  }
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(problems, [])

  // A large screen keeps its columns, and every kind of anchor has the same size.
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(start + '&blView=links&blTable=anchors')
  await rows.first().locator('.col-nofollow').waitFor()
  const sizes = await page
    .locator('.ln-table td.col-kind')
    .evaluateAll((kinds) => kinds.map((kind) => getComputedStyle(kind).fontSize))
  assert.ok(sizes.length > 1)
  assert.equal(new Set(sizes).size, 1, 'anchor kinds: ' + sizes.join(', '))
  // The own sources and the earlier checks name their whole date.
  await page.goto(start)
  await page.locator('.ln-own-row').first().waitFor()
  for (const text of await page.locator('.ln-own-row .ln-row-text').all()) await read('own source', text)
  await page.getByRole('button', { name: 'Andere Domain ansehen' }).click()
  const checks = dialog.getByRole('region', { name: 'Schon geprüft' })
  await checks.getByRole('listitem').first().waitFor()
  for (const text of await checks.getByRole('listitem').all()) await read('earlier check', text)
  assert.deepEqual(problems, [])
  p.clean()
})
