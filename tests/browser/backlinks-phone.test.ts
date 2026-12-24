import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Locator } from 'playwright'
import { verifyLayout } from './checks.ts'
import { product } from './product.ts'
import { backlinkWorkspace, seedBacklinks } from './backlinks-seed.ts'

// What keeps a person from reading an element: nothing painted, text outside the screen or
// behind a clipping frame, or a word broken in the middle. An empty answer reads well.
async function unreadable(locator: Locator, clipped = false) {
  if (!(await locator.count())) return 'missing'
  return locator.first().evaluate((element, clipped) => {
    const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    let words = 0
    for (let node = texts.nextNode(); node; node = texts.nextNode())
      for (const word of (node.textContent ?? '').matchAll(/[^\s./-]+/g)) {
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

await test('backlinks on a phone: every list, the earlier checks and the purchase review stay readable', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, dialog, visible } = p
  const { ws, own, confirmRivals } = await backlinkWorkspace(p)
  const rivals = ['gartenwelt.example', 'rosenhof.example']
  await confirmRivals(rivals)
  await seedBacklinks(site.urls.migrate, ws, own.domain, rivals)
  await page.setViewportSize({ width: 375, height: 900 })
  const start = site.origin + '/#/backlinks?site=' + ws
  // All places are measured before the test fails, so one run names every unreadable one.
  const problems: string[] = []
  const read = async (name: string, locator: Locator, clipped = false) => {
    const problem = await unreadable(locator, clipped)
    if (problem) problems.push(name + ': ' + problem)
  }

  // The four lists: the name, the number they are sorted by and the way to all other values.
  const lists = [
    ['domains', 'domain', 'authority'],
    ['links', 'from', 'authority'],
    ['anchors', 'anchor', 'links'],
    ['pages', 'url', 'links'],
  ] as const
  for (const [table, name, main] of lists) {
    await page.goto(start + '&blTable=' + table)
    // The previous list leaves the page only once this one has arrived.
    const row = page.locator('.bl2-table tbody tr:has(.col-' + name + ')').first()
    await row.waitFor()
    // A linking page keeps its long title on one line. Its detail shows it whole.
    await read(table + ' name', row.locator('.col-' + name), table === 'links')
    await read(table + ' number', row.locator('.col-' + main))
    if (table === 'anchors' || table === 'pages')
      await read(table + ' values', row.locator('.bl2-phone'))
    await verifyLayout(page, 'backlinks phone ' + table)
  }

  // The entry: the merged domains with every value and the earlier checks with their button.
  await page.goto(start)
  await visible('Frühere Prüfungen')
  const merged = page.locator('.bl3-merged tbody tr').first()
  await merged.waitFor({ state: 'attached' })
  await read('merged name', merged.locator('.col-domain'))
  await read('merged number', merged.locator('.col-links'))
  await read('merged values', merged.locator('.bl2-phone'))
  const check = page.locator('.bl3-checks tbody tr').first()
  await read('check domain', check.locator('.bl3-two'))
  await read('check number', check.locator('td:nth-child(3)'))
  await read('check values', check.locator('.bl2-phone'))
  const card = await page.locator('.bl3-checks').boundingBox()
  const remove = await check.getByRole('button', { name: /^Prüfung von .* löschen$/ }).boundingBox()
  assert.ok(card && remove)
  if (remove.x + remove.width > card.x + card.width) problems.push('check button: outside its card')
  await verifyLayout(page, 'backlinks phone entry')

  // The purchase review names every part, its requests, its domain and its price.
  await page.goto(start + '&blDomain=blumenhaus.example')
  await page
    .getByRole('button', { name: /^Abrufen · / })
    .first()
    .click()
  await dialog.getByRole('columnheader', { name: 'Baustein' }).waitFor()
  const parts = dialog.locator('.bl2-review-grid tbody tr')
  assert.equal(await parts.count(), 4)
  for (const [i, part] of (await parts.all()).entries()) {
    assert.match(await part.innerText(), /blumenhaus\.example/)
    assert.match(await part.innerText(), /\d,\d\d\s€/)
    await read('review part ' + (i + 1), part)
  }
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(problems, [])

  // A large screen keeps its columns and repeats nothing below the name.
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(start + '&blTable=anchors')
  const wide = page.locator('.bl2-table tbody tr').first()
  await wide.locator('.col-domains').waitFor()
  assert.equal(await wide.locator('.bl2-phone').isVisible(), false)
  p.clean()
})
