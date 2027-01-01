// One height and one place for every empty state. The frame stands directly below
// the page head on every page, to the pixel equally high, whatever the page shows
// further down. Title and action stand at the same height, and no page can set a
// size of its own. A new page with an empty state belongs into the list below.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { withComponent } from './component-page.ts'
import { product } from './product.ts'

declare global {
  interface Window {
    showState: (name: string, followed: boolean) => void
    stateNames: string[]
  }
}

const windows = [
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
  { width: 375, height: 812 },
]

// {ws} and {org} stand for the first website and its organization.
const pages = [
  '/',
  '/jobs',
  '{org}/activity',
  '{org}/funds',
  '{ws}/overview/visitors',
  '{ws}/overview/search',
  '{ws}/overview/ai',
  '{ws}/actions',
  '{ws}/actions/impact',
  '{ws}/actions/agents',
  '{ws}/domain',
  '{ws}/domain/opportunities',
  '{ws}/domain/rankings',
  '{ws}/domain/market',
  '{ws}/domain/history',
  '{ws}/keywords/library',
  '{ws}/competitors',
  '{ws}/backlinks',
  '{ws}/audit',
  '{ws}/audit/findings',
  '{ws}/audit/pages',
  '{ws}/audit/statistics',
  '{ws}/audit/data',
  '{ws}/audit/links',
  '{ws}/audit/index',
  '{ws}/audit/compare',
  '{ws}/audit/history',
  '{ws}/rankings',
  '{ws}/local',
  '{ws}/content',
  '{ws}/ai/prompts',
  '{ws}/ai/citations',
  '{ws}/ai/tracking',
  '{ws}/reports',
  '{ws}/knowledge',
]
const cards = ['{ws}/keywords', '{ws}/actions/runs']

// The height as in empty-state.css: it follows from the window alone.
const frameHeight = ({ width, height }: { width: number; height: number }) =>
  width <= 760 ? Math.min(520, Math.max(400, height * 0.5)) : Math.min(760, Math.max(440, height * 0.64))

type Frame = {
  gap: number
  // How much narrower than the page head the frame is.
  narrower: number
  height: number
  title: number
  action: number | null
  framed: boolean
}

// Reads the frame once two readings agree, so late data cannot blur the result.
async function measure(page: Page): Promise<Frame> {
  const read = () =>
    page.evaluate(() => {
      const main = document.querySelector('main')
      const state = main?.querySelector('.empty-state:not(.es-card):not(.es-running)')
      const title = state?.querySelector('.es-title')
      if (!main || !state || !title) return null
      const box = state.getBoundingClientRect()
      const middle = (e: Element) => {
        const r = e.getBoundingClientRect()
        return (r.top + r.bottom) / 2 - box.top
      }
      // A card to type into is no button, its own ones stand where it ends.
      const action = state.querySelector('.es-action:not(:has(form)) .btn, .es-ask .btn')
      return {
        gap: box.top - (main.querySelector('.page-head')?.getBoundingClientRect().bottom ?? 0),
        narrower: (main.querySelector('.page-head')?.getBoundingClientRect().width ?? 0) - box.width,
        height: box.height,
        title: middle(title),
        action: action && middle(action),
        framed: !!state.closest('.panel'),
      }
    })
  let last = ''
  for (let i = 0; i < 80; i++) {
    const frame = await read()
    const now = JSON.stringify(frame)
    if (frame && now === last) return frame
    last = now
    await page.waitForTimeout(100)
  }
  throw new Error('No settled empty state on ' + page.url())
}

await test('every empty state has the same height and place to the pixel', async () => {
  await using p = await product()
  const { page, site } = p
  const links = await page.evaluate(() =>
    [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href') ?? ''),
  )
  const ws = links.map((h) => /^\/o\/[^/]+\/w\/[^/?]+/.exec(h)?.[0]).find(Boolean)
  assert.ok(ws)
  const org = ws.slice(0, ws.indexOf('/w/'))
  const open = (tab: Page, path: string) =>
    tab.goto(site.origin + path.replace('{ws}', ws).replace('{org}', org), { waitUntil: 'commit' })

  const frames = new Map<string, Frame[]>()
  const queue = [...pages]
  const walk = async () => {
    const tab = await p.context.newPage()
    for (let path = queue.shift(); path; path = queue.shift()) {
      const sizes: Frame[] = []
      await tab.setViewportSize(windows[0]!)
      await open(tab, path)
      for (const size of windows) {
        await tab.setViewportSize(size)
        sizes.push(await measure(tab))
      }
      frames.set(path, sizes)
    }
    await tab.close()
  }
  await Promise.all([walk(), walk(), walk()])

  const wrong: string[] = []
  windows.forEach((size, i) => {
    const rule = frames.get('{ws}/overview/search')![i]!
    assert.ok(rule.action, 'the reference has an action')
    for (const [path, sizes] of frames) {
      const frame = sizes[i]!
      const check = (what: string, value: number, expected: number) => {
        if (Math.abs(value - expected) >= 0.5)
          wrong.push(`${size.width} ${path}: ${what} ${value}, expected ${expected}`)
      }
      check('height', frame.height, frameHeight(size))
      check('missing width', frame.narrower, 0)
      check('space below the head', frame.gap, 12)
      check('title', frame.title, rule.title)
      if (frame.action !== null) check('action', frame.action, rule.action)
      if (frame.framed) wrong.push(`${size.width} ${path}: stands inside a panel`)
    }
  })
  assert.deepEqual(wrong, [])

  // The second form: every card without data has the same height.
  await page.setViewportSize(windows[0]!)
  for (const path of cards) {
    await open(page, path)
    await page.locator('.es-card').first().waitFor()
    const heights = await page
      .locator('.es-card')
      .evaluateAll((all) => all.map((card) => Math.round(card.getBoundingClientRect().height)))
    assert.deepEqual(
      heights,
      heights.map(() => 168),
      path,
    )
  }
  p.clean()
})

await test('title and action stay in place in every state and when content follows', async () => {
  const css = await readFile('packages/ui/src/empty-state.css', 'utf8')
  await withComponent(
    `import { createRoot } from 'react-dom/client'
     import { flushSync } from 'react-dom'
     import { EmptyState } from '../../../packages/ui/src/empty-state.tsx'
     const base = { backdrop: null, title: 'Title' }
     const button = <button className="btn">Go</button>
     const cases = {
       start: { state: 'start', action: button },
       note: { state: 'start', action: button, note: 'One line' },
       fine: { state: 'start', action: button, fine: 'free' },
       parts: { state: 'parts', action: button, parts: [{ key: 'a', label: 'A', ready: true }] },
       running: { state: 'running', progress: { done: 1, total: 2, label: 'Half' } },
       failed: { state: 'failed', action: button, note: 'Why', reference: { text: 'R', value: 'R', copyLabel: 'Copy' } },
       locked: { state: 'locked', ask: <><p className="es-note">Lena</p>{button}</> },
     }
     const root = createRoot(document.querySelector('main'))
     window.showState = (name, followed) => flushSync(() => root.render(
       <><EmptyState key={name} {...base} {...cases[name]} />{followed && <div style={{ height: 50 }}>More</div>}</>,
     ))
     window.stateNames = Object.keys(cases)`,
    async (page, mount) => {
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.setContent(
        '<style>*{box-sizing:border-box}body{margin:0}main{padding:20px 20px 28px}.btn{height:38px}</style><main></main>',
      )
      await page.addStyleTag({ content: css })
      await mount()
      const read = (name: string, followed = false) =>
        page.evaluate(
          ([name, followed]) => {
            window.showState(name, followed)
            const y = (selector: string) =>
              Math.round(document.querySelector(selector)?.getBoundingClientRect().top ?? -1)
            const state = document.querySelector('.empty-state')!.getBoundingClientRect()
            return {
              title: y('.es-title'),
              slot: y('.es-action, .es-progress, .es-ask .btn'),
              height: Math.round(state.height),
            }
          },
          [name, followed] as const,
        )
      const names = await page.evaluate(() => window.stateNames)
      const rule = await read('start')
      assert.equal(rule.height, 576)
      for (const name of names) assert.deepEqual(await read(name), rule, name)
      assert.deepEqual(await read('start', true), rule)
    },
  )
})
