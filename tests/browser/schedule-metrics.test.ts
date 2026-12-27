// Keyword figures in the schedule dialog: which keywords they are, how old they may get and what
// buying them again costs.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { KeywordOrders } from '@crawlfoundry/contracts/keyword-orders'
import { SaveSchedule, SchedulePreviewInput } from '@crawlfoundry/contracts/schedules'
import { ok } from '../features.ts'
import { orderFixture } from '../keyword-orders.ts'
import { accessibility, stepsFit, windowEverywhere } from './checks.ts'
import { product } from './product.ts'

await test('figures of keywords are bought again on a schedule', async () => {
  await using p = await product(undefined, undefined, undefined, { simulateKeywords: true })
  const { page, site, dialog, click, clean } = p
  await using t = await orderFixture(undefined, site)
  let sent: SaveSchedule | undefined
  let asked: SchedulePreviewInput | undefined
  page.on('request', (request) => {
    if (request.url().endsWith('/automation/save')) sent = SaveSchedule.parse(request.postDataJSON())
    if (request.url().endsWith('/automation/preview'))
      asked = SchedulePreviewInput.parse(request.postDataJSON())
  })
  const forward = dialog.locator('.step-form .actions [type=submit]')
  const age = dialog.getByRole('combobox', { name: 'Neu kaufen, wenn älter als' })
  const open = async () => {
    await page.goto(site.origin + '/jobs/schedules')
    await click('Neuer Zeitplan')
    await dialog
      .getByRole('combobox', { name: 'Werkzeug', exact: true })
      .selectOption({ label: 'Kennzahlen' })
  }

  // Without figures there is nothing to keep current, and the dialog says where they come from.
  const targets = await t.add(['rosen pflegen', 'tulpen setzen'])
  await open()
  await dialog
    .getByText('Für keins deiner Keywords wurden bisher Kennzahlen gekauft.')
    .filter({ visible: true })
    .waitFor()
  assert.ok(await forward.isDisabled())
  await windowEverywhere(page, 'kennzahlen-leer')

  assert.equal((await t.order(await t.offer(targets))).status, 202)
  for (let n = 0; n < 100; n++) {
    const { orders } = KeywordOrders.parse(await ok(await t.user.call('keywords/orders')))
    if (orders.every(({ state }) => state === 'completed')) break
    await setTimeout(100)
  }
  await open()
  await dialog.getByRole('button', { name: 'Monatlich', exact: true, pressed: true }).waitFor()
  assert.equal(await age.inputValue(), '27')
  await age.selectOption({ label: '3 Monate' })
  await forward.and(page.locator(':enabled')).waitFor()
  await stepsFit(page, 'kennzahlen-neu')
  const buy = dialog.getByRole('button', { name: /^Kostenpflichtig aktivieren/, disabled: false })
  await buy.waitFor()
  assert.deepEqual(asked?.scope, { kind: 'metrics', olderThanDays: 90 })
  await accessibility(page)
  await buy.click()
  await dialog.waitFor({ state: 'detached' })
  assert.ok(sent && 'previewId' in sent)

  await page
    .getByRole('button', { name: /^Kennzahlen/ })
    .first()
    .click()
  await page.getByText('Älter als 90 Tage').first().waitFor()
  await page.getByRole('button', { name: 'Bearbeiten' }).first().click()
  await age.waitFor()
  assert.equal(await age.inputValue(), '90')
  await stepsFit(page, 'kennzahlen-aendern')
  clean()
})
