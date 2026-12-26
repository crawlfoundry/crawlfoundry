import assert from 'node:assert/strict'
import type { Page } from 'playwright'

// Nothing may move when somebody chooses something: the named parts keep their place and size.
export function steady(page: Page, parts: string) {
  const boxes = () =>
    page.evaluate((selector) => {
      const top = window.scrollY
      return [...document.querySelectorAll(selector)].map((part) => {
        const { x, y, width, height } = part.getBoundingClientRect()
        return [part.className.toString().slice(0, 40), ...[x, y + top, width, height].map(Math.round)]
      })
    }, parts)
  return async (what: string, act: () => Promise<unknown>) => {
    const before = await boxes()
    assert.ok(before.length, what)
    await act()
    assert.deepEqual(await boxes(), before, what)
  }
}
