import type { Page } from 'playwright'

// Changes the language where a person finds it: in the account menu, and before the sign-in in the
// head of the page.
export async function switchLanguage(page: Page, to: 'DE' | 'EN') {
  const name = to === 'EN' ? 'English' : 'Deutsch'
  const menu = page.getByRole('button', { name: /^(?:Konto|Account) · / })
  const entry = page.getByRole('button', { name, exact: true })
  await menu.or(entry).first().waitFor()
  if (await menu.count()) {
    await menu.click()
    await page.getByRole('menuitemradio', { name, exact: true }).click()
  } else await entry.first().click()
  await page.locator(`html[lang="${to.toLowerCase()}"]`).waitFor()
  if (await menu.count()) {
    await page.keyboard.press('Escape')
    await page.locator('.account-menu').waitFor({ state: 'hidden' })
  }
}

// The colours change in the same menu. Before the sign-in they follow the device.
export async function switchTheme(page: Page, to: 'dark' | 'light') {
  await page.getByRole('button', { name: /^(?:Konto|Account) · / }).click()
  const name = to === 'dark' ? /^(?:Dunkel|Dark)$/ : /^(?:Hell|Light)$/
  await page.getByRole('menuitemradio', { name }).click()
  await page.locator(`html[data-theme=${to}]`).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.account-menu').waitFor({ state: 'hidden' })
}
