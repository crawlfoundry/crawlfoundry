// Where a page stands after its address changed: at the top on another path or tab, in place after an
// order, a filter or an opened row, and where it was left after "back" and a reload.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Locator, Page } from 'playwright'
import { backlinkWorkspace, seedBacklinks } from './backlinks-seed.ts'
import { product } from './product.ts'
import { open } from './ranking-fixture.ts'

const place = (page: Page) => page.evaluate(() => Math.round(window.scrollY))
async function at(page: Page, top: number, what: string) {
  const near = (y: number) => Math.abs(window.scrollY - y) <= 2
  await page.waitForFunction(near, top, { timeout: 5000 }).catch(() => undefined)
  // Nothing moves it afterwards either.
  await page.waitForTimeout(150)
  const now = await place(page)
  assert.ok(Math.abs(now - top) <= 2, `${what}: ${top}, then ${now}`)
}

async function walk(
  page: Page,
  {
    table,
    order,
    tab,
    rows,
    steps,
  }: {
    table: Locator
    order: Locator
    tab: Locator
    rows: number
    // Whether the next rows are a step of the history.
    steps: boolean
  },
) {
  const pages = page.getByRole('navigation', { name: 'Seiten der Tabelle' })
  const body = table.locator('tbody tr')
  const full = () => body.nth(rows - 1).waitFor()
  await full()

  // Another order leaves the page where it is.
  await page.evaluate(() => window.scrollTo(0, 120))
  const sorted = page.url()
  await order.click()
  await page.waitForURL((url) => url.href !== sorted)
  await full()
  await at(page, 120, 'an order')

  // The next rows start with their first one, just below the head of the page.
  await pages.getByRole('button', { name: 'Seite 2', exact: true }).scrollIntoViewIfNeeded()
  const low = await place(page)
  assert.ok(low > 600, 'the page numbers stand far down: ' + low)
  await pages.getByRole('button', { name: 'Seite 2', exact: true }).click()
  await page.waitForURL(/[?&]page=2/)
  await full()
  await page.waitForTimeout(150)
  const start = (await table.boundingBox())!.y
  assert.ok(start >= 40 && start < 160, 'the table starts in view: ' + start)
  const second = await place(page)
  assert.ok(second > 0 && second < low, `${second} below the top of the page`)

  // "Back" shows the first rows where they were left, "forward" the next ones.
  if (steps) {
    await page.goBack()
    await full()
    await at(page, low, 'back')
    await page.goForward()
    await full()
    await at(page, second, 'forward')
  }

  // Another tab is another page. "Back" leads to the same place again.
  await page.evaluate(() => window.scrollTo(0, 500))
  const { href } = new URL(page.url())
  // The tabs stand above the window, so no click scrolls there first.
  await tab.dispatchEvent('click')
  await page.waitForURL((url) => url.href !== href)
  await at(page, 0, 'another tab')
  await page.goBack()
  await full()
  await at(page, 500, 'back from another tab')
  // Parts that arrive later may still move a page that loads anew.
  await page.reload()
  await full()
  await page.waitForFunction(() => window.scrollY > 400)
}

await test('rankings keep their place, another tab starts at the top', async () => {
  const { p: opened, ranks, base, main, table } = await open()
  await using p = opened
  const { page } = p
  await page.setViewportSize({ width: 1440, height: 800 })
  ranks.fake.total = 300
  await page.goto(base + '?view=keywords&size=50')
  await walk(page, {
    ...{ table, rows: 50, steps: true },
    order: table.locator('thead').getByRole('button', { name: /Keyword/ }),
    tab: main
      .getByRole('navigation', { name: 'Bereiche der Rankings' })
      .getByRole('button', { name: 'Seiten' }),
  })
})

await test('backlinks keep their place, also with filters and few rows', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page } = p
  const { ws, own, confirmRivals } = await backlinkWorkspace(p)
  const rivals = ['gartenwelt.example', 'rosenhof.example']
  await confirmRivals(rivals)
  await seedBacklinks(site.urls.migrate, ws, own.domain, rivals, { gaps: true })
  await page.setViewportSize({ width: 1440, height: 800 })
  const start = site.origin + '/#/backlinks?site=' + ws + '&blView=links'
  const table = page.locator('.ln-panel .ln-table table')
  await page.goto(start + '&blSize=%2250%22')
  await walk(page, {
    ...{ table, rows: 50, steps: false },
    order: table.getByRole('button', { name: 'Nach Links sortieren' }),
    tab: page.getByRole('navigation', { name: 'Backlinks' }).getByText('Chancen', { exact: true }),
  })

  // A filter changes the rows, not the place.
  await page.goto(start)
  const strip = page.getByRole('region', { name: 'Was die Liste ausmacht' })
  await strip.getByRole('button', { name: /^Neu/ }).waitFor()
  await table.locator('tbody tr').nth(9).waitFor()
  await page.evaluate(() => window.scrollTo(0, 60))
  await at(page, 60, 'the list')
  await strip.getByRole('button', { name: /^Neu/ }).click()
  await page.waitForURL(/filter=new/)
  await at(page, 60, 'a filter')
  // The start of a short table is in view, so its next rows leave the page alone.
  await page.setViewportSize({ width: 1440, height: 1000 })
  const pages = page.getByRole('navigation', { name: 'Seiten der Tabelle' })
  const next = pages.getByRole('button', { name: 'Seite 2', exact: true })
  await next.scrollIntoViewIfNeeded()
  const low = await place(page)
  assert.ok((await table.boundingBox())!.y > 80)
  await next.click()
  await page.waitForURL(/[?&]page=2/)
  await at(page, low, 'the next rows of a short table')
  p.clean()
})
