import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { OperatorUsers } from '@crawlfoundry/contracts/operator-users'
import { verifyLayout } from './checks.ts'
import { product } from './product.ts'

await test('operator sees distinct Cloud and Connect spending even on a phone', async () => {
  await using app = await product()
  const { site, page, clean } = app
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  try {
    await pg.query('UPDATE app.installation SET operator_id=$1', [site.fixture.owner.subject])
  } finally {
    await pg.end()
  }
  // The actual cloud query has separate PostgreSQL coverage. Simulate its four
  // usage patterns without enabling the hosted service in the browser fixture.
  await page.route('**/api/v1/operator/users/search', async (route) => {
    const response = await route.fetch()
    const result = OperatorUsers.parse(await response.json())
    assert.equal(result.users.length, 4)
    const users = result.users.map((person, i) => ({
      ...person,
      cloudUsed: i % 2 === 1,
      cloudCents: i === 3 ? 123 : 0,
      connectLinks: i >= 2 ? 1 : 0,
      connectCents: i === 3 ? 456 : 0,
    }))
    await route.fulfill({ response, json: { ...result, users } })
  })
  await page.goto(site.origin + '/admin/users')
  const rows = page.getByRole('main').getByRole('row')
  for (const width of [1440, 1280, 1024, 375]) {
    await page.setViewportSize({ width, height: 900 })
    for (const [i, label] of [
      'Keine Nutzung erfasst',
      'Cloud',
      'Connect',
      'Cloud und Connect',
    ].entries()) {
      await rows
        .nth(i + 1)
        .getByText(label, { exact: true })
        .waitFor()
    }
    const both = rows.nth(4)
    await both.getByText('1 Kopplung', { exact: true }).waitFor()
    for (const text of ['Cloud 1,23 €', 'Connect 4,56 €']) {
      await both.getByText(text, { exact: true }).filter({ visible: true }).waitFor()
    }
    if (process.env.CF_SHOTS)
      await page.screenshot({
        path: '.agent-work/staging/browser/admin-usage68-' + width + '.png',
        fullPage: true,
      })
    await verifyLayout(page, 'operator usage ' + width)
  }
  clean()
})
