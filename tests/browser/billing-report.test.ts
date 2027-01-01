import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { policy, startAudit } from '@crawlfoundry/core'
import { openDatabase } from '@crawlfoundry/database'
import { euro, standard } from '../setup.ts'
import { completeBillingAudit } from '../billing-audit.ts'
import { accessibility, verifyLayout, windowEverywhere } from './checks.ts'
import { product } from './product.ts'
import { switchLanguage } from './language.ts'

await test('an owner limits daily spending, reviews the original customer and exports a spreadsheet-safe monthly simulation', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, visible, dialog, accept } = p
  const { org, owner, a, customerA, customerB } = site.fixture
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => db.end())
  await db.query("UPDATE app.customer SET name='=SUM(1,2)' WHERE id=$1", [customerA])
  await db.query("UPDATE app.customer SET name='Beta' WHERE id=$1", [customerB])
  await db.query('UPDATE billing.wallet SET balance=1000,price=100 WHERE organization_id=$1', [org])
  await page.goto(site.origin + '/#/org/guthaben?org=' + org)
  await click('Tageslimit festlegen')
  const amount = dialog.getByLabel('Tageslimit in EUR')
  const save = dialog.getByRole('button', { name: 'Speichern' })
  await amount.fill('1,001')
  assert.ok(await save.isDisabled())
  await amount.fill('1,00')
  await accept('Speichern')
  await page.getByRole('button', { name: 'Tageslimit ändern' }).waitFor()
  const { operationId } = await startAudit(site.db, owner, a, randomUUID(), standard, euro)
  await page.goto(page.url())
  await visible('Tageslimit erreicht')
  await click('Tageslimit ändern')
  await amount.fill('0,99')
  assert.ok(await save.isDisabled())
  await accept('Abbrechen')

  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  cleanup.defer(() => worker.close())
  await completeBillingAudit(worker, operationId, 80)
  await page.goto(page.url())
  await page.getByText(/Mindestens 80 %/).waitFor()
  const byClient = page.locator('details').filter({ hasText: 'Nach heutiger Kundenzuordnung' })
  await byClient.locator('summary').click()
  await byClient.getByText('=SUM(1,2)', { exact: true }).waitFor()
  await byClient.getByText(/0,80\s*€/).waitFor()
  await byClient.locator('summary').click()
  // Every website names its client. The statement opens on top.
  const clients = page.locator('.fd-clients')
  await clients.getByText('Beta', { exact: true }).waitFor()
  await click('Abrechnung erstellen')
  const panel = dialog
  const customer = panel.getByRole('combobox', { name: 'Kunde' })
  await customer.selectOption(customerA)
  await panel.getByLabel('Aufschlag in %').fill('20')
  await click('Monat auswerten')
  await panel.getByText(/0,96\s*€/).waitFor()
  await windowEverywhere(page, 'kundenabrechnung')
  assert.equal(await panel.locator('tbody tr').count(), 1)
  for (const width of [1440, 768, 375]) {
    await page.setViewportSize({ width, height: 900 })
    await verifyLayout(page, 'Client billing ' + width)
    // No column is so narrow that a word breaks in the middle.
    const broken = await panel.locator('table :is(th, td)').evaluateAll((cells) =>
      cells.flatMap((cell) => {
        const words: string[] = []
        const texts = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
        while (texts.nextNode()) {
          const node = texts.currentNode
          for (const word of (node.textContent ?? '').matchAll(/[^\s-]+/g)) {
            const range = document.createRange()
            range.setStart(node, word.index)
            range.setEnd(node, word.index + word[0].length)
            if (range.getClientRects().length > 1) words.push(word[0])
          }
        }
        return words
      }),
    )
    assert.deepEqual(broken, [], 'Client billing ' + width)
    if (width !== 768) await accessibility(page)
  }
  const downloading = page.waitForEvent('download')
  await click('Monatsabrechnung als CSV')
  const file = await downloading
  assert.match(file.suggestedFilename(), /^crawl-foundry-statement-\d{4}-\d{2}\.csv$/)
  const stream = await file.createReadStream()
  let content = ''
  stream.setEncoding('utf8')
  for await (const chunk of stream) content += String(chunk)
  assert.ok(content.includes(`"'=SUM(1,2)"`))
  assert.ok(content.includes('"20","96"'))
  assert.doesNotMatch(content, /radhaus|Beta|example|receipt|actor/)
  let downloaded = false
  page.on('download', () => {
    downloaded = true
  })
  await db.query("UPDATE app.customer SET name='Alpha' WHERE id=$1", [customerA])
  await click('Monatsabrechnung als CSV')
  await visible('Die Abrechnung hat sich geändert. Prüfe die neuen Beträge vor dem Export.')
  assert.equal(downloaded, false)
  // The markup is kept for the next statements of this client, and of no other one.
  await accept('Zurück')
  await click('Aufschlag merken')
  const kept = page.getByRole('status').filter({ hasText: 'Aufschlag gemerkt' })
  await kept.getByRole('button', { name: 'Schließen' }).click()
  await panel.getByRole('button', { name: 'Aufschlag merken' }).waitFor({ state: 'detached' })
  await customer.selectOption(customerB)
  assert.equal(await panel.getByLabel('Aufschlag in %').inputValue(), '')
  await customer.selectOption(customerA)
  assert.equal(await panel.getByLabel('Aufschlag in %').inputValue(), '20')
  await click('Monat auswerten')
  await panel.getByText(/0,96\s*€/).waitFor()
  await accept('Zurück')
  await customer.selectOption(customerB)
  assert.equal(await panel.getByText(/0,96/).count(), 0)
  assert.equal(await panel.getByLabel('Aufschlag in %').inputValue(), '')
  await click('Monat auswerten')
  await visible('Keine abgerechneten Aufträge in diesem Monat')
  await accept('Zurück')
  const markup = panel.getByLabel('Aufschlag in %')
  for (const value of ['0', '']) {
    await markup.fill(value)
    await click('Aufschlag merken')
    await kept.getByRole('button', { name: 'Schließen' }).click()
    await customer.selectOption(customerA)
    assert.equal(await markup.inputValue(), '20')
    await customer.selectOption(customerB)
    assert.equal(await markup.inputValue(), value)
  }
  await click('Monat auswerten')
  await visible('Keine abgerechneten Aufträge in diesem Monat')
  await page.setViewportSize({ width: 1440, height: 940 })
  await accept('Schließen')
  await accept('Verwerfen')
  await switchLanguage(page, 'EN')
  await visible('Client billing')
  await page.getByRole('button', { name: 'Change daily limit' }).waitFor()
  await verifyLayout(page, 'Client billing EN')
  p.clean()
})
