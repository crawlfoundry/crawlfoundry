import assert from 'node:assert/strict'
import type { Page } from 'playwright'
import { AxeBuilder } from '@axe-core/playwright'
export async function verifyLayout(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready)
  // Measure what is painted: a resize reaches ResizeObserver layouts (the page head's
  // fit) only in the next rendering step, before anything is shown.
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  )
  const metrics = await page.evaluate(() => {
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

export async function accessibility(page: Page) {
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  assert.deepEqual(
    result.violations.map((v) => ({ id: v.id, targets: v.nodes.slice(0, 4).map((n) => n.target) })),
    [],
  )
}
