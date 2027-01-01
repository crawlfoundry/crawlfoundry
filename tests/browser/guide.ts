import assert from 'node:assert/strict'
import type { Page } from 'playwright'
import { accessibility, windowEverywhere, windowSizes } from './checks.ts'

// Drives a guided setup the way people do.
export function guided(page: Page, name: string) {
  const selector = 'dialog.guide[open], dialog[open] > .dialog-page.guide'
  const window = page.locator(selector)
  const field = (id: string) => window.locator(`input[name="guide-${id}"]`)
  const title = (text: string) => window.getByRole('heading', { name: text, exact: true }).waitFor()
  const press = (label: string) => window.getByRole('button', { name: label, exact: true }).click()
  return {
    window,
    field,
    title,
    press,
    // Everything at once, as a paste does it. The check starts on its own.
    paste: (id: string, value: string) => field(id).fill(value),
    says: (text: string | RegExp) => window.locator('.guide-result').filter({ hasText: text }).waitFor(),
    next: () => press('Weiter'),
    async looks(state: string) {
      await windowEverywhere(page, `${name}-${state}`)
      // The window hides what is too much, so its parts are measured one by one.
      const before = page.viewportSize()
      for (const [width, height] of windowSizes) {
        await page.setViewportSize({ width, height })
        const over = await window.evaluate((box) =>
          [
            ...box.querySelectorAll(
              '.guide-do, .guide-foot, .guide-say, .guide-below, .guide-list, .sketch-spot, .guide-sheet',
            ),
          ]
            .filter((part) => {
              const limit = part.getBoundingClientRect()
              // The pages below a list would cover its last row.
              const pages = part.matches('.guide-list') && part.querySelector('.pager')
              const table = pages && part.querySelector('table')
              if (table && table.getBoundingClientRect().bottom > pages.getBoundingClientRect().top + 1)
                return true
              return [...part.querySelectorAll('*')].some((inner) => {
                const { right, bottom, width } = inner.getBoundingClientRect()
                return (
                  width > 1 &&
                  !inner.closest('em, svg') &&
                  (right > limit.right + 1 || bottom > limit.bottom + 1)
                )
              })
            })
            .map((part) => part.className),
        )
        assert.deepEqual(over, [], `${name}-${state} ${String(width)}`)
      }
      // Once on a phone, where less is written, and once with everything.
      await accessibility(page, selector)
      if (before) await page.setViewportSize(before)
      await accessibility(page, selector)
    },
  }
}

// Connects a supplier of SEO data with everything the window suggests.
export async function supplied(
  page: Page,
  origin: string,
  {
    login,
    key,
    programs = false,
    answers = false,
  }: { login?: string; key: string; programs?: boolean; answers?: boolean },
) {
  const [kind, name] = login ? ['dataforseo', 'DataForSEO'] : ['seranking', 'SE Ranking']
  const guide = guided(page, kind)
  await page.goto(`${origin}/admin/providers/${kind}?sheet=2`)
  if (login) await guide.paste('login', login)
  await guide.paste('key', key)
  await guide.says('Passt.')
  await guide.next()
  if (login) {
    await guide.title('Was darf Daten holen?')
    if (answers) await guide.window.getByRole('checkbox', { name: 'KI-Antworten von Google' }).check()
    await guide.next()
  }
  await guide.title('Dürfen Programme mitlesen?')
  if (programs) await guide.window.getByRole('checkbox').check()
  await guide.next()
  await guide.title('Wie viel höchstens?')
  await guide.press('Einschalten')
  await guide.title(name + ' liefert Daten')
  await guide.press('Fertig')
  await guide.window.waitFor({ state: 'hidden' })
}

// Connects Google with what its sign-in allows and what the window finds on its own.
export async function googled(page: Page, start = 'Mit Google verbinden') {
  const guide = guided(page, 'google')
  await page.getByRole('main').getByRole('button', { name: start, exact: true }).first().click()
  await guide.press('Bei Google anmelden')
  await match(guide)
  await guide.press('Fertig')
  await guide.window.waitFor({ state: 'hidden' })
}
// Back from Google. With one of the two services the window asks before it goes on.
export async function match(guide: ReturnType<typeof guided>) {
  const { window } = guide
  await window
    .getByText(/Oder mach ohne weiter|Gehört das zu/)
    .first()
    .waitFor()
  const on = window.getByRole('button', { name: 'Weiter', exact: true })
  if (await on.isVisible()) await on.click()
  await window.getByRole('heading', { name: /^Gehört das zu / }).waitFor()
  await guide.press('Verbinden')
  await guide.title('Google ist verbunden')
}
