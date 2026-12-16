import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { policy, startAudit } from '@crawlfoundry/core'
import { complete, prepare } from '@crawlfoundry/core/worker'
import { openDatabase, work } from '@crawlfoundry/database'
import { euro, standard } from '../setup.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'

await test('an owner limits daily spending, reviews the original customer and exports a spreadsheet-safe monthly simulation', async () => {
  await using p = await product()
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
  await page.reload()
  await visible('Tageslimit erreicht')
  await click('Tageslimit ändern')
  await amount.fill('0,99')
  assert.ok(await save.isDisabled())
  await accept('Abbrechen')

  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  cleanup.defer(() => worker.close())
  const lease = await work.claim(worker, operationId, Date.now())
  assert.ok(lease)
  const step = await prepare(worker, lease, Date.now())
  assert.ok(step)
  await complete(worker, lease, Date.now(), {
    id: randomUUID(),
    effectId: step.effectId,
    charge: 80,
    metrics: { pagesChecked: 3, warningCount: 1, findingCount: 2, coverage: 'complete' },
  })
  await page.reload()
  await page.getByText(/Mindestens 80 %/).waitFor()
  const panel = page.locator('.billing-report')
  const customer = panel.getByRole('combobox', { name: 'Kunde' })
  await customer.selectOption(customerA)
  await panel.getByLabel('Aufschlag in %').fill('20')
  await click('Monat auswerten')
  await panel.getByText(/0,96\s*€/).waitFor()
  await panel.locator('summary').click()
  assert.equal(await panel.locator('tbody tr').count(), 1)
  for (const width of [1440, 768, 375]) {
    await page.setViewportSize({ width, height: 900 })
    await verifyLayout(page, 'Customer billing ' + width)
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
  await customer.selectOption(customerB)
  assert.equal(await panel.getByText(/0,96/).count(), 0)
  assert.equal(await panel.getByLabel('Aufschlag in %').inputValue(), '')
  await click('Monat auswerten')
  await visible('Keine abgerechneten Aufträge in diesem Monat')
  await page.setViewportSize({ width: 1440, height: 940 })
  await click('Sprache wechseln · EN')
  await visible('Customer billing')
  await visible('Change daily limit')
  await verifyLayout(page, 'Customer billing EN')
  p.clean()
})
