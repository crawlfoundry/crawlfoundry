// Beside the open bar the title of a page is the last thing in the top bar that gets shorter:
// first the search gives its room, then its keys, then the sign of the sample.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { settle } from './head-measure.ts'
import { everyPage, furnished } from './head-pages.ts'
import { topNow, topProblems } from './side-dock-top.ts'

await test('the title of a page is the last to get shorter', async () => {
  await using p = await furnished()
  const { page: first, context, site, home, address, clean } = p
  await first.goto(site.origin + home)
  await first.getByRole('combobox', { name: 'Suchen', exact: true }).fill('rosen')
  await first.getByRole('option', { name: 'Alle Treffer ansehen' }).click()
  await first.locator('.dock').waitFor()
  const [key, shown] = await first.evaluate(() =>
    (Object.entries(sessionStorage) as [string, string][]).find(([key]) => key.startsWith('cf.dock.'))!,
  )
  // The longer words of the other language are checked by side-dock-pages.test.ts.
  await first.evaluate(() => localStorage.setItem('cf.lang', 'en'))
  const problems: string[] = []
  const walk = async (page: Page, n: number) => {
    await page.goto(site.origin + home)
    await page.evaluate(([key, value]) => sessionStorage.setItem(key, value), [key, shown] as const)
    for (const template of everyPage.filter((_, i) => i % 3 === n)) {
      await page.setViewportSize({ width: 1280, height: 900 })
      await page.goto(site.origin + address(template), { waitUntil: 'domcontentloaded' })
      await settle(page)
      await page.locator('.dock').waitFor()
      for (const width of [1280, 1440]) {
        await page.setViewportSize({ width, height: 900 })
        await settle(page)
        for (const problem of await topProblems(page)) problems.push(`${template} ${width}, ${problem}`)
      }
    }
    assert.equal(await page.evaluate(() => document.documentElement.lang), 'en')
  }
  await Promise.all([first, await context.newPage(), await context.newPage()].map(walk))
  assert.equal(problems.length, 0, '\n' + problems.toSorted().join('\n'))

  // A long name takes everything and only then gets shorter. The search still works.
  await first.setViewportSize({ width: 1280, height: 900 })
  await first.goto(site.origin + home + '/rankings')
  await settle(first)
  await first.locator('.top h1').evaluate((title) => {
    title.textContent = 'Ergebnisse der Gartensaison und Ausblick auf das kommende Frühjahr im Vergleich'
  })
  await first.setViewportSize({ width: 1290, height: 900 })
  await first.waitForFunction(() => document.querySelector<HTMLElement>('.top')?.dataset.tight === '4')
  const long = await topNow(first)
  assert.deepEqual([long.cut, long.over, long.search, long.sample], [true, 0, 36, false])
  const box = first.locator('.search-box')
  assert.equal(await box.getAttribute('title'), 'Search (Ctrl K)')
  const others = () =>
    first
      .locator('.top :is(h1, .avatar, .badge)')
      .evaluateAll((all) => all.map((part) => part.getBoundingClientRect().x))
  const before = await others()
  await first.keyboard.press('Control+k')
  await first.locator('.search-list').waitFor()
  assert.equal((await box.boundingBox())!.width, 260)
  assert.deepEqual(await others(), before)
  await first.keyboard.press('Escape')
  assert.equal((await box.boundingBox())!.width, 36)
  clean()
})
