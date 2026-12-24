import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AccountResult } from '@crawlfoundry/contracts/account'
import { account } from '@crawlfoundry/database'
import { product } from './product.ts'

await test('an older account page cannot overwrite a stricter purchase limit from another session', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { page, site } = p
  await page.goto(site.origin + '/account')
  const toggle = page.getByRole('checkbox', { name: 'Kleine Käufe ohne Nachfrage' })
  await page.getByText(/Unter 0,10\s*€ kaufst du/).waitFor()
  assert.ok(await toggle.isChecked())
  const current = { quiet: true, limitCents: 2 }
  await account.update(site.db, site.fixture.owner, { action: 'purchases', purchases: current })
  const save = async () => {
    const response = page.waitForResponse(
      (r) => r.url().endsWith('/api/v1/account') && r.request().method() === 'POST',
    )
    await toggle.click()
    return AccountResult.parse(await (await response).json())
  }
  assert.deepEqual(await save(), { ok: false, issue: 'conflict' })
  await page.getByText(/Die Vorgabe hat sich in einer anderen Sitzung geändert/).waitFor()
  await page.getByText(/Unter 0,02\s*€ kaufst du/).waitFor()
  assert.ok(await toggle.isChecked())
  const result = await save()
  assert.ok(result.ok)
  assert.deepEqual(result.account.purchases, { quiet: false, limitCents: 2 })
  p.clean()
})
