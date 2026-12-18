import type { Page } from 'playwright'

const titles = {
  7: '7 Tage',
  30: '1 Monat',
  60: '2 Monate',
  90: '3 Monate',
  180: '6 Monate',
  365: '12 Monate',
  480: '16 Monate',
} as const
export type Span = keyof typeof titles

// The period choice in the page head of the overview: segments, or one select
// when the head has no room for them.
export function periodPicker(page: Page) {
  const group = page.getByRole('group', { name: /^Zeitraum/ })
  const select = group.getByRole('combobox')
  return {
    group,
    titles: Object.values(titles),
    async choose(span: Span) {
      await group.waitFor()
      if (await select.count()) await select.selectOption(String(span))
      else await group.getByRole('button', { name: titles[span], exact: true }).click()
    },
    async selected() {
      await group.waitFor()
      if (await select.count()) return Number(await select.inputValue())
      const title = await group.locator('[aria-pressed="true"]').getAttribute('title')
      return Number(Object.entries(titles).find(([, name]) => name === title)?.[0])
    },
    async options(): Promise<string[]> {
      await group.waitFor()
      const titles = (items: Element[]) => items.map((item) => item.getAttribute('title') ?? '')
      return (await select.count())
        ? select.locator('option').evaluateAll(titles)
        : group.getByRole('button').evaluateAll(titles)
    },
  }
}
