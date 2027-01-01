import type { Page } from 'playwright'

// The place above the open page, the last one before the title in the path of the top bar. A phone
// has an arrow for it. Beside a long title every place waits behind "…".
export async function back(page: Page, place: string) {
  const crumb = page.locator('.trail-crumb').last().getByText(place, { exact: true })
  const folded = page.locator('.trail-more').getByRole('button')
  const way = crumb.or(page.locator('.trail-back')).filter({ visible: true })
  await way.or(folded).first().waitFor()
  if (await way.count()) return way.first().click()
  await folded.click()
  await page.locator('.trail-more').getByRole('menuitem', { name: place, exact: true }).click()
}
