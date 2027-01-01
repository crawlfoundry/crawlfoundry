// What a research is called and how the two cards of the start page line up: a research with
// several long keywords, the filter of the Search Console card, the title of the open research and
// the same list under AI visibility.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Locator } from 'playwright'
import { pictures } from './browser.ts'
import { verifyLayout, accessibility } from './checks.ts'
import { discovery, longSeeds } from './keyword-discovery-fixture.ts'
import { product } from './product.ts'

const box = async (part: Locator) => {
  const found = await part.boundingBox()
  assert.ok(found)
  return found
}

await test('earlier research: short names, whole dates and two cards on one line', async () => {
  await using p = await product()
  const { page, context, site, dialog } = p
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  assert.ok(release)
  const fake = discovery(site.fixture.a, release)
  await context.route('**/api/v1/workspaces/*/keyword-discovery/**', fake.handle)
  const area = site.origin + '/o/studio-nord/w/garten-example'
  const main = page.getByRole('main')
  const earlier = main.locator('.kd-earlier')
  const fromConsole = main.locator('.kd-console')
  const consoleRows = fromConsole.locator('tbody tr')
  const shot = async (name: string) => {
    if (!pictures) return
    for (const look of ['dark', 'light']) {
      await page.evaluate((next) => (document.documentElement.dataset.theme = next), look)
      await page.screenshot({
        path: `.agent-work/staging/browser/recherchen-${name}-${look}.png`,
        fullPage: true,
        animations: 'disabled',
      })
    }
  }

  // The filter stands in the head of its card, beside the title and never above the table.
  const untracked = fromConsole
    .locator('.panel-title')
    .getByRole('checkbox', { name: 'Noch nicht beobachtet' })
  const headed = async (label: string) => {
    const title = await box(fromConsole.getByRole('heading', { name: 'Aus der Search Console' }))
    const filter = await box(untracked.locator('..'))
    const head = await box(fromConsole.locator('.panel-title'))
    const other = await box(earlier.locator('.panel-title'))
    assert.ok(filter.x >= title.x + title.width, label + ': the filter stands beside the title')
    assert.ok(filter.x + filter.width <= head.x + head.width - 12, label + ': it keeps its margin')
    assert.equal(Math.round(head.height), Math.round(other.height), label + ': heads share a height')
  }
  await page.goto(area + '/keywords')
  await consoleRows.nth(9).waitFor()
  await headed('no research yet')
  await shot('leer-1440')
  await untracked.check()
  await fromConsole.getByText('1 bis 10 von 12').waitFor()
  assert.equal(await consoleRows.first().locator('bdi').innerText(), 'lastenrad rechner 1')
  // Every query is tracked already: the filter stays in the head of the empty card.
  fake.limit.allTracked = true
  await page.reload()
  await consoleRows.first().waitFor()
  await untracked.check()
  await consoleRows.first().waitFor({ state: 'detached' })
  await headed('all tracked')
  assert.equal(
    Math.round((await box(earlier)).height),
    Math.round((await box(fromConsole)).height),
    'the empty card keeps the height of the other one',
  )
  await shot('beobachtet-1440')
  fake.limit.allTracked = false

  await main.getByRole('combobox', { name: 'Suchbegriff' }).fill('e-bike leasing')
  await page.keyboard.press('Enter')
  await page.waitForURL((url) => url.pathname.endsWith('/keywords/r/7'))
  await page.goto(area + '/keywords')

  // A research is called by its first keyword and how many follow. Only the keyword shortens.
  const rows = earlier.locator('.kd-run-list li')
  const runOf = (number: number) =>
    rows.filter({ has: page.getByRole('button', { name: `Recherche #${number} bearbeiten` }) })
  const several = runOf(29)
  const called = async (label: string) => {
    const cut = await rows.evaluateAll((all) =>
      all.flatMap((row) =>
        [...row.querySelectorAll<HTMLElement>('strong, .run-title, .run-more, .sub, .kd-run-count')]
          .filter((part) => part.scrollWidth > part.clientWidth + 1)
          .map((part) => part.className + ' ' + part.textContent),
      ),
    )
    assert.deepEqual(cut, [], label + ': cut off')
    const more = several.locator('.run-more')
    assert.equal((await more.innerText()).trim(), '+ 5 weitere')
    const [number, name] = [await box(more), await box(several.locator('strong'))]
    assert.ok(number.x + number.width <= name.x + name.width + 1, label + ': the number is in sight')
  }
  // Both table heads and their first rows lie on one line.
  const lines = async (label: string) => {
    const [left, right] = [
      await box(earlier.locator('.kd-run-head')),
      await box(fromConsole.locator('thead')),
    ]
    assert.ok(Math.abs(left.y - right.y) <= 1, label + ': table heads start level')
    assert.ok(Math.abs(left.height - right.height) <= 1, label + ': table heads share a height')
    const [run, query] = [await box(rows.first()), await box(consoleRows.first())]
    assert.ok(Math.abs(run.y - query.y) <= 1, label + ': rows start level')
  }
  await several.waitFor()
  await consoleRows.first().waitFor()
  assert.equal(await several.locator('.run-title').getAttribute('title'), longSeeds.join(', '))
  const spoken = await several.getByRole('link').innerText()
  for (const keyword of longSeeds) assert.ok(spoken.includes(keyword), keyword)
  // The second line is the time. A country shows only where it is not the one of the website.
  const second = (number: number) => runOf(number).locator('.sub')
  assert.match(await second(29).innerText(), /^\d{2}\.\d{2}\.\d{4}, \d{2}:\d{2}$/)
  assert.match(await second(28).innerText(), /^\d{2}\.\d{2}\.\d{4}, \d{2}:\d{2} · Österreich$/)
  assert.equal(await second(29).getAttribute('title'), '#29 · Deutschland · Deutsch')
  for (const width of [1920, 1440, 1280, 1100, 1024, 768, 375]) {
    await page.setViewportSize({ width, height: 940 })
    await shot('liste-' + width)
    await verifyLayout(page, 'runs ' + width)
    await called('runs ' + width)
    if (width !== 375) await headed('runs ' + width)
    if (width > 1024) await lines('runs ' + width)
  }
  await accessibility(page)
  await page.setViewportSize({ width: 1440, height: 940 })
  // Without a name the field shows what the research is called now.
  await several.getByRole('button', { name: /bearbeiten/ }).click()
  assert.equal(
    await dialog.getByRole('textbox', { name: 'Name' }).getAttribute('placeholder'),
    longSeeds[0]! + ' + 5 weitere',
  )
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })

  // The title of an open research follows the same rule and keeps the number on a phone.
  fake.limit.seeds = longSeeds
  await page.goto(area + '/keywords/r/7?results=keywords')
  const title = page.getByRole('heading', { level: 1 })
  const more = title.locator('.run-more')
  await more.waitFor()
  await main.locator('.kd-table tbody tr').first().waitFor()
  // Where the keywords come from stands here, not in the list.
  await main.locator('.kd-table .kd-sources').first().waitFor()
  for (const width of [1440, 1024, 375]) {
    await page.setViewportSize({ width, height: 940 })
    await verifyLayout(page, 'open research ' + width)
    const [number, head] = [await box(more), await box(title)]
    assert.ok(number.x + number.width <= head.x + head.width + 1, 'the title names the others: ' + width)
    await shot('offen-' + width)
  }
  await page.setViewportSize({ width: 1440, height: 940 })

  // The questions of AI visibility list the same runs.
  await page.goto(area + '/ai/prompts/find')
  await earlier.getByRole('heading', { name: 'Frühere Suchen' }).waitFor()
  for (const width of [1440, 1024, 375]) {
    await page.setViewportSize({ width, height: 940 })
    await verifyLayout(page, 'earlier questions ' + width)
    await called('earlier questions ' + width)
    await shot('fragen-' + width)
  }
})
