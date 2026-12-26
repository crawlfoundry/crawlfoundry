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
    return {
      overflow: root.scrollWidth - root.clientWidth,
      actions,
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
