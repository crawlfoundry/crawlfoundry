import type { Page } from 'playwright'

// The six steps of every page, in fixed days: 7, 30, 90, 180, 365 and 480.
const titles = {
  7: '7 Tage',
  30: '1 Monat',
  90: '3 Monate',
  180: '6 Monate',
  365: '12 Monate',
  480: '16 Monate',
} as const
export const daySteps = Object.values(titles)
export type Span = keyof typeof titles

// The period choice in every page head: six segments, or one select when the
// head has no room for them.
export function periodPicker(page: Page) {
  const group = page.getByRole('group', { name: /^Zeitraum/ })
  const select = group.getByRole('combobox')
  return {
    group,
    titles: Object.values(titles),
    async choose(span: Span) {
      await group.waitFor()
      if (await select.isVisible()) await select.selectOption(String(span))
      else await group.getByRole('button', { name: titles[span], exact: true }).click()
    },
    async selected() {
      await group.waitFor()
      if (await select.isVisible()) return Number(await select.inputValue())
      const title = await group.locator('[aria-pressed="true"]').getAttribute('title')
      return Number(Object.entries(titles).find(([, name]) => name === title)?.[0])
    },
    async options(): Promise<string[]> {
      await group.waitFor()
      const titles = (items: Element[]) => items.map((item) => item.getAttribute('title') ?? '')
      return (await select.isVisible())
        ? select.locator('option').evaluateAll(titles)
        : group.getByRole('button').evaluateAll(titles)
    },
  }
}
