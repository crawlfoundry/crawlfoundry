import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { verifyLayout } from './checks.ts'
import { product } from './product.ts'

await test('Connect owner chooses the organization for one welcome gift after the operator sets a ceiling', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { page, site, visible, dialog, click, accept } = p
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  try {
    page.setDefaultTimeout(10_000)
    await db.query('UPDATE app.installation SET operator_id=$1', [site.fixture.owner.subject])
    await db.query('UPDATE auth."user" SET "emailVerified"=true WHERE id=$1', [
      site.fixture.owner.subject,
    ])
    const id = randomUUID()
    const headers: Record<string, string> = {}
    await page.route('**/api/v1/capabilities', async (route) => {
      const response = await route.fetch()
      const data = (await response.json()) as { release: string }
      headers['X-Crawl-Release'] = data.release
      await route.fulfill({
        response,
        json: { ...data, demo: false, sample: false, hosted: true, connect: true },
      })
    })
    await page.route('**/installations/' + id + '/origin', (route) =>
      route.fulfill({ headers, json: { origin: 'http://127.0.0.1:3100' } }),
    )
    await page.goto(site.origin + '/admin/registration')
    await visible('Keine Gesamtgrenze festgelegt')
    await page.getByRole('button', { name: 'Ändern', exact: true }).last().click()
    await dialog.getByLabel('Startguthaben vergeben').check()
    const save = dialog.getByRole('button', { name: 'Speichern', exact: true })
    assert.ok(await save.isDisabled())
    const total = dialog.getByLabel('Gesamtgrenze der Aktion in Euro')
    await total.fill('499')
    assert.ok(await save.isDisabled())
    await total.fill('500')
    await accept('Speichern')
    await page.getByText(/Insgesamt höchstens 500,00\s*€/).waitFor()
    const url = site.origin + '/o/studio-nord/funds?connect=' + id
    const action = '5 € Startguthaben anfordern'
    const claims = async () => (await db.query('SELECT FROM billing.welcome_claim')).rowCount
    await page.goto(url)
    await visible(action)
    assert.equal(await claims(), 0)
    await verifyLayout(page, 'welcome')
    await page.setViewportSize({ width: 375, height: 820 })
    await verifyLayout(page, 'welcome phone')
    await click(action)
    await visible('5 € Startguthaben erhalten')
    assert.equal(await claims(), 1)
    const amount = page.locator('.pay-available')
    await amount.filter({ hasText: /Guthaben insgesamt\s*5,00\s*€/ }).waitFor()
    await amount.filter({ hasText: /Verfügbares Guthaben\s*2,00\s*€/ }).waitFor()
    await page.reload()
    await visible('5 € Startguthaben erhalten')
    assert.equal(await claims(), 1)
    assert.equal(await page.getByText(action).count(), 0)
    await verifyLayout(page, 'gift phone')
    await page.setViewportSize({ width: 1440, height: 940 })
    await click('Sprache wechseln · EN')
    await visible('€5 starting balance credited')
    await verifyLayout(page, 'gift EN')
    p.clean()
  } finally {
    await db.end()
  }
})
