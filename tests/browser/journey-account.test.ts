import assert from 'node:assert/strict'
import { test } from 'node:test'
import { windowFits } from './checks.ts'
import { journey, popoverFits } from './journey-work.ts'

await test('the saved profile follows the person through sign-out and a new sign-in', async () => {
  await using p = await journey()
  const { page, site, click, accept, dialog, visible } = p
  const name = 'Robin Winter'
  const menu = page.getByRole('button', { name: /^Konto · / })
  await page.goto(site.origin + '/account')
  await click('Name ändern')
  const field = dialog.getByLabel('Anzeigename')
  await field.fill('   ')
  assert.ok(await dialog.getByRole('button', { name: 'Speichern' }).isDisabled())
  await field.fill(name)
  await windowFits(page, 'Profile')
  await accept('Speichern')
  await visible('Profil gespeichert.')
  await page.getByRole('button', { name: 'Konto · RW' }).click()
  const popup = page.locator(':popover-open').filter({ hasText: name })
  await popup.getByText(name, { exact: true }).waitFor()
  await popoverFits(popup)
  await page.getByRole('menuitem', { name: 'Abmelden' }).click()
  await page.getByRole('combobox', { name: 'Testzugang wählen' }).waitFor()
  assert.equal(await page.getByText(name).count(), 0)
  await click('Demo öffnen')
  await menu.click()
  await popup.getByText(name, { exact: true }).waitFor()
  await popoverFits(popup)
  await page.getByRole('menuitem', { name: 'Mein Konto' }).click()
  const profile = page.getByRole('main').getByText(name, { exact: true })
  await profile.waitFor()
  await page.reload()
  await profile.waitFor()
  p.clean()
})
