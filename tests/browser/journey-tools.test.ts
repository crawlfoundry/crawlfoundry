import assert from 'node:assert/strict'
import { test } from 'node:test'
import { windowFits } from './checks.ts'
import { journey } from './journey-work.ts'

await test('the orders list leads back to the same simulated brand check after a reload', async () => {
  await using p = await journey({ marketPurchases: { manual: true } })
  const { page, dialog, site, visible } = p
  await page.goto(site.origin + '/tools/check')
  await visible('Noch keine Marke geprüft')
  const brand = page.getByRole('combobox', { name: 'Marke oder Website', exact: true })
  await brand.fill('Obsthof Weser')
  await brand.press('Tab')
  await page
    .getByRole('button', { name: /^Prüfen/ })
    .first()
    .click()
  const buy = dialog.getByRole('button', { name: /^Für höchstens .+ prüfen$/ })
  await dialog.getByText('Dieser Zugang liefert Testdaten. Es entstehen keine Kosten.').waitFor()
  await windowFits(page, 'Brand check offer')
  await buy.click()
  await visible('Obsthof Weser wird geprüft')
  await page.getByRole('link', { name: 'Alle Aufträge', exact: true }).first().click()
  const service = page.getByRole('combobox', { name: 'Dienst', exact: true })
  await service.selectOption({ label: 'Domain-Prüfung' })
  const orders = page.getByRole('table', { name: 'Aufträge', exact: true })
  const check = orders.getByRole('row').filter({ hasText: 'Domain-Prüfung' })
  await check.getByRole('button', { name: 'Lauf öffnen' }).waitFor()
  await page.reload()
  await check.getByRole('button', { name: 'Auftragsbeleg' }).click()
  await dialog.getByText('Auftragsbeleg · Domain-Prüfung').waitFor()
  await windowFits(page, 'Brand check receipt')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await check.count(), 1)
  await check.getByRole('button', { name: 'Lauf öffnen' }).click()
  await visible('Obsthof Weser wird geprüft')
  await page.reload()
  await visible('Obsthof Weser wird geprüft')
  p.clean()
})
