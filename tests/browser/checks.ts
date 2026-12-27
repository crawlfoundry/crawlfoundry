import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import type { Page } from 'playwright'

export async function verifyLayout(page: Page, name: string) {
  const metrics = await page.evaluate(async () => {
    await document.fonts.ready
    // Measure what is painted: a resize reaches ResizeObserver layouts (the page head's
    // fit) only in the next rendering step, before anything is shown.
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    const root = document.documentElement
    // One primary action per view. An open modal is the view, the page behind it is inert.
    const view = [...document.querySelectorAll('dialog[open]')].at(-1) ?? document
    const actions = view.querySelectorAll('.btn.primary').length
    const mobile = document.querySelector('.bottom')
    const bounds = mobile?.getBoundingClientRect()
    // The closing buttons of a window stand in one row. A phone may need two.
    const closing =
      innerWidth < 720 || view === document ? [] : [...view.querySelectorAll('.actions.end')]
    const rows = closing.map((group) => {
      const middles = [...group.children]
        .map((child) => child.getBoundingClientRect())
        .filter((box) => box.height)
        .map((box) => box.top + box.height / 2)
      return middles.length ? Math.max(...middles) - Math.min(...middles) : 0
    })
    return {
      overflow: root.scrollWidth - root.clientWidth,
      actions,
      broken: Math.max(0, ...rows),
      bottom: bounds?.height ? Math.abs(bounds.bottom - window.innerHeight) : 0,
    }
  })
  if (metrics.overflow > 1) {
    console.error(
      'Overflow',
      await page.evaluate(() =>
        [...document.querySelectorAll('body *')]
          .map((e) => [
            e.tagName,
            e.className,
            e.getBoundingClientRect().right,
            e.scrollWidth,
            e.clientWidth,
          ])
          .filter((a) => Number(a[2]) > innerWidth + 2 || Number(a[3]) - Number(a[4]) > 1)
          .slice(0, 12),
      ),
    )
  }
  assert.ok(metrics.overflow <= 1, name + ' overflows by ' + metrics.overflow)
  assert.ok(metrics.actions <= 1, name + ' has multiple primary actions')
  assert.ok(metrics.broken < 12, name + ' breaks the closing buttons of its window into rows')
  assert.ok(metrics.bottom <= 1, name + ' bottom navigation is off-screen')
}

// The builder of @axe-core/playwright loads the 0.6 MB checker again for every check and
// opens a second page to collect the result. The checker itself runs in the page.
let checker: Promise<string> | undefined
function axe() {
  const builder = createRequire(import.meta.url).resolve('@axe-core/playwright')
  checker ??= readFile(createRequire(builder).resolve('axe-core/axe.min.js'), 'utf8')
  return checker
}
declare global {
  interface Window {
    axe?: {
      run(
        within: string | Document,
        options: { runOnly: string[]; resultTypes: string[] },
      ): Promise<{ violations: { id: string; nodes: { target: unknown }[] }[] }>
    }
  }
}

// Checks the whole page, or one part of it when the rest was already checked.
// page: also a frame inside a page.
export async function accessibility(page: Pick<Page, 'evaluate'>, within?: string) {
  if (!(await page.evaluate(() => !!window.axe))) await page.evaluate(await axe())
  const violations = await page.evaluate(async (within) => {
    // Colors are only final once transitions have ended. Endless marks never do.
    await Promise.allSettled(
      document
        .getAnimations()
        .filter(
          (item) =>
            item.playState === 'running' && item.effect?.getComputedTiming().endTime !== Infinity,
        )
        .map((item) => item.finished),
    )
    if (!window.axe) throw new Error('The accessibility checker is missing')
    const result = await window.axe.run(within ?? document, {
      runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'],
      resultTypes: ['violations'],
    })
    return result.violations.map((v) => ({
      id: v.id,
      targets: v.nodes.slice(0, 4).map((n) => n.target),
    }))
  }, within)
  assert.deepEqual(violations, [])
}

// The sizes every window has to fit into.
export const windowSizes = [
  [1440, 900],
  [1280, 720],
  [390, 844],
] as const
// A window never scrolls, neither as a whole nor a part of it, and lies within the screen.
export async function windowFits(page: Page, name: string) {
  const problems = await page.evaluate(() => {
    const box = [...document.querySelectorAll('dialog[open]')].at(-1)
    if (!box) return ['no window']
    const { top, bottom, left, right } = box.getBoundingClientRect()
    const outside = top < 0 || left < 0 || bottom > innerHeight + 1 || right > innerWidth + 1
    const scrolling = [box, ...box.querySelectorAll('*')].filter((part) => {
      const { overflowY, overflowX } = getComputedStyle(part)
      const free = (overflow: string) => overflow === 'auto' || overflow === 'scroll'
      return (
        part.localName !== 'textarea' &&
        ((free(overflowY) && part.scrollHeight > part.clientHeight + 1) ||
          (free(overflowX) && part.scrollWidth > part.clientWidth + 1) ||
          (part === box && part.scrollHeight > part.clientHeight + 1))
      )
    })
    return [
      ...(outside ? ['leaves the screen'] : []),
      ...scrolling.map(
        (part) =>
          `${part.localName}.${part.className} scrolls by ${part.scrollHeight - part.clientHeight}/${part.scrollWidth - part.clientWidth}`,
      ),
    ]
  })
  assert.deepEqual(problems, [], name)
}

// The open window in every size. Pictures are for people and taken only on request.
export async function windowEverywhere(page: Page, name: string) {
  const before = page.viewportSize() ?? { width: 1440, height: 940 }
  for (const [width, height] of windowSizes) {
    await page.setViewportSize({ width, height })
    await verifyLayout(page, name + ' ' + width)
    await windowFits(page, name + ' ' + width)
    if (!process.env.CF_SHOTS) continue
    for (const theme of ['dunkel', 'hell']) {
      await page.evaluate((dark) => {
        document.documentElement.dataset.theme = dark ? 'dark' : 'light'
      }, theme === 'dunkel')
      await page.screenshot({
        path: `.agent-work/staging/browser/fenster-${name}-${width}-${theme}.png`,
        animations: 'disabled',
      })
    }
  }
  await page.setViewportSize(before)
}

// Goes through a window step by step and ends on its last one.
export async function stepsFit(page: Page, name: string) {
  const form = page.locator('dialog[open] .step-form').last()
  const steps = form.locator('.step-stage > section')
  const count = await steps.count()
  for (let at = 1; at <= count; at++) {
    await steps
      .nth(at - 1)
      .and(page.locator(':not([inert])'))
      .waitFor()
    await windowEverywhere(page, count > 1 ? `${name}-${at}` : name)
    if (at < count) await form.locator('.actions [type=submit]').click()
  }
}
