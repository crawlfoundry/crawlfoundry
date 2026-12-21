import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { startAudit } from '@crawlfoundry/core'
import { euro, standard } from '../setup.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'

await test('organization usage, balance, keyboard details and filtered local CSV', async () => {
  await using t = await product()
  const { site, page, visible } = t
  const { owner, org, a, b } = site.fixture
  const main = page.locator('main')
  const history = main.locator('.funds-history')
  const csv = history.getByRole('button', { name: 'CSV exportieren' })
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => db.end())
  await page.goto(site.origin + '/#/org/guthaben?org=' + org)
  await visible('Noch kein Verbrauch')
  const header = page.locator('header .header-funds')
  await header.waitFor()
  assert.doesNotMatch(await header.innerText(), /€/)
  // Without billing there is no balance to buy. Spending limits still read in euros,
  // because paid providers cost money either way.
  assert.doesNotMatch(await main.innerText(), /Aufladen|Kaufen/)
  assert.doesNotMatch(
    await main.evaluate((el) => {
      const copy = el.cloneNode(true) as HTMLElement
      copy.querySelectorAll('.funds-limits').forEach((limits) => limits.remove())
      return copy.textContent ?? ''
    }),
    /€/,
  )
  assert.equal(await csv.count(), 0)
  await startAudit(site.db, owner, b, randomUUID(), standard)
  await page.reload()
  await history.locator('summary').getByText('Auftrag angenommen', { exact: true }).waitFor()
  assert.doesNotMatch(await history.innerText(), /€|Preisversion/)
  await db.query('UPDATE billing.wallet SET balance=1000,price=100 WHERE organization_id=$1', [org])
  await db.query("INSERT INTO billing.budget VALUES ($1,'organization',$2,'cents','daily',800)", [
    randomUUID(),
    org,
  ])
  const { operationId } = await startAudit(site.db, owner, a, randomUUID(), standard, euro)
  await page.reload()
  await main.getByRole('heading', { name: 'Guthaben und Verbrauch', exact: true }).waitFor()
  await visible('Verbrauchsgrenzen')
  assert.match(await main.innerText(), /9,00\s*€/)
  await header.filter({ hasText: /9,00\s*€/ }).waitFor()
  await page.getByRole('link', { name: /Verfügbar 9,00\s*€/ }).waitFor()
  assert.equal(await history.locator('tbody tr').count(), 2)
  await history.getByRole('combobox', { name: 'Buchungsart' }).selectOption('capture')
  await visible('Keine passenden Einträge')
  assert.ok(await csv.isDisabled())
  await t.click('Filter zurücksetzen')
  const entry = history.locator('summary').first()
  await entry.press('Enter')
  await history.getByText(operationId, { exact: true }).waitFor()
  for (const width of [1440, 1024, 768, 375]) {
    await page.setViewportSize({ width, height: 900 })
    await verifyLayout(page, 'organization funds ' + width)
    assert.ok(await header.isVisible())
    await page.getByRole('link', { name: /Verfügbar 9,00\s*€/ }).waitFor()
    assert.equal(await header.locator('strong').isVisible(), width > 1008)
    if (width === 1440 || width === 375) await accessibility(page)
  }
  await history.getByRole('combobox', { name: 'Zeitraum' }).selectOption('month')
  await history.getByRole('combobox', { name: 'Buchungsart' }).selectOption('reserve')
  await history.getByRole('combobox', { name: 'Website' }).selectOption(a)
  await history.locator('tbody tr').nth(1).waitFor({ state: 'detached' })
  assert.equal(await history.locator('tbody tr').count(), 1)
  const download = page.waitForEvent('download')
  await csv.click()
  const file = await download
  assert.match(file.suggestedFilename(), /^crawl-foundry-ledger-\d{4}-\d{2}-\d{2}\.csv$/)
  const stream = await file.createReadStream()
  let content = ''
  stream.setEncoding('utf8')
  for await (const chunk of stream) content += String(chunk)
  assert.equal(content.trim().split('\n').length, 2)
  assert.ok(content.includes(operationId))
  assert.ok(content.includes('Betrag in EUR-Cent'))
  assert.match(content, /"100","1"/)
  assert.doesNotMatch(content, /radhaus|atelier|Abbuchung|Freigabe/)
  t.clean()
})
