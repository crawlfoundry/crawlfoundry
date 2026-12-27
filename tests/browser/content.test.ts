import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { policy, startAudit } from '@crawlfoundry/core'
import { openDatabase } from '@crawlfoundry/database'
import { processAudit } from '@crawlfoundry/core/worker'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { standard } from '../setup.ts'
import { product } from './product.ts'

await test('content starts with the first audit and keeps private text separate from the selected audit and its evidence', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, visible, screens, dialog } = p
  const { a, owner } = site.fixture
  const inventory = site.origin + '/#/content?site=' + a
  const writes: string[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/workspaces/')) writes.push(request.url())
  })
  await page.goto(inventory)
  const empty = page.locator('main .empty-state')
  await empty.waitFor()
  await empty.getByRole('button').first().waitFor()
  assert.equal(await page.getByText(/Beispieldaten|gravelbike/).count(), 0)
  assert.equal(await page.locator('tbody button').count(), 0)
  await screens('content-empty')
  await click('Text prüfen')
  await dialog.getByLabel('Seitentitel (optional)').fill('Kleine Gärten')
  await dialog.getByLabel('Suchbegriff (optional)').fill('kleine Gärten')
  await dialog.getByLabel('Seitentext').fill('Kleine Gärten für die Stadt.')
  await click('Weiter')
  await visible('2 von 2 Kriterien erfüllt')
  await screens('content-check')
  await page.keyboard.press('Escape')
  await click('Verwerfen')
  await click('Text prüfen')
  assert.equal(await dialog.getByLabel('Seitentext').inputValue(), '')
  await page.keyboard.press('Escape')
  assert.deepEqual(writes, [])

  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  try {
    const { operationId } = await startAudit(site.db, owner, a, randomUUID(), standard)
    await processAudit(worker, sampleSource, operationId)
  } finally {
    await worker.close()
  }
  await page.goto(page.url())
  const list = page.getByRole('table').first()
  const row = (text: string) => list.getByRole('row').filter({ hasText: text })
  await row('/garten/').waitFor()
  assert.equal(await page.locator('main .empty-state').count(), 0)
  // A lost answer keeps the frame and comes back with one click.
  await page.route('**/content/opportunities', (route) => route.abort(), { times: 1 })
  await click('Alle Seiten')
  await click('Erneut versuchen')
  await row('/garten/').waitFor()
  assert.match(page.url(), /[?&]every=1/)
  await screens('content-inventory')
  // The keyboard opens the details beside the list, and the page from there.
  await row('/garten/').getByRole('button').first().focus()
  await page.keyboard.press('Enter')
  const detail = page.getByRole('region', { name: 'Ausgewählte Seite', exact: true })
  await detail.waitFor()
  await detail.getByRole('button', { name: 'Seite öffnen', exact: true }).focus()
  await page.keyboard.press('Enter')
  await page.locator('.cx-hero').waitFor()
  await screens('content-detail')
  // The page has its own readable address, the same after every audit.
  const address = new URL(page.url()).pathname
  const selected = /\/w\/garten-example\/content\/page\/(~[0-9a-f-]{36})$/.exec(address)
  assert.ok(selected)
  await click('Mehr')
  await page.getByRole('menuitem', { name: 'Im Site Audit öffnen', exact: true }).click()
  await page.locator('main .ax-finding-main').getByText('Seitentitel fehlt', { exact: true }).waitFor()
  // The evidence opens the same page of the same audit in the same website.
  assert.match(
    new URL(page.url()).pathname,
    new RegExp('/w/garten-example/audit/runs/\\d+/page/' + selected[1] + '$'),
  )
  await page.goto(site.origin + address.replace('/w/garten-example/', '/w/radhaus-example/'))
  await visible('Dieses Ziel ist nicht verfügbar')
  assert.equal(await page.getByText('/garten/', { exact: true }).count(), 0)
  assert.equal(await page.getByText('Beispieldaten · alpenrad.de').count(), 0)
  await page.goto(inventory + '&url=invalid')
  await visible('Dieses Ziel ist nicht verfügbar')
  assert.equal(await page.getByText('/garten/', { exact: true }).count(), 0)
  await page.evaluate(() => localStorage.setItem('cf.lang', 'en'))
  await page.reload()
  await visible('This destination is unavailable')
  await click('Back to opportunities')
  await click('All pages')
  await row('/garten/').waitFor()
  await screens('content-en')
  p.clean()
})
