// The PDF style of the organization: three sample pages, one choice, administrators only.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { verifyLayout } from './checks.ts'
import { product } from './product.ts'
import { switchLanguage, switchTheme } from './language.ts'

await test('administrators choose the PDF style of the organization from three sample pages', async () => {
  await using app = await product()
  const { site, page, context, click, clean, visible, screens } = app
  const address = site.origin + '/o/studio-nord/settings/exports'
  const nav = page.locator('.settings-nav')
  const chosen = () => page.getByRole('radio', { checked: true }).locator('xpath=..').innerText()

  await page.goto(site.origin + '/o/studio-nord/settings')
  await nav.getByRole('link', { name: 'Exporte', exact: true }).click()
  await page.waitForURL(address)
  await page.getByRole('radio', { name: /^Präsentation/ }).waitFor()
  assert.match(await chosen(), /^Präsentation/)
  const save = page.getByRole('button', { name: 'Speichern', exact: true })
  assert.ok(await save.isDisabled())
  // Every card shows its own first page and nothing of it reaches a screen reader.
  for (const look of [1, 2, 3])
    assert.ok(await page.locator(`.pdf-sample .ex-style-${look} .ex-page`).first().isVisible())
  assert.equal(await page.getByRole('heading', { name: /garten\.example/ }).count(), 0)
  await screens('export-style-de')

  await page.getByRole('radio', { name: /^Bericht/ }).check({ force: true })
  await click('Speichern')
  await visible('Änderungen gespeichert.')
  assert.ok(await save.isDisabled())
  await page.reload()
  await page.getByRole('radio', { name: /^Bericht/ }).waitFor()
  assert.match(await chosen(), /^Bericht/)

  await page.goto(site.origin + '/o/studio-nord/activity')
  const entry = page.getByText('PDF-Stil geändert').first()
  await entry.waitFor()

  await page.goto(address)
  await switchLanguage(page, 'EN')
  await switchTheme(page, 'dark')
  await page.getByRole('radio', { name: /^Report/ }).waitFor()
  for (const width of [1920, 1024, 768]) {
    await page.setViewportSize({ width, height: 900 })
    await verifyLayout(page, 'export style ' + width)
  }
  await screens('export-style-en')

  const login = await context.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'editor' },
  })
  assert.equal(login.status(), 200)
  await page.goto(address)
  // The other account keeps its own language.
  await visible('Dieses Ziel ist nicht verfügbar')
  assert.equal(await page.getByRole('radio').count(), 0)
  assert.equal(await nav.getByRole('link', { name: 'Exporte', exact: true }).count(), 0)
  clean()
})
