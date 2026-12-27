import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { countAnswers } from '@crawlfoundry/core'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'

// One rule for the head of every area: from tab to tab the title keeps its words and its place,
// the tabs keep theirs, and a button that more than one tab has never moves. What only some
// tabs need stands where nothing else has to give way.
const widths = [1440, 1280] as const
// Without the side bar the tabs have a row of their own right below the title.
const small = [768, 390] as const

interface Head {
  title: string
  tabs: string[]
  // Left, top and width of what must stand still.
  places: Record<string, readonly number[]>
  // Left and top of every button by its name.
  buttons: Record<string, readonly number[]>
}
const head = (page: Page) =>
  page.locator('main .page-bar:visible').evaluate((bar): Head => {
    const place = (part: Element | null) => {
      const box = part?.getBoundingClientRect()
      return box ? [box.left, box.top, box.width].map(Math.round) : []
    }
    const title = bar.querySelector(':scope > h1')
    const row = [...bar.querySelectorAll(':scope > .tabs > .btn')]
    const words = document.createRange()
    if (title) words.selectNodeContents(title)
    const whole =
      !!title &&
      getComputedStyle(title).position !== 'absolute' &&
      words.getBoundingClientRect().width <= title.getBoundingClientRect().width + 1
    const named = [...bar.querySelectorAll('.page-actions :is(.btn, select)')].flatMap((part) => {
      const [left = 0, top = 0, width = 0] = place(part)
      if (!width || getComputedStyle(part).visibility === 'hidden' || part.closest('dialog')) return []
      // A press may change the look of a button and a count its text, its name stays.
      const name = part.getAttribute('aria-label') ?? part.textContent.trim()
      return [[name, [left, top]] as const]
    })
    return {
      title: whole ? title.textContent : 'cut: ' + (title?.textContent ?? ''),
      tabs: row
        .filter((tab) => !tab.matches('.tabs-over, .tabs-more'))
        .map((tab) => (tab.firstChild?.nodeName === '#text' ? tab.firstChild : tab).textContent ?? ''),
      places: {
        title: place(title),
        'first tab': place(row[0] ?? null).slice(0, 2),
        head: place(bar.closest('.page-head')),
      },
      buttons: Object.fromEntries(named),
    }
  })

// What differs between two tabs of one area.
function moved(before: Head, now: Head) {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
  const found: string[] = []
  if (before.title !== now.title) found.push(`title "${before.title}" became "${now.title}"`)
  if (!same(before.tabs, now.tabs)) found.push(`tabs ${before.tabs.join()} became ${now.tabs.join()}`)
  for (const parts of ['places', 'buttons'] as const)
    for (const [name, at] of Object.entries(now[parts])) {
      const was = before[parts][name]
      if (was && !same(was, at)) found.push(`"${name}" moved from ${was.join()} to ${at.join()}`)
    }
  return found
}

// The data of a tab may bring its buttons later, so the head counts once it stays as it is.
const settle = async (page: Page) => {
  await page.waitForLoadState('networkidle')
  for (let last = '', same = 0, turns = 0; same < 3; turns++) {
    assert.ok(turns < 150, 'never at rest: ' + page.url())
    await page.waitForTimeout(100)
    const now = (await page.locator('main .loading:visible, main [aria-busy="true"]').count())
      ? ''
      : await page.locator('main').evaluate((main) => {
          const parts = [...main.querySelectorAll('.page-head *')]
          return 'at ' + parts.map((part) => JSON.stringify(part.getBoundingClientRect())).join()
        })
    same = now === last && now ? same + 1 : 0
    last = now
  }
}
const frames = (page: Page, count: number) =>
  page.evaluate(async (left) => {
    while (left--) await new Promise(requestAnimationFrame)
  }, count)
// Every area of the open website and of the organization.
async function areasOf(page: Page) {
  await page.locator('aside a[href*="/w/"]').first().click()
  await page.locator('main .page-bar').waitFor()
  const base = new URL(page.url()).pathname
  const listed = await page
    .locator('aside a[href]')
    .evaluateAll((links) => links.map((link) => link.getAttribute('href') ?? ''))
  return [...new Set([...listed, '/account', '/admin', base + '/audit/schedule', base + '/ai/prompts'])]
}

await test('title, tabs and shared buttons of every area stand still from tab to tab', async () => {
  await using p = await product()
  const { page, site } = p
  const settled = () => settle(page)
  const areas = await areasOf(page)
  const problems: string[] = []
  const checked: string[] = []
  for (const area of areas) {
    await page.goto(site.origin + area)
    const row = page.locator('main .page-bar > .tabs > .btn:not(.tabs-over, .tabs-more)')
    // Wide enough for every tab, so each can be opened in the row.
    await page.setViewportSize({ width: 2200, height: 900 })
    await settled()
    const count = await row.count()
    if (count < 2) continue
    checked.push(area)
    // Every tab is compared with all before it, because two of them may share a button.
    const seen = new Map<number, { name: string; head: Head }[]>()
    for (let i = 0; i < count; i++) {
      const name = (await row.nth(i).textContent()) ?? ''
      await row.nth(i).click()
      await settled()
      for (const width of widths) {
        await page.setViewportSize({ width, height: 900 })
        await settled()
        const now = await head(page)
        const before = seen.get(width) ?? []
        for (const other of before)
          problems.push(
            ...moved(other.head, now).map(
              (what) => `${area} ${width}: ${other.name} > ${name}: ${what}`,
            ),
          )
        seen.set(width, [...before, { name, head: now }])
        if (now.title.startsWith('cut')) problems.push(`${area} ${width}: ${name}: ${now.title}`)
      }
      await page.setViewportSize({ width: 2200, height: 900 })
      await settled()
    }
  }
  // Fewer areas would mean that the test no longer finds the tabs.
  assert.ok(checked.length >= 12, checked.join(' '))
  assert.deepEqual([...new Set(problems)], [])
  p.clean()
})

await test('on small screens title and tabs stand still, whatever the head holds', async () => {
  await using p = await product()
  const { page, site } = p
  const areas = await areasOf(page)
  const problems = new Set<string>()
  const lines = () =>
    page.locator('main .page-bar:visible').evaluate((bar) => {
      const box = (part: Element | null) => part?.getBoundingClientRect() ?? new DOMRect()
      const [title, tabs] = [
        box(bar.querySelector(':scope > h1')),
        box(bar.querySelector(':scope > .tabs')),
      ]
      const parts = [...bar.querySelectorAll('.page-actions :is(.btn, select)')]
        .filter((part) => getComputedStyle(part).visibility !== 'hidden' && !part.closest('dialog'))
        .map((part) => ({ name: part.getAttribute('aria-label') ?? part.textContent, at: box(part) }))
        .filter(({ at }) => at.width)
      return {
        places: [title.left, title.top, tabs.left, tabs.top].map(Math.round).join(),
        gap: Math.round(tabs.top - title.top),
        names: parts.map(({ name }) => name),
        // Beside the title or below the tabs, never between them and never out of the window.
        wrong: parts
          .filter(({ at }) => {
            const beside = at.top >= title.top && at.bottom <= tabs.top
            return (!beside && at.top < tabs.bottom) || at.left < 0 || at.right > innerWidth
          })
          .map(({ name }) => name),
      }
    })
  const seen = new Map<string, { name: string; places: string }>()
  // Every tab of one area on both screens. The answer names the buttons of every tab.
  const visit = async (area: string, state: string) => {
    const names = new Set<string>()
    await page.setViewportSize({ width: 2200, height: 900 })
    await page.goto(site.origin + area)
    await settle(page)
    const row = page.locator('main .page-bar > .tabs > .btn:not(.tabs-over, .tabs-more)')
    const count = await row.count()
    for (let i = 0; count > 1 && i < count; i++) {
      await page.setViewportSize({ width: 2200, height: 900 })
      const tab = (await row.nth(i).textContent()) ?? ''
      await row.nth(i).click()
      for (const width of small) {
        await page.setViewportSize({ width, height: 900 })
        // The data is there after the first width, the second only needs a new layout.
        if (width === small[0]) await settle(page)
        else await frames(page, 6)
        const now = await lines()
        const name = `${area} ${state} ${tab} ${width}`
        const before = seen.get(area + width) ?? { name, places: now.places }
        seen.set(area + width, before)
        for (const button of now.names) names.add(tab + ': ' + button)
        if (before.places !== now.places)
          problems.add(`${before.name} ${before.places} > ${name} ${now.places}`)
        if (now.gap !== 48) problems.add(`${name}: ${now.gap} px from title to tabs`)
        if (now.wrong.length) problems.add(`${name}: ${now.wrong.join()}`)
      }
    }
    return [...names].sort().join()
  }
  const buttons = new Map<string, string>()
  for (const area of areas) buttons.set(area, await visit(area, 'empty'))
  assert.ok(seen.size >= 12 * small.length, [...seen.keys()].join(' '))

  // The first data of an area brings more buttons, and still nothing moves.
  const owner = await featureClient(site, 'owner')
  const save = async (title: string, body: unknown) => {
    const id = randomUUID()
    await ok(await owner.call('documents/save', { id, title, body, maximumCents: 0, version: null }))
    return id
  }
  const text = 'Wo gibt es Rosen?'
  const question = { kind: 'prompt', text, market: 'DE', language: 'de', brand: 'Garten', tracked: true }
  await save('Alpha', {
    ...{ kind: 'answer', prompt: await save(text, question), model: 'Alpha' },
    ...{ observedAt: Date.now() - 86_400_000, response: 'Garten verkauft Rosen.' },
    ...{ citations: ['https://garten.example/rosen'], sources: [], followUps: [] },
  })
  await countAnswers(site.db, new AbortController().signal)
  await save('Rosen', {
    ...{ kind: 'note', category: 'offer', chamber: 'client', origin: null, tags: [] },
    ...{ content: 'Der Garten verkauft Rosen.', reviewed: true },
  })
  for (const end of ['/ai/tracking', '/knowledge']) {
    const area = areas.find((path) => path.endsWith(end))
    assert.ok(area, end)
    assert.notEqual(await visit(area, 'filled'), buttons.get(area), 'the same buttons in ' + area)
  }
  assert.deepEqual([...problems], [])
  p.clean()
})
