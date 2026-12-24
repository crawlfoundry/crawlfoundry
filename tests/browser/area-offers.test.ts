import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AreaQuote, AreaScheduleCommand } from '@crawlfoundry/contracts/documents'
import { exampleRates } from '../keyword-orders.ts'
import { product } from './product.ts'

await test('local tracking confirms only a current preview and asks again on resume', async () => {
  const rates = exampleRates({
    channel: 'selfhost',
    serp10: '0.0006',
    validUntil: Date.now() + 14 * 86400000,
  })
  await using p = await product({ keywordRates: rates })
  const { page, site, click, accept, dialog, visible } = p
  const previews: string[] = []
  const confirmed: (string | undefined)[] = []
  const limits: (number | null)[][] = []
  const documents = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/documents/'
  await page.route(documents + 'preview-area-schedule', async (route) => {
    const response = await route.fetch()
    const quote = AreaQuote.parse(await response.json())
    assert.ok(quote.offerId)
    previews.push(quote.offerId)
    // Let the first preview expire in transit, without advancing the shared test server's clock.
    await route.fulfill({ response, json: previews.length === 1 ? { ...quote, validUntil: 1 } : quote })
  })
  page.on('request', (request) => {
    if (request.url() !== documents + 'change-area-schedule') return
    const body = AreaScheduleCommand.parse(request.postDataJSON())
    if (body.action === 'save') limits.push([body.capPerRunCents, body.capTotalCents])
    if (body.action === 'activate' || body.action === 'resume') confirmed.push(body.offerId)
  })
  await page.goto(site.origin + '/#/gebiet?site=' + site.fixture.a)
  await click('Messung planen')
  await dialog.getByLabel('Standort').fill('Berlin Mitte')
  await dialog.getByRole('textbox', { name: /Keywords/ }).fill('gärtnerei')
  await dialog.getByLabel('Max. Termine').fill('1')
  const total = dialog.getByLabel('Gesamthöchstbetrag (EUR)', { exact: true })
  await dialog.getByLabel('Höchstbetrag je Termin (EUR)', { exact: true }).fill('1,01')
  await total.fill('10000000')
  await accept('Preisvorschau prüfen')
  await dialog.getByText(/Höchstbeträge müssen gültige Beträge/).waitFor()
  assert.deepEqual(previews, [])
  await total.fill('9999999.99')
  await accept('Preisvorschau prüfen')
  const agree = dialog.getByLabel(/Ich bestätige den Preis/)
  const start = dialog.getByRole('button', { name: 'Testzeitplan aktivieren' })
  // An expired price can only be calculated again, not confirmed.
  await accept('Preis neu berechnen')
  await dialog.getByRole('button', { name: 'Preisvorschau prüfen' }).waitFor()
  assert.deepEqual(confirmed, [])
  await agree.check()
  await start.click()
  await dialog.waitFor({ state: 'hidden' })
  await visible('Berlin Mitte')
  assert.deepEqual(limits, [[101, 999_999_999]])
  assert.deepEqual(confirmed, [previews[1]])
  const schedule = page.getByRole('row').filter({ hasText: 'Berlin Mitte' })
  await schedule.getByRole('button', { name: 'Pausieren' }).click()
  await schedule.getByRole('button', { name: 'Fortsetzen' }).click()
  await agree.waitFor()
  assert.ok(!(await agree.isChecked()))
  await agree.check()
  await dialog.getByRole('button', { name: /^Fortsetzen · höchstens 0,0054\sUSD$/ }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(new Set(previews).size, 3)
  assert.deepEqual(confirmed, previews.slice(1))
  p.clean()
})
