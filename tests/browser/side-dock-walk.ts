// Beside the open bar every page looks exactly as it does in a window of its own of that width:
// no rule of a page may know the width of the whole window. A page that breaks this fails here
// with the first parts that stand elsewhere.
import assert from 'node:assert/strict'
import type { Page, Request } from 'playwright'
import { settle } from './head-measure.ts'
import { everyPage, furnished, type Template } from './head-pages.ts'
import { topProblems } from './side-dock-top.ts'

const navigation = { whole: 246, folded: 60 }
const height = 940
// The navigation folds at each of them, and the bar stands beside the page.
const widths = [1280, 1440, 1920] as const

// Every part of the page with its box, from the corner of the page.
const drawn = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector('main')
    if (!main) return []
    const origin = main.getBoundingClientRect()
    const parts: { name: string; box: number[] }[] = []
    for (const part of main.querySelectorAll('*')) {
      if (part.closest('dialog, [popover], .sr, svg *, canvas, .hint')) continue
      const box = part.getBoundingClientRect()
      if (!box.width || !box.height || getComputedStyle(part).position === 'fixed') continue
      parts.push({
        name: part.tagName.toLowerCase() + [...part.classList].map((name) => '.' + name).join(''),
        box: [box.left - origin.left, box.top - origin.top, box.width, box.height].map(Math.round),
      })
    }
    const over = main.scrollWidth - main.clientWidth
    return [{ name: 'main', box: [over, 0, main.clientWidth, 0] }, ...parts]
  })

// Half of the pages a file: together they take longer than one file may stay silent.
export async function besideTheBar(half: 0 | 1) {
  await using p = await furnished()
  const { page: first, context, site, home, address, clean } = p
  await first.goto(site.origin + home)
  await first.getByRole('combobox', { name: 'Suchen', exact: true }).fill('rosen')
  await first.getByRole('option', { name: 'Alle Treffer ansehen' }).click()
  await first.locator('.dock').waitFor()
  const stored = await first.evaluate(() =>
    (Object.entries(sessionStorage) as [string, string][]).filter(([key]) => key.startsWith('cf.dock.')),
  )
  assert.equal(stored.length, 1)
  const [key, shown] = stored[0]!
  const problems: string[] = []
  // Each tab has a bar of its own, so a few of them share the addresses.
  const walk = async (page: Page, templates: Template[]) => {
    const open = new Set<Request>()
    page.on('request', (request) => {
      if (request.resourceType() === 'fetch' && !request.url().endsWith('/events')) open.add(request)
    })
    for (const end of ['requestfinished', 'requestfailed'] as const)
      page.on(end as 'requestfinished', (request) => open.delete(request))
    await page.goto(site.origin + home)
    // No row and no button is hovered.
    await page.mouse.move(0, 0)
    // The page at every width, with the bar or without it, each time as it loads.
    const at = async (template: Template, sizes: readonly number[], bar: boolean) => {
      await page.evaluate(
        ([key, value]) => (value ? sessionStorage.setItem(key, value) : sessionStorage.removeItem(key)),
        [key, bar ? shown : ''] as const,
      )
      const found = []
      await page.setViewportSize({ width: sizes[0]!, height })
      await page.goto(site.origin + address(template), { waitUntil: 'domcontentloaded' })
      await settle(page)
      // What arrives after the page itself, such as a tool of the head. The stream never ends.
      for (let quiet = 0; quiet < 5; quiet = open.size ? 0 : quiet + 1) await page.waitForTimeout(50)
      for (const width of sizes) {
        await page.setViewportSize({ width, height })
        await settle(page)
        found.push({ width, parts: await drawn(page) })
        if (bar)
          for (const problem of await topProblems(page))
            problems.push(`${template} ${width}, ${problem}`)
      }
      return found
    }
    for (const template of templates) {
      const beside = await at(template, widths, true)
      const { width } = (await page.locator('.dock').boundingBox())!
      const own = await at(
        template,
        widths.map((window) => window - navigation.folded - width + navigation.whole),
        false,
      )
      for (const [i, { width, parts }] of beside.entries()) {
        const name = `${template} ${width}`
        const other = own[i]!.parts
        if (parts.length !== other.length)
          problems.push(`${name}: ${parts.length} parts beside the bar, ${other.length} alone`)
        const moved = parts.flatMap((part, n) => {
          const single = other[n]
          const same =
            !single ||
            (single.name === part.name &&
              single.box.every((at, side) => Math.abs(at - part.box[side]!) <= 1))
          return same ? [] : [{ part, single }]
        })
        for (const { part, single } of moved.slice(0, 3))
          problems.push(
            `${name}: ${part.name.slice(0, 90)} at ${part.box.join()}, alone ${single.name === part.name ? '' : single.name.slice(0, 90) + ' '}${single.box.join()}`,
          )
      }
    }
  }
  const pages = everyPage.filter((_, n) => n % 2 === half)
  const tabs = [first, await context.newPage(), await context.newPage()]
  await Promise.all(
    tabs.map((page, i) =>
      walk(
        page,
        pages.filter((_, n) => n % 3 === i),
      ),
    ),
  )
  assert.equal(problems.length, 0, '\n' + problems.toSorted().join('\n'))
  clean()
}
