// While a page loads, its answers arrive one after the other and prices come last. The controls of
// the page head stand in their place from the first frame they are seen in. How the button for
// measuring behaves in every state: tests/browser/rankings-head.test.ts.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { furnished } from './head-pages.ts'

declare global {
  interface Window {
    headStands: Record<string, string[]>
  }
}

const areas = {
  Rankings: '/rankings',
  'Lokale Rankings': '/local',
  'KI-Sichtbarkeit': '/ai/tracking',
  'Domain-Übersicht': '/domain',
  Wettbewerber: '/competitors',
  Backlinks: '/backlinks',
  'Keyword-Datenbank': '/keywords/library',
  'Site Audit': '/audit',
  Content: '/content',
}

await test('nothing in a page head moves while its answers arrive', async () => {
  await using p = await furnished()
  const { page, site, home } = p
  await page.route('**/api/v1/workspaces/**', async (route) => {
    const late = /price|orders|quote|preview|preis/.test(new URL(route.request().url()).pathname)
    await new Promise((done) => setTimeout(done, late ? 600 : 120))
    await route.fallback().catch(() => undefined)
  })
  await page.addInitScript(() => {
    const places: Record<string, string[]> = {}
    window.headStands = places
    const ids = new WeakMap<Element, string>()
    let next = 0
    const tick = () => {
      if (document.fonts.status === 'loaded')
        for (const part of document.querySelectorAll('main .page-bar :is(.btn, .segment, select)')) {
          const { x, y, width, height } = part.getBoundingClientRect()
          if (
            !width ||
            part.closest('dialog, [popover], .tabs') ||
            !part.checkVisibility({ visibilityProperty: true })
          )
            continue
          const id =
            ids.get(part) ??
            ++next +
              ' ' +
              (part.getAttribute('data-label') ?? part.getAttribute('aria-label') ?? part.textContent)
          ids.set(part, id)
          const place = [x, y + scrollY, width, height].map(Math.round).join(' ')
          const known = (places[id] ??= [])
          if (!known.includes(place)) known.push(place)
        }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  const moved: Record<string, unknown> = {}
  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: 900 })
    for (const [name, path] of Object.entries(areas)) {
      await page.goto(site.origin + home + path)
      await page.locator('main .page-bar').waitFor()
      await page.waitForLoadState('networkidle')
      await page.waitForTimeout(400)
      const places = await page.evaluate(() => window.headStands)
      assert.ok(Object.keys(places).length > 0, name + ' has no controls')
      const wrong = Object.entries(places).filter(([, found]) => found.length > 1)
      if (wrong.length) moved[name + ' ' + width] = Object.fromEntries(wrong)
    }
  }
  assert.deepEqual(moved, {})
})
