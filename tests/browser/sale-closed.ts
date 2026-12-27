import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { problemBody } from '@crawlfoundry/contracts/errors'
import type { Locator } from 'playwright'
import type { product } from './product.ts'

// The operator closes the sale between the preview and the consent. The local installation sells
// nothing from a wallet, so the browser gets the refusal of the Cloud and no purchase is sent.
// Without the sale nothing offers the same purchase while the reason stands there, only one way out.
export async function saleClosed(
  { page, dialog }: Pick<Awaited<ReturnType<typeof product>>, 'page' | 'dialog'>,
  confirm: Locator,
  // The reason stands inside the window that is already open, or in one of its own.
  inside = false,
) {
  const address = '**/visibility-runs'
  let refused = 0
  await page.route(address, async (route) => {
    const input = route.request().postDataJSON() as { action?: string }
    if (input.action !== 'run-batch') return route.continue()
    refused++
    // An invalid request changes nothing and carries the headers of a real answer.
    const response = await route.fetch({ postData: '{}' })
    assert.ok(!response.ok())
    const json = problemBody('conflict', randomUUID(), { reason: 'sale_closed' })
    return route.fulfill({ response, status: 409, json })
  })
  const text = 'Der Verkauf ist für mindestens einen der gewählten Anbieter gerade gesperrt.'
  await confirm.click()
  const alert = dialog.getByRole('alert')
  await alert.getByText(text).waitFor()
  assert.equal(await confirm.isDisabled(), true)
  await alert.getByRole('button', { name: 'Schließen', exact: true }).click()
  if (inside) await alert.waitFor({ state: 'detached' })
  else await dialog.waitFor({ state: 'detached' })
  assert.equal(await page.getByText(text).count(), 0)
  assert.equal(refused, 1)
  await page.unroute(address)
}
