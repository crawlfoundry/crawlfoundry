// Who answers is chosen in the window that buys: one AI alone, some or all of them. Exactly the
// chosen one is ordered, for the amount on the button, and the choice stays with the website.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { VisibilityAction, VisibilityState } from '@crawlfoundry/contracts/visibility'
import { Client } from 'pg'
import { featureClient, ok } from '../features.ts'
import { simulatedSuppliers } from '../visibility-suppliers.ts'
import { windowEverywhere, windowFits } from './checks.ts'
import { product } from './product.ts'

await test('a measurement asks only the chosen AI for the amount on its button', async () => {
  const suppliers = simulatedSuppliers()
  const providers: Record<string, unknown> = { visibility: suppliers.config }
  await using p = await product(providers)
  const { site, page, dialog } = p
  const { a, org } = site.fixture
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  try {
    await pg.query('UPDATE billing.wallet SET balance=5000 WHERE organization_id=$1', [org])
  } finally {
    await pg.end()
  }
  const owner = await featureClient(site, 'owner')
  for (const text of ['Wer baut Hochbeete?', 'Was kostet ein Hochbeet?'])
    await ok(
      await owner.call('documents/save', {
        id: randomUUID(),
        version: null,
        maximumCents: 0,
        title: text,
        body: { kind: 'prompt', text, brand: 'GartenHaus', market: 'DE', language: 'de', tracked: true },
      }),
    )
  // What the server asks for every choice, and what is ordered in the end.
  const quoted = new Map<string, number>()
  const ordered: string[][] = []
  await page.route('**/visibility-runs', async (route) => {
    const input = VisibilityAction.parse(route.request().postDataJSON())
    if (input.action === 'run-batch') ordered.push(input.providers)
    const response = await route.fetch()
    const { quote } = VisibilityState.parse(await response.json())
    if (quote)
      quoted.set(
        quote.lines.map((line) => line.provider).join(),
        quote.totalMaximumCents + quote.approval.externalMaximumCents,
      )
    return route.fulfill({ response })
  })

  await page.goto(site.origin + '/#/ki/tracking?site=' + a)
  // The head and the middle of the empty page lead to the same window. Neither names a price.
  const open = page.getByRole('button', { name: 'Jetzt messen', exact: true })
  await page.getByText('2 Fragen sind bereit').waitFor()
  assert.equal(await open.count(), 2)
  await open.last().click()
  const box = (name: string) => dialog.getByRole('checkbox', { name })
  const only = (name: string) => dialog.getByRole('button', { name: 'Nur ' + name, exact: true })
  const all = dialog.getByRole('checkbox', { name: 'Alle', exact: true })
  const buy = dialog.getByRole('button', { name: /messen$/u, disabled: false })
  const buyFor = async (key: string) => {
    await buy.waitFor()
    const cents = quoted.get(key)
    assert.ok(cents, key)
    const amount = (cents / 100).toLocaleString('de', { minimumFractionDigits: 2 })
    assert.equal(
      (await buy.innerText()).replace(/\s+/gu, ' ').trim(),
      `Für höchstens ${amount} € messen`,
    )
  }
  const height = async () => (await dialog.boundingBox())?.height
  await dialog.getByText(/^2 Fragen, etwa /u).waitFor()
  await only('Gemini').click()
  await buyFor('gemini')
  const before = await height()
  await all.check()
  await buyFor('openai,gemini')
  assert.equal(await height(), before)
  await windowEverywhere(page, 'ki-messen')
  await page.setViewportSize({ width: 375, height: 812 })
  await windowFits(page, 'who answers on a phone')
  await page.setViewportSize({ width: 1440, height: 900 })
  // By keyboard as well.
  await only('ChatGPT').focus()
  await page.keyboard.press('Enter')
  assert.equal(await box('Gemini').isChecked(), false)
  // One always stays.
  assert.ok((await box('ChatGPT').isChecked()) && (await box('ChatGPT').isDisabled()))
  await buyFor('openai')
  assert.equal(await height(), before)
  assert.deepEqual(ordered, [])
  await buy.click()
  await dialog.waitFor({ state: 'hidden' })
  // The head follows the run, and its answers arrive on the same page.
  for (const text of ['Wer baut Hochbeete?', 'Was kostet ein Hochbeet?'])
    await page
      .locator('.kv-answers li')
      .filter({ hasText: text })
      .getByText('1 von 1', { exact: true })
      .waitFor()
  assert.deepEqual(ordered, [['openai']])
  assert.deepEqual(suppliers.calls, ['openai', 'openai'])

  // The next measurement starts with the same choice.
  await page.unrouteAll({ behavior: 'wait' })
  await page.reload()
  await open.click()
  await buyFor('openai')
  assert.equal(await box('Gemini').isChecked(), false)
  assert.ok(await box('ChatGPT').isChecked())
  p.clean()
})
