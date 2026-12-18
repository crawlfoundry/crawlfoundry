import type { Page } from 'playwright'

// Pages that cut their own rows use fixed days (28, 84). Pages on stored source
// reports use calendar months (30, 90).
const titles = {
  7: '7 Tage',
  28: '4 Wochen',
  30: '1 Monat',
  84: '12 Wochen',
  90: '3 Monate',
  180: '6 Monate',
  365: '12 Monate',
  480: '16 Monate',
} as const
export const daySteps = ['7 Tage', '4 Wochen', '12 Wochen', '6 Monate', '12 Monate', '16 Monate']
export const monthSteps = ['7 Tage', '1 Monat', '3 Monate', '6 Monate', '12 Monate', '16 Monate']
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
