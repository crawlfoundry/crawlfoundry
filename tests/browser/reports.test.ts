import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { ConnectResult } from '@crawlfoundry/contracts/sources'
import { featureClient, ok } from '../features.ts'
import { analyticsFixture } from '../tracking.ts'
import { product } from './product.ts'

// Core path of docs/reports.md: data board, create dialog with the page period, a
// frozen report behind a public link. Mail delivery is covered by the contract test.
await test('a report is created from stored data and opens through its public link', async () => {
  const { providers } = analyticsFixture()
  await using p = await product(providers, undefined, undefined, { open: false })
  const { site, page, click, visible, context } = p
  const root = site.origin + '/#/berichte?site=' + site.fixture.a
  const owner = await featureClient(site, 'owner')
  ConnectResult.parse(
    await ok(
      await owner.call('sources/connect', { request: randomUUID(), input: { provider: 'tracking' } }),
    ),
  )

  await page.setViewportSize({ width: 1568, height: 782 })
  await page.goto(root)
  const board = page.getByRole('list', { name: 'Datenstand der Quellen' })
  await board.waitFor()
  assert.equal(await board.getByRole('listitem').count(), 8)

  await page.getByRole('button', { name: 'Bericht erstellen', exact: true }).first().click()
  const dialog = page.getByRole('dialog')
  await dialog.waitFor()
  // The period uses the segments of every page. The dialog fits the window, only the
  // source list and the preview scroll.
  await dialog.getByRole('button', { name: '1 Monat', exact: true }).waitFor()
  const fit = await dialog.evaluate((node) => {
    const content = node.querySelector('.dialog-content')
    return {
      bottom: node.getBoundingClientRect().bottom <= innerHeight,
      content: !!content && content.scrollHeight <= content.clientHeight + 1,
    }
  })
  assert.deepEqual(fit, { bottom: true, content: true })
  await dialog.getByRole('button', { name: 'Nur Link', exact: true }).click()
  await dialog.getByRole('button', { name: 'Bericht erstellen', exact: true }).click()
  await visible('Bericht erstellt')
  const link = await page.getByLabel('Berichtslink', { exact: true }).inputValue()
  assert.match(link, /\/r\/[\w-]+#[\w-]+$/)

  await click('Bericht öffnen')
  await page.getByRole('main').getByRole('article').waitFor()

  const customer = await context.newPage()
  await customer.goto(link)
  await customer.getByRole('article').waitFor()
  assert.doesNotMatch(await customer.getByRole('article').innerText(), /alpenrad/i)
  await customer.close()
})
