// Switching areas and tabs never moves the frame: the main column and the page head
// keep their left edge, top and width on short and long pages alike, and the head
// never gives way to a loading line, neither while a screen's code nor while its data
// arrives. A screen whose code had not arrived used to swap the whole page for React's
// fallback for at least 300 ms, and pages that waited for their first data showed a
// bare loading line, so the head vanished, the page collapsed and the scroll bar blinked.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Locator } from 'playwright'
import { local } from '../../tools/local.ts'
import { launch } from './browser.ts'
import { serveBundle } from './bundle.ts'

type Frame = { t: number; path: string; title: string; head: string; main: string; scrolls: boolean }
declare global {
  interface Window {
    pageShift: { frames: Frame[]; still: number; content: string }
  }
}

await test('area and tab switches keep the main column and the page head in place', async () => {
  await using site = await local({ web: true, worker: false })
  // Real scroll bars, so a page that starts or stops scrolling could move the column.
  const browser = await launch({
    ignoreDefaultArgs: ['--hide-scrollbars'],
    args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  })
  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      serviceWorkers: 'block',
      // Motion counts here, the default of launch() would hide it.
      reducedMotion: 'no-preference',
    })
    await context.route(
      (url) => url.origin !== site.origin && !['blob:', 'data:'].includes(url.protocol),
      (route) => route.abort('blockedbyclient'),
    )
    await serveBundle(context, site.origin)
    // Every workspace and organization answer takes a moment, as over a real network,
    // so each page passes through its loading state.
    await context.route(
      (url) =>
        url.origin === site.origin && /^\/api\/v1\/(workspaces|organizations)\//.test(url.pathname),
      async (route) => {
        await new Promise((done) => setTimeout(done, 150))
        await route.fallback()
      },
    )
    const page = await context.newPage()
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(20_000)
    await page.goto(site.origin)
    await page.getByRole('button', { name: 'Demo öffnen', exact: true }).click()
    await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor()
    await page.locator('aside a[href*="/w/"]').first().click()
    await page.locator('main .page-bar').waitFor()
    // Every painted frame: head and main box, and whether the page scrolls.
    await page.evaluate(() => {
      window.pageShift = { frames: [], still: 0, content: '' }
      const w = window.pageShift
      // A screen hidden behind a fallback keeps its head, but without a box.
      const box = (element: Element | null) => {
        const b = element?.getBoundingClientRect()
        return b?.width ? [b.x, b.y, b.width].map(Math.round).join(',') : ''
      }
      // Where the title starts and the line it stands on, with and without places before it.
      const title = () => {
        const [trail, h1] = ['.top .trail', '.top .trail h1'].map((name) =>
          document.querySelector(name)?.getBoundingClientRect(),
        )
        return trail && h1?.width ? [trail.x, (h1.top + h1.bottom) / 2].map(Math.round).join(',') : ''
      }
      const tick = (t: number) => {
        const root = document.documentElement
        const frame = {
          t,
          path: location.pathname,
          title: title(),
          head: box(document.querySelector('main .page-bar')),
          main: box(document.querySelector('main')),
          scrolls: root.scrollHeight > root.clientHeight,
        }
        // Settled once the content, not only the frame, stopped changing.
        const content = [frame.head, frame.main, root.scrollHeight, location.href].join(' ')
        w.still = content === w.content ? w.still + 1 : 0
        w.content = content
        w.frames.push(frame)
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    const settle = () =>
      page.waitForFunction(
        () => window.pageShift.still >= 12 && !document.querySelector('main .loading'),
      )
    const open = async (link: Locator) => {
      const before = page.url()
      await link.click()
      await page.waitForURL((url) => url.href !== before, { waitUntil: 'commit' })
      await settle()
    }
    const area = (name: string) =>
      open(page.locator('aside').getByRole('link', { name, exact: true }).first())
    const tab = (name: string) => {
      const head = page.locator('main .page-bar')
      const role = { name, exact: true }
      return open(head.getByRole('link', role).or(head.getByRole('button', role)).first())
    }
    const tour = async () => {
      // Long and short pages alternate, areas and tabs mixed.
      for (const name of ['Site Audit', 'Übersicht', 'Action Center']) await area(name)
      for (const name of ['Agenten', 'Wirkung', 'Läufe']) await tab(name)
      for (const name of [
        'Backlinks',
        'Domain-Übersicht',
        'Einstellungen',
        'Rankings',
        'Wettbewerbsanalyse',
        'Keyword-Datenbank',
        'Content',
        'Wissen',
        'Übersicht',
        'Dashboard',
        'Alle Aufträge',
      ])
        await area(name)
      // This link also names its organization below the label and opens the team.
      await open(page.locator('aside').getByRole('link', { name: 'Team und Guthaben' }))
      for (const name of ['Guthaben', 'Team']) await tab(name)
    }
    const check = async (size: string) => {
      const frames = await page.evaluate(() => window.pageShift.frames.splice(0))
      assert.ok(frames.length > 60, size + ' sampled too few frames')
      // The scroll bar came and went, so the steady column below is meaningful.
      assert.deepEqual(new Set(frames.map((f) => f.scrolls)), new Set([true, false]), size)
      assert.equal(new Set(frames.map((f) => f.main)).size, 1, size)
      assert.equal(new Set(frames.filter((f) => f.head).map((f) => f.head)).size, 1, size)
      // The title and the row below it stand in every frame, while code and data arrive alike.
      // The settings have no tools and so no row.
      assert.equal(new Set(frames.map((f) => f.title)).size, 1, size)
      const headless = frames
        .filter((f) => !f.title || (!f.head && !f.path.includes('/settings')))
        .map((f) => f.path)
      assert.deepEqual([...new Set(headless)], [], size + ' frames without the page head')
    }
    await tour()
    await check('1440')
    await page.setViewportSize({ width: 1280, height: 800 })
    await settle()
    await page.evaluate(() => window.pageShift.frames.splice(0))
    await tour()
    await check('1280')
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})
