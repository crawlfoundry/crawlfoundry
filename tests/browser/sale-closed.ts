import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { problemBody } from '@crawlfoundry/contracts/errors'
import type { product } from './product.ts'

// The operator closes the sale between the preview and the consent. The local installation sells
// nothing from a wallet, so the browser gets the refusal of the Cloud and no purchase is sent.
// Without the sale the window must not offer the same purchase again, only one way out.
export async function saleClosed(
  { page, dialog }: Pick<Awaited<ReturnType<typeof product>>, 'page' | 'dialog'>,
  action: string,
  name: RegExp,
) {
  const address = '**/visibility-runs'
  let refused = 0
  await page.route(address, async (route) => {
    const input = route.request().postDataJSON() as { action?: string }
    if (input.action !== action) return route.continue()
    refused++
    // An invalid request changes nothing and carries the headers of a real answer.
    const response = await route.fetch({ postData: '{}' })
    assert.ok(!response.ok())
    const json = problemBody('conflict', randomUUID(), { reason: 'sale_closed' })
    return route.fulfill({ response, status: 409, json })
  })
  const confirm = dialog.getByRole('button', { name })
  await confirm.click()
  const alert = dialog.getByRole('alert')
  await alert.getByText('Der Verkauf für diesen Anbieter ist gerade gesperrt.').waitFor()
  assert.equal(await confirm.count(), 0)
  await alert.getByRole('button', { name: 'Schließen', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })
  assert.equal(await page.getByText('Der Verkauf für diesen Anbieter ist gerade gesperrt.').count(), 0)
  assert.equal(refused, 1)
  await page.unroute(address)
}
