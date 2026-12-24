import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AreaScheduleCommand } from '@crawlfoundry/contracts/documents'
import { exampleRates } from '../keyword-orders.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'

const link =
  'https://www.google.com/maps/place/Example+Garden/@52.5,13.3,17z/data=!3m1!4b1!4m6!3m5!1s0x47a851c6540a7b8f:0x1f!8m2!3d52.51!4d13.4'

await test('a Google Maps link and a confirmed price start a measurement of that place', async () => {
  const rates = exampleRates({
    channel: 'selfhost',
    serp10: '0.0006',
    validUntil: Date.now() + 14 * 86400000,
  })
  await using p = await product({ keywordRates: rates }, undefined, undefined, { open: false })
  const { page, site, click, accept, dialog } = p
  const activated: AreaScheduleCommand[] = []
  page.on('request', (request) => {
    if (!request.url().endsWith('/documents/change-area-schedule')) return
    activated.push(AreaScheduleCommand.parse(request.postDataJSON()))
  })
  await page.goto(site.origin + '/#/gebiet?arSurface=maps&site=' + site.fixture.a)
  await click('Messung planen')
  // Without a place nothing can be priced.
  await accept('Preisvorschau prüfen')
  await dialog.getByText('Wähle zuerst dein Unternehmen.').waitFor()
  await accept('Unternehmen wählen')
  const reference = dialog.getByLabel('Link aus Google Maps oder Name')
  await reference.fill(link)
  assert.equal(await dialog.getByLabel('Name des Unternehmens').inputValue(), 'Example Garden')
  await verifyLayout(page, 'maps-business')
  await accept('Übernehmen')
  await dialog.getByText('Example Garden', { exact: true }).waitFor()
  await dialog.getByLabel('Standort').fill('Berlin Mitte')
  await dialog.getByRole('textbox', { name: /Keywords/ }).fill('gärtnerei')
  await dialog.getByLabel('Max. Termine').fill('1')
  await accept('Preisvorschau prüfen')
  const start = dialog.getByRole('button', { name: 'Testzeitplan aktivieren' })
  await start.waitFor()
  // 25 points at 0.0006 USD. The own account sees dollars to the last decimal.
  await dialog.getByText('0,015 USD', { exact: true }).first().waitFor()
  await dialog.getByText(/Auch Punkte und Suchen ohne Treffer werden berechnet/).waitFor()
  assert.ok(await start.isDisabled())
  await accessibility(page)
  await dialog.getByLabel(/Ich bestätige den Preis/).check()
  await start.click()
  await dialog.waitFor({ state: 'hidden' })
  await page.getByText('Google Maps · Example Garden').first().waitFor()
  assert.deepEqual(
    activated.map((command) => command.action),
    ['save', 'activate'],
  )
  const [saved] = activated
  assert.ok(saved?.action === 'save' && saved.config.grid !== 'point')
  assert.deepEqual([saved.config.surface, saved.config.grid], ['maps', '5x5'])
  assert.equal(saved.config.business?.cid, '31')
  // The address keeps the chosen kind of measurement, over a reload and the Back button.
  const path = () => new URL(page.url()).pathname
  const tabs = page.getByRole('navigation', { name: 'Lokale Rankings' })
  const chosen = tabs.locator('[aria-current="page"]')
  await page.reload()
  await chosen.getByText('Google Maps').waitFor()
  assert.match(path(), /\/local\/maps$/)
  await tabs.getByText('Organisch').click()
  await chosen.getByText('Organisch').waitFor()
  assert.match(path(), /\/local$/)
  await page.goBack()
  await chosen.getByText('Google Maps').waitFor()
  assert.match(path(), /\/local\/maps$/)
  p.clean()
})

await test('another business never keeps the position of the former one', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { page, site, click, accept, dialog } = p
  await page.goto(site.origin + '/#/gebiet?arSurface=maps&site=' + site.fixture.a)
  await click('Messung planen')
  const choose = async (address: string, name: string) => {
    await dialog.getByLabel('Link aus Google Maps oder Name').fill(address)
    await dialog.getByLabel('Name des Unternehmens').fill(name)
    await accept('Übernehmen')
    await dialog.getByText(name, { exact: true }).waitFor()
  }
  const more = dialog.getByText('Weitere Einstellungen')
  const lat = dialog.getByLabel('Breitengrad')
  const lon = dialog.getByLabel('Längengrad')
  await accept('Unternehmen wählen')
  await choose(link, 'Example Garden')
  await more.click()
  assert.deepEqual([await lat.inputValue(), await lon.inputValue()], ['52.51', '13.4'])
  assert.equal(await dialog.getByLabel('Standort').inputValue(), 'Example Garden')

  // The second one has no known position, so its fields are empty and open by themselves.
  await accept('Ändern')
  await choose('https://www.google.com/maps?cid=77', 'Second Shop')
  await lon.waitFor()
  assert.deepEqual([await lat.inputValue(), await lon.inputValue()], ['', ''])
  assert.equal(await dialog.getByLabel('Standort').inputValue(), 'Second Shop')
  // The section stays open from the first valid character to the last one.
  await lat.pressSequentially('52,5')
  await lon.pressSequentially('13,4')
  assert.equal(await lon.inputValue(), '13,4')
  assert.ok(await lon.isVisible())

  // A command for the search engine is explained before there is a price.
  await dialog.getByRole('textbox', { name: /Keywords/ }).fill('site:example.org')
  await accept('Preisvorschau prüfen')
  await dialog.getByText(/enthält einen Suchbefehl/).waitFor()

  // A saved business can be removed again. The form lets go of it as well.
  await accept('Ändern')
  await dialog.getByRole('radio', { name: /^Second Shop/ }).check()
  await accept('Entfernen')
  await dialog.getByRole('radio', { name: /^Second Shop/ }).waitFor({ state: 'detached' })
  assert.equal(await dialog.getByRole('radio', { name: /^Example Garden/ }).count(), 1)
  await accept('Abbrechen')
  await dialog.getByText('Noch keines gewählt').waitFor()
  p.clean()
})
