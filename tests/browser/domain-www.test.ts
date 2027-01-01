// The domain overview of a website named www.: the owner gets a price instead of a missing
// right, and a selection without an offer names its reason with the step that helps.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { DomainStatus } from '@crawlfoundry/contracts/domain-profile'
import { verifyLayout } from './checks.ts'
import { product } from './product.ts'

await test('a www website offers its first fetch and never blames missing rights', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true, open: false })
  const { site, page } = p
  const ws = site.fixture.a
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  await db.query("UPDATE app.workspace SET domain='www.rad-werk1.example' WHERE id=$1", [ws])
  await db.end()

  const main = page.getByRole('main')
  const empty = main.locator('.empty-state')
  const rights = main.getByText('Freischalten kann')
  await page.goto(site.origin + '/#/domain?site=' + ws)
  await empty.getByRole('heading', { name: 'Noch keine Marktdaten für rad-werk1.example' }).waitFor()
  await empty.getByRole('button', { name: /€/ }).waitFor()
  assert.equal(await rights.count(), 0)

  // The supplier offers keyword data for desktop only. The server then lists no price and
  // reports nobody as responsible.
  await page.route('**/domain-profile/status', async (route) => {
    const asked = route.request().postDataJSON() as { market: { device: string } }
    const answer = await route.fetch()
    const value = DomainStatus.parse(await answer.json())
    if (asked.market.device === 'desktop') return route.fulfill({ response: answer, json: value })
    return route.fulfill({
      response: answer,
      json: {
        ...value,
        canBuy: false,
        blocked: null,
        dueCents: 0,
        modules: value.modules.map((m) => ({ ...m, price: null })),
      },
    })
  })
  await page.goto(site.origin + '/#/domain?site=' + ws + '&kwDevice=mobile')
  await empty.getByText('Keyword-Daten gibt es nur für Desktop.').waitFor()
  assert.equal(await rights.count(), 0)
  await verifyLayout(page, 'domain without mobile offer')
  await empty.getByRole('button', { name: 'Desktop verwenden' }).click()
  await empty.getByRole('button', { name: /€/ }).waitFor()
})
