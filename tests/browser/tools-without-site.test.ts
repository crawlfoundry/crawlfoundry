import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { product } from './product.ts'

await test('a member without any website gets from the empty dashboard to a check', async () => {
  // The played supplier answers in the real format. No worker runs, so the check stays open.
  await using p = await product(undefined, undefined, undefined, { marketPurchases: { manual: true } })
  const { site, page, visible, click, screens, dialog } = p
  const { owner, org } = site.fixture
  await using resources = new AsyncDisposableStack()
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  resources.defer(() => db.end())
  // The played supplier serves this organization only, so the person stays in it and sees no website.
  await db.query(
    "UPDATE app.membership SET role='member',scope='customer',level='edit' WHERE user_id=$1 AND organization_id=$2",
    [owner.subject, org],
  )

  await page.goto(site.origin + '/')
  await visible('Keine Website verfügbar')
  await screens('without-site-dashboard')
  const main = page.getByRole('main')
  const way = main.getByRole('link', { name: 'Beliebige Domain prüfen', exact: true })
  await way.click()
  await click('Markencheck')
  await visible('Noch keine Marke geprüft')
  // No website, so there are no saved answers to evaluate and none is named.
  assert.equal(await page.getByText('Aus deinen KI-Antworten', { exact: true }).count(), 0)
  assert.doesNotMatch(await main.innerText(), /garten\.example|radhaus\.example/)
  await page.getByRole('combobox', { name: 'Marke oder Website', exact: true }).fill('Nordlicht Studio')
  await page.locator('.dc-lead button[type=submit]').click()
  await dialog.getByRole('button', { name: /^Für höchstens .+ prüfen$/ }).click()
  await page.waitForURL(/\/o\/studio-nord\/checks\/1$/)
  await visible('Nordlicht Studio wird geprüft')
  await screens('without-site-check')

  // Who may only read there gets no way in, neither a button nor the address.
  await db.query("UPDATE app.membership SET level='read' WHERE user_id=$1 AND organization_id=$2", [
    owner.subject,
    org,
  ])
  await page.goto(site.origin + '/')
  await visible('Keine Website verfügbar')
  await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor()
  assert.equal(await way.count(), 0)
  await page.goto(site.origin + '/tools/check')
  await visible('Keine Website verfügbar')
  assert.equal(await page.getByRole('combobox').count(), 0)
  p.clean()
})
