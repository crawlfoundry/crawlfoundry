import assert from 'node:assert/strict'
import type { Locator } from 'playwright'
import { refusal, windowFits } from './checks.ts'
import { product } from './product.ts'

export async function journey(options: Parameters<typeof product>[3] = {}) {
  const p = await product(undefined, undefined, undefined, { ...options, open: false })
  const failures: string[] = []
  p.page.on('console', (message) => {
    if (message.type() === 'error' && !refusal(message.text()))
      failures.push(message.text() + ' ' + message.location().url)
  })
  p.page.on('response', (response) => {
    if (response.status() >= 500) failures.push(String(response.status()))
  })
  return {
    ...p,
    async profile(profile: 'editor' | 'owner') {
      const { origin } = p.site
      const response = await p.context.request.post(origin + '/api/v1/demo', {
        headers: { origin },
        data: { profile },
      })
      assert.equal(response.status(), 200)
    },
    clean() {
      p.clean()
      assert.deepEqual(failures, [])
    },
  }
}

export async function setAllowance(p: Awaited<ReturnType<typeof journey>>, amount: string) {
  const { page, site, click, accept, dialog, visible } = p
  await page.goto(site.origin + '/o/studio-nord/team')
  await click('Zugriff für Jana Wolf ändern')
  await dialog.getByRole('combobox', { name: 'Guthaben ausgeben' }).selectOption('limited')
  await dialog.getByRole('textbox', { name: 'Betrag im Monat in Euro' }).fill(amount)
  await windowFits(page, 'Monthly allowance')
  await accept('Weiter')
  await windowFits(page, 'Website access')
  await accept('Speichern')
  await visible('Zugriff geändert.')
}

// The bell and account menu are popovers. Native dialogs use windowFits.
export async function popoverFits(box: Locator) {
  assert.ok(
    await box.evaluate((root) =>
      [root, ...root.querySelectorAll('*')].every((part) => {
        const { overflowX, overflowY } = getComputedStyle(part)
        const scrolls = (value: string) => value === 'auto' || value === 'scroll'
        return (
          (!scrolls(overflowX) || part.scrollWidth <= part.clientWidth + 1) &&
          (!scrolls(overflowY) || part.scrollHeight <= part.clientHeight + 1)
        )
      }),
    ),
  )
}
