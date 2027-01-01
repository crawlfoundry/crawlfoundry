// The bar at the right edge: how it opens and closes without moving what somebody reads, how it
// is used without a mouse, and that it lies below every window.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { featureClient } from '../features.ts'
import { accessibility } from './checks.ts'
import { measured, settle } from './head-measure.ts'
import { furnished } from './head-pages.ts'
import { overviewFixture } from './overview-fixture.ts'

const parts = (page: Page) => {
  const dock = page.getByRole('region', { name: /^Treffer für/ })
  return {
    dock,
    field: page.getByRole('combobox', { name: 'Suchen', exact: true }),
    all: page.getByRole('option', { name: 'Alle Treffer ansehen' }),
    group: (name: string) => dock.getByRole('region', { name }),
    edge: dock.getByRole('separator', { name: 'Breite der Leiste' }),
    close: dock.getByRole('button', { name: 'Leiste schließen' }),
  }
}
async function open(page: Page, text: string) {
  const { field, all, dock } = parts(page)
  await field.fill(text)
  await all.click()
  await dock.getByRole('heading', { name: `Treffer für „${text}“` }).waitFor()
}

await test('the bar beside a page', async (t) => {
  await using p = await furnished()
  const { page, site, home, address, clean } = p
  const { dock, field, all, group, edge, close } = parts(page)
  const words = Array.from({ length: 19 }, (_, i) => 'dahlie ' + String(i + 1).padStart(2, '0'))
  await overviewFixture(site, await featureClient(site, 'owner')).keywords(
    words.map((word, i) => [word, 500 - i]),
    false,
  )
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(site.origin + home + '/rankings')
  await settle(page)

  // Where the symbols of the navigation stand, from top to bottom.
  const symbols = () =>
    page.locator('aside nav a svg').evaluateAll((all) =>
      all.flatMap((symbol) => {
        const { top, width } = symbol.getBoundingClientRect()
        return width ? [Math.round(top)] : []
      }),
    )
  await t.test('it stands at the edge and nothing in the head moves up or down', async () => {
    for (const width of [1920, 1440, 1280]) {
      await page.setViewportSize({ width, height: 900 })
      await settle(page)
      const [before, rail] = [await measured(page), await symbols()]
      await open(page, 'dahlie')
      await settle(page)
      assert.deepEqual(await symbols(), rail)
      const box = (await dock.boundingBox())!
      assert.deepEqual([box.x + box.width, box.y, box.height], [width, 0, 900])
      const during = await measured(page)
      assert.deepEqual(
        [during.line?.top, during.line?.bottom, during.row?.top, during.row?.bottom, during.start],
        [before.line?.top, before.line?.bottom, before.row?.top, before.row?.bottom, before.start],
      )
      assert.ok(during.over <= 0)
      // The window cannot be pushed at all, the page not sideways.
      const beyond = await page.evaluate(() => {
        const [root, part] = [document.documentElement, document.querySelector('.page-scroll')!]
        return [
          root.scrollWidth - root.clientWidth,
          root.scrollHeight - root.clientHeight,
          part.scrollWidth - part.clientWidth,
        ]
      })
      assert.deepEqual(beyond, [0, 0, 0])
      // The top bar with its line and the page reach the bar. The scrollbar starts below them.
      const [top, part] = [page.locator('.top'), page.locator('.page-scroll')]
      const [head, below] = [(await top.boundingBox())!, (await part.boundingBox())!]
      assert.deepEqual([head.x + head.width, below.x + below.width], [box.x, box.x])
      assert.deepEqual([head.y, below.y, below.y + below.height], [0, head.height, 900])
      await close.click()
      await settle(page)
      assert.deepEqual(await measured(page), before)
    }
  })

  await t.test('groups, pages of a group and a match that opens beside it', async () => {
    await open(page, 'dahlie')
    const keywords = group('Keywords')
    await keywords.getByRole('heading', { name: 'Keywords 19' }).waitFor()
    const links = keywords.getByRole('link')
    assert.equal(await links.count(), 8)
    const pages = dock.getByRole('navigation', { name: 'Seiten der Gruppe Keywords' })
    const place = (await pages.boundingBox())!.y
    const seen = new Set(await links.allInnerTexts())
    const next = pages.getByRole('button', { name: 'Nächste Seite' })
    await next.click()
    await links.filter({ hasText: words[8]! }).waitFor()
    for (const text of await links.allInnerTexts()) seen.add(text)
    await next.click()
    await page.waitForFunction(
      () => document.querySelectorAll('.dock-hits ul[data-paged] li').length === 3,
    )
    for (const text of await links.allInnerTexts()) seen.add(text)
    assert.equal(seen.size, 19)
    // The arrows stay where they were, also below a short last page.
    assert.equal((await pages.boundingBox())!.y, place)
    await accessibility(page)
    await open(page, 'garten')
    await group('Gecrawlte Seiten').getByRole('link').first().click()
    await page.waitForURL(/\/content\/page\//)
    assert.equal(await group('Gecrawlte Seiten').locator('[aria-current=page]').count(), 1)
    assert.ok(!page.url().includes('dock'))
  })

  await t.test('it stays with another page and a reload, not with a close', async () => {
    const links = page.getByRole('navigation', { name: 'Navigation' }).first()
    await links.getByRole('link', { name: 'Site Audit', exact: true }).click()
    await page.waitForURL(/\/audit$/)
    assert.ok(await dock.isVisible())
    await page.reload()
    await dock.getByRole('heading', { name: 'Treffer für „garten“' }).waitFor()
    // A reload takes nobody's keyboard.
    assert.ok(await dock.evaluate((bar) => !bar.contains(document.activeElement)))
    await close.focus()
    await page.keyboard.press('Escape')
    await dock.waitFor({ state: 'detached' })
    assert.ok(await field.evaluate((input) => input === document.activeElement))
    assert.equal(await page.locator('.search-list').count(), 0)
    await page.reload()
    await settle(page)
    assert.equal(await dock.count(), 0)
  })

  await t.test('what somebody reads stays in place', async () => {
    await page.setViewportSize({ width: 1440, height: 700 })
    await page.goto(site.origin + address('/o/$org/w/$ws/audit'))
    await settle(page)
    await page.evaluate(() => window.scrollTo(0, 420))
    // The first heading in view, marked to be found again.
    const before = await page.evaluate(() => {
      const main = document.getElementById('main')!
      const first = [...main.querySelectorAll('h2, h3')].find(
        (part) => part.getBoundingClientRect().top > 80,
      )!
      first.setAttribute('data-seen', '')
      return first.getBoundingClientRect().top
    })
    const seen = () => page.locator('[data-seen]').evaluate((part) => part.getBoundingClientRect().top)
    // Typing into the field of the top bar moves nothing either.
    await page.keyboard.press('Control+k')
    await page.keyboard.type('garten')
    await all.waitFor()
    assert.equal(await page.evaluate(() => window.scrollY), 420)
    // Above the first match stands the question, before it the way to all of them.
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('Enter')
    await dock.waitFor()
    await settle(page)
    assert.ok(Math.abs((await seen()) - before) <= 1, `${before}, then ${await seen()}`)
    assert.equal(await page.evaluate(() => window.scrollY), 0)
    await close.click()
    await settle(page)
    assert.ok(Math.abs((await seen()) - before) <= 1, `${before}, then ${await seen()}`)
    assert.ok((await page.evaluate(() => window.scrollY)) > 100)
  })

  await t.test('its width follows the keyboard and the pointer and is kept', async () => {
    await open(page, 'garten')
    const width = async () => (await dock.boundingBox())!.width
    assert.equal(await width(), 384)
    await edge.focus()
    await page.keyboard.press('ArrowLeft')
    assert.equal(await width(), 400)
    assert.equal(await edge.getAttribute('aria-valuenow'), '400')
    await page.keyboard.press('Home')
    assert.equal(await width(), 340)
    await page.keyboard.press('ArrowRight')
    assert.equal(await width(), 340)
    await page.keyboard.press('End')
    assert.equal(String(await width()), await edge.getAttribute('aria-valuemax'))
    const box = (await edge.boundingBox())!
    await page.mouse.move(box.x + 5, 300)
    await page.mouse.down()
    await page.mouse.move(box.x + 105, 320, { steps: 4 })
    await page.mouse.up()
    const drawn = await width()
    assert.equal(String(drawn + 100), await edge.getAttribute('aria-valuemax'))
    await page.reload()
    await dock.waitFor()
    assert.equal(await width(), drawn)
    await edge.dblclick()
    assert.equal(await width(), 384)
  })

  await t.test('a window lies above it and leaves it out', async () => {
    await page.locator('.top').getByRole('button', { name: 'Hilfe', exact: true }).click()
    const window = page.getByRole('dialog')
    await window.waitFor()
    const { x, width } = (await dock.boundingBox())!
    const above = await page.evaluate(
      (left) => !document.elementFromPoint(left, 450)?.closest('.dock'),
      x + width / 2,
    )
    assert.ok(above)
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Tab')
      assert.ok(await page.evaluate(() => !document.activeElement?.closest('.dock')))
    }
    await page.keyboard.press('Escape')
    await window.waitFor({ state: 'detached' })
    assert.ok(await dock.isVisible())
  })

  await t.test('a small window is covered in part, a phone as a whole', async () => {
    await page.setViewportSize({ width: 1100, height: 800 })
    await settle(page)
    const small = (await dock.boundingBox())!
    assert.equal(small.x + small.width, 1100)
    // The page keeps the width it has without the bar.
    const main = page.getByRole('main')
    const covered = (await main.boundingBox())!
    assert.ok(covered.x + covered.width > small.x)
    await close.click()
    assert.deepEqual((await main.boundingBox())!.width, covered.width)
    await open(page, 'garten')
    await page.setViewportSize({ width: 390, height: 844 })
    await settle(page)
    assert.deepEqual(await dock.boundingBox(), { x: 0, y: 0, width: 390, height: 844 })
    assert.equal(await edge.count(), 0)
    assert.ok(await page.locator('.frame').evaluate((frame) => (frame as HTMLElement).inert))
    await accessibility(page)
    await group('Berichte').getByRole('link').first().click()
    await page.waitForURL(/\/reports\/\d+$/)
    assert.equal(await dock.count(), 0)
    await page.getByRole('button', { name: 'Suche öffnen' }).click()
    await field.fill('garten')
    await all.click()
    await dock.waitFor()
    await page.goBack()
    await dock.waitFor({ state: 'detached' })
  })

  await t.test('while questions are off only the first entry names them', async () => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await field.click()
    await field.fill('warum garten?')
    await page.locator('.search-list').waitFor()
    const options = page.locator('.top-search').getByRole('option')
    assert.match(await options.first().innerText(), /^„warum garten\?“\s+mit KI fragen/)
    assert.equal(await options.filter({ hasText: 'mit KI fragen' }).count(), 1)
    await field.fill('garten')
    await all.click()
    await dock.waitFor()
    assert.equal(
      await page
        .locator('.dock')
        .getByText(/frag|chat/i)
        .count(),
      0,
    )
  })
  clean()
})
