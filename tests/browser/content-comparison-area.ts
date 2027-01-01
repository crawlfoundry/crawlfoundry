import assert from 'node:assert/strict'
import type { Page } from 'playwright'
import { registerSite } from '@crawlfoundry/core'
import { pictures } from './browser.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { comparisons } from './content-comparison-fixture.ts'
import { switchTheme } from './language.ts'
import type { product } from './product.ts'

export const domain = 'werkstatt-sued.example'
export const question = 'Was kostet eine Inspektion?'
type Product = Awaited<ReturnType<typeof product>>

// The list of comparisons of a website without one. Two assistants are offered beside Google.
export async function area(t: Product) {
  const { site, page, context } = t
  const { owner, org, a } = site.fixture
  const { workspaceId } = await registerSite(site.db, owner, a, {
    ...{ domain, organizationId: org, confirmed: true },
  })
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  assert.ok(release)
  const fake = comparisons(release, domain)
  await context.route('**/api/v1/workspaces/*/documents/comparisons/*', fake.handle)
  const offers = ['openai', 'gemini', 'perplexity'].map((provider) => ({
    ...{ provider, label: provider, model: 'model-' + provider, webSearch: true },
    ...{ estimatedMicros: 1000, maximumMicros: 20000 },
  }))
  await context.route(/\/visibility[^?]*schedule/, async (route) => {
    // The page may be gone before the answer arrives.
    const response = await route.fetch().catch(() => undefined)
    if (!response) return
    const data = (await response.json()) as Record<string, unknown>
    await route.fulfill({ response, json: 'offers' in data ? { ...data, offers } : data })
  })
  const start = site.origin + '/#/content?site=' + workspaceId + '&coView=comparisons'
  return { ...t, fake, workspaceId, start }
}
export const step = (page: Page, name: string | RegExp) => page.getByRole('tab', { name })
export const scene = (page: Page) => page.locator('.cv-scene:not([inert])')
export const buy = (page: Page) => page.getByRole('button', { name: /^Vergleichen/ })
// Looks at the page in both themes and at every width somebody has.
export async function look(page: Page, name: string) {
  for (const theme of ['dark', 'light'] as const) {
    await switchTheme(page, theme)
    for (const width of [1440, 1024, 768, 375]) {
      await page.setViewportSize({ width, height: 900 })
      await verifyLayout(page, `${name} ${theme} ${width}`)
      if (pictures)
        await page.screenshot({
          path: `.agent-work/staging/browser/cv-${name}-${theme}-${width}.png`,
          fullPage: true,
        })
    }
    await page.setViewportSize({ width: 1440, height: 940 })
    await accessibility(page)
  }
  await switchTheme(page, 'dark')
}
export const asked = (fake: ReturnType<typeof comparisons>, op: string) =>
  fake.asked.filter((entry) => entry.op === op)
