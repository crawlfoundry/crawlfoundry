import assert from 'node:assert/strict'
import { test } from 'node:test'
import { verifyLayout } from './checks.ts'
import { switchLanguage } from './language.ts'
import { product } from './product.ts'

await test('alerts by email stop for one person, come back and stay as they were after an error', async () => {
  await using p = await product()
  const { page, site, clean, screens } = p
  const main = page.getByRole('main')
  const alerts = main.getByRole('checkbox', { name: 'Alarme per E-Mail', exact: true })
  const row = main.locator('.account-choice').filter({ hasText: 'Alarme per E-Mail' })
  const heights = () =>
    main
      .locator('.account-choice')
      .evaluateAll((all) => all.map((one) => one.getBoundingClientRect().height))
  const stored = async () => {
    await page.reload()
    await alerts.waitFor()
    return alerts.isChecked()
  }
  await page.goto(site.origin + '/account')
  await alerts.waitFor()
  assert.equal(await alerts.isChecked(), true)
  await row.getByText('Codes und Hinweise zu deinem Konto kommen weiter.').waitFor()
  await verifyLayout(page, 'Alerts by email')
  const before = await heights()

  await alerts.click()
  await row.getByRole('status').getByText('Gespeichert.', { exact: true }).waitFor()
  assert.equal(await alerts.isChecked(), false)
  assert.deepEqual(await heights(), before)
  await screens('account-alerts')
  assert.equal(await stored(), false)

  // A refused change says so in its row and leaves the choice alone.
  await page.route('**/api/v1/account', (route) =>
    route.request().method() === 'POST' ? route.abort() : route.fallback(),
  )
  await alerts.click()
  const refused = row.getByRole('alert').getByRole('button', { name: 'Nicht gespeichert' })
  await refused.waitFor()
  assert.equal(await alerts.isChecked(), false)
  assert.deepEqual(await heights(), before)
  await verifyLayout(page, 'Alerts by email refused')
  // The reason opens over the page on its own, closes and can be read again.
  const reason = page.getByRole('dialog', { name: 'Nicht gespeichert' }).locator('p')
  await reason.waitFor()
  await page.keyboard.press('Escape')
  await reason.waitFor({ state: 'hidden' })
  await refused.click()
  await reason.waitFor()
  await screens('account-refused')
  assert.deepEqual(await heights(), before)
  await page.keyboard.press('Escape')
  await page.unroute('**/api/v1/account')
  assert.equal(await stored(), false)

  await alerts.click()
  await row.getByRole('status').getByText('Gespeichert.', { exact: true }).waitFor()
  assert.equal(await stored(), true)
  await switchLanguage(page, 'EN')
  await main.getByRole('checkbox', { name: 'Alerts by email', exact: true }).waitFor()
  clean()
})
