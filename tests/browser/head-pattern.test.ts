// One pattern for the head of every page: the title is the last member of the path in the top
// bar, below it one row with what changes the view on the left and the tools on the right. This
// test opens every address of the app. A page that builds a head of its own fails here.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { measured, settle, type Measured } from './head-measure.ts'
import { everyPage, furnished } from './head-pages.ts'

declare global {
  interface Window {
    // Every place the head stood at while a tool answered.
    headPlaces: Set<string>
  }
}

const widths = [1440, 1280, 390] as const
// Icons and controls have one height, that of a finger on a phone.
const size = (width: number) => (width === 390 ? 40 : 36)

// What the head of one page breaks. The places every page shares are compared by the caller.
function broken(now: Measured, width: number) {
  const found: string[] = []
  const rule = (kept: boolean, what: string) => kept || found.push(what)
  rule(now.titles.length === 1 && !!now.titles[0] && now.inBar, 'titles: ' + now.titles.join(' + '))
  rule(!now.cut, 'the title is cut without a hint')
  rule(!now.halfCrumbs.length, 'half a place in the path: ' + now.halfCrumbs.join())
  rule(now.over <= 0, `${now.over} px wider than the window`)
  const { row, tools, edge } = now
  if (!row || !edge) return found
  // No gap at either end.
  rule(now.lead === edge.left, `the row starts at ${now.lead}, the content at ${edge.left}`)
  const last = tools.at(-1)
  // On a phone the first control stands on the left and the others on the right.
  const phone = width === 390
  let wide = 0
  rule(
    !last || last.right === edge.right || (phone && tools.length === 1 && last.left === edge.left),
    `the tools end at ${last?.right}, not ${edge.right}`,
  )
  const order = ['values', 'tools', 'more', 'main']
  rule(
    tools.every(({ part }, i) => order.indexOf(part) >= order.indexOf(tools[i - 1]?.part ?? part)),
    'order: ' + tools.map(({ part }) => part).join(),
  )
  for (const [i, tool] of tools.entries()) {
    const { left, right, top, bottom, name, part } = tool
    rule(bottom - top === size(width), `"${name}" is ${bottom - top} px high`)
    rule(top === tools[0]?.top, `"${name}" stands at another height`)
    rule(top >= row.top && bottom <= row.bottom, `"${name}" leaves the row`)
    if (tool.button && !tool.text && part !== 'main')
      rule(right - left >= size(width) && tool.framed, `"${name}" has another size or no frame`)
    if (part === 'tools') rule(!tool.text, `"${name}" shows words beside the main button`)
    const before = tools[i - 1]
    const gap = before ? left - before.right : 0
    // A free place of another tab lies only before the first tool.
    if (before)
      rule(
        gap >= 0 && (gap <= 8 || (phone && !wide++)),
        `${gap} px between "${before.name}" and "${name}"`,
      )
  }
  rule(tools.filter(({ part }) => part === 'main').length <= 1, 'more than one main button')
  return found
}

await test('the head of every page follows one pattern', async (suite) => {
  await using p = await furnished()
  const { page, site, address, clean } = p
  const problems: string[] = []
  // Where the title, the row and the content start, and the first page that said so.
  const places = new Map<string, { from: string; value: string }>()
  const shared = (from: string, what: string, value: unknown) => {
    const known = places.get(what) ?? { from, value: String(value) }
    places.set(what, known)
    if (known.value !== String(value))
      problems.push(`${from}: ${what} at ${String(value)}, ${known.from} has ${known.value}`)
  }
  // A group each, so a slow machine still says how far the walk came.
  for (let from = 0; from < everyPage.length; from += 16)
    await suite.test('from ' + everyPage[from], async () => {
      for (const template of everyPage.slice(from, from + 16)) {
        await page.setViewportSize({ width: widths[0], height: 940 })
        await page.goto(site.origin + address(template), { waitUntil: 'domcontentloaded' })
        for (const width of widths) {
          await page.setViewportSize({ width, height: 940 })
          await settle(page)
          const now = await measured(page)
          const name = `${template} ${width}`
          problems.push(...broken(now, width).map((what) => `${name}: ${what}`))
          const { row, line } = now
          // The phone shows the website below the title, where there is one.
          if (line && width !== 390) shared(name, `title line ${width}`, [line.top, line.bottom])
          // The first page of all has no way back.
          const root = !now.back && !now.crumbs.length
          shared(name, `path ${width}${root ? ' without a way back' : ''}`, now.path)
          if (row) shared(name, `row ${width}`, row.top)
          // On a phone the tools stand below the tabs, so the row has one or two lines.
          const lines = row ? Math.round((row.bottom - row.top) / 44) : 0
          if (row) shared(name, `height ${width} ${lines}`, row.bottom - row.top)
          shared(name, `content ${width} ${lines}`, now.start)
        }
      }
    })
  assert.deepEqual(problems, [])
  clean()
})

// The tabs, the period, the icons and the path each look for their room again when another one
// changed. Two that never agree would end in an empty page.
await test('a head finds its shape at every width and keeps it', async () => {
  await using p = await furnished()
  const { page, site, address, clean } = p
  const site1 = '/o/$org/w/$ws'
  const restless: string[] = []
  for (const template of [
    '/',
    `${site1}/overview/$tab`,
    `${site1}/audit`,
    `${site1}/actions`,
    `${site1}/keywords/library`,
    `${site1}/keywords/k/$phrase`,
    `${site1}/rankings`,
    `${site1}/backlinks`,
    `${site1}/content/page/$page`,
    `${site1}/domain`,
  ] as const) {
    await page.setViewportSize({ width: 1440, height: 940 })
    await page.goto(site.origin + address(template), { waitUntil: 'domcontentloaded' })
    await settle(page)
    for (let width = 1420; width >= 340; width -= 40) {
      await page.setViewportSize({ width, height: 940 })
      const changes = await page.evaluate(async () => {
        const rest = (time: number) => new Promise((done) => setTimeout(done, time))
        await rest(80)
        let count = 0
        const watch = new MutationObserver((all) => (count += all.length))
        for (const part of document.querySelectorAll('.trail, .page-head'))
          watch.observe(part, { childList: true, subtree: true })
        await rest(60)
        watch.disconnect()
        return document.querySelector('h1') ? count : -1
      })
      if (changes) restless.push(`${template} ${width}: ${changes < 0 ? 'empty page' : changes}`)
      if (changes < 0) break
    }
  }
  assert.deepEqual(restless, [])
  clean()
})

await test('a tool answers in its button and nothing moves', async () => {
  await using p = await furnished()
  const { page, context, site, address, clean } = p
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: site.origin })
  await page.goto(site.origin + address('/o/$org/w/$ws/audit/page/$page'))
  const button = page.getByRole('button', { name: 'Für Agent kopieren', exact: true })
  await button.waitFor()
  for (const width of [1440, 1280]) {
    await page.setViewportSize({ width, height: 940 })
    await page.locator('.btn[data-answer]').waitFor({ state: 'detached' })
    await settle(page)
    const icon = () => button.locator('svg').first().getAttribute('class')
    const [before, usual] = [await measured(page), await icon()]
    // Every frame counts: a jump for a moment is a jump.
    await page.evaluate(() => {
      const seen = (window.headPlaces = new Set<string>())
      const look = () => {
        const parts = [...document.querySelectorAll('.page-actions .btn, .page-bar, .page-head + *')]
        const at = parts.map((part) => {
          const { left, top, width } = part.getBoundingClientRect()
          return [left, top, width].map(Math.round).join()
        })
        seen.add(at.join(' '))
        requestAnimationFrame(look)
      }
      look()
    })
    await button.click()
    const answer = page.locator('.page-actions .btn[data-answer]')
    await answer.waitFor()
    assert.notEqual(await icon(), usual)
    const words = await page.locator('.page-actions [role=status]').filter({ hasText: /./ }).innerText()
    assert.equal(words, 'Kopiert')
    assert.equal(await answer.getByRole('tooltip').textContent(), words)
    // The name of the button stays, only for a moment it shows what came of the click.
    assert.equal(await answer.getAttribute('aria-label'), 'Für Agent kopieren')
    const during = await measured(page)
    assert.deepEqual(during.tools, before.tools)
    assert.equal(during.start, before.start)
    await answer.waitFor({ state: 'detached' })
    assert.equal(await icon(), usual)
    const seen = await page.evaluate(() => [...window.headPlaces])
    assert.equal(seen.length, 1, seen.join('\n'))
  }
  clean()
})
