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

// Every report a page loads on its own or on request: which website, which source,
// which step. Reads of stored reports are not listed.
export function periodLoads(page: Page) {
  const loads: { site: string; feature: string; span: number }[] = []
  page.on('request', (req) => {
    const match = /\/workspaces\/([^/]+)\/sources\/period$/.exec(req.url())
    if (!match?.[1]) return
    const body = JSON.parse(req.postData() ?? '{}') as {
      feature: string
      span: number
      refresh?: boolean
    }
    if (body.refresh) loads.push({ site: match[1], feature: body.feature, span: body.span })
  })
  return loads
}

// Background loads of a dashboard are over: no loading mark for a moment longer
// than the delay of 400 ms before a load starts (dashboard-periods.tsx).
export async function periodsSettled(page: Page) {
  await page.waitForFunction(
    ({ quiet }) => {
      const now = performance.now()
      const root = document.documentElement
      if (document.querySelector('[data-mark="loading"], .loading')) delete root.dataset.quietSince
      else root.dataset.quietSince ??= String(now)
      const since = Number(root.dataset.quietSince ?? now)
      if (now - since < quiet) return false
      delete root.dataset.quietSince
      return true
    },
    { quiet: 700 },
    { polling: 50 },
  )
}
