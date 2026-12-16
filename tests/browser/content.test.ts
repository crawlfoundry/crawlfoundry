import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { policy, startAudit } from '@crawlfoundry/core'
import { openDatabase } from '@crawlfoundry/database'
import { processAudit } from '@crawlfoundry/core/worker'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { standard } from '../setup.ts'
import { product } from './product.ts'

await test('content keeps examples and private text separate from the selected audit and its evidence', async () => {
  await using p = await product()
  const { site, page, click, visible, screens, dialog } = p
  const { a, owner } = site.fixture
  const inventory = site.origin + '/#/content?site=' + a
  const writes: string[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/workspaces/')) writes.push(request.url())
  })
  await page.goto(inventory)
  await visible('Beispieldaten · alpenrad.de')
  await visible('/magazin/gravelbike-test-2026/')
  assert.equal(await page.locator('tbody button').count(), 0)
  await screens('content-example')
  await click('Text prüfen')
  await dialog.getByLabel('Seitentitel (optional)').fill('Kleine Gärten')
  await dialog.getByLabel('Suchbegriff (optional)').fill('kleine Gärten')
  await dialog.getByLabel('Seitentext').fill('Kleine Gärten für die Stadt.')
  await click('Bewertung anzeigen')
  await visible('2 von 2 Kriterien erfüllt')
  await page.keyboard.press('Escape')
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
  await page.reload()
  await page.getByRole('button', { name: '/garten/', exact: true }).waitFor()
  assert.equal(await page.getByText('Beispieldaten · alpenrad.de').count(), 0)
  await page.route('**/audits/*/urls?*', (route) => route.abort(), { times: 1 })
  await click('Mit Befunden')
  await click('Erneut versuchen')
  const pageLink = page.getByRole('button', { name: '/garten/', exact: true })
  await pageLink.waitFor()
  await page.getByRole('row').filter({ has: pageLink }).getByText('Seitentitel fehlt').waitFor()
  await visible('Meta-Beschreibung fehlt')
  assert.ok(page.url().includes('kind=issues'))
  await screens('content-inventory')
  await pageLink.focus()
  await page.keyboard.press('Enter')
  await visible('6 von 7 Prüfungen ohne Befund')
  await visible('Seitentitel fehlt')
  await screens('content-detail')
  const selected = new URLSearchParams(page.url().split('?')[1])
  assert.ok(selected.get('url') && selected.get('report'))
  await click('Zum Content-Inventar')
  await pageLink.click()
  await click('Belege im Site Audit')
  await page.getByRole('heading', { name: 'Seitentitel fehlt' }).waitFor()
  const evidence = new URLSearchParams(page.url().split('?')[1])
  assert.equal(evidence.get('report'), selected.get('report'))
  assert.equal(evidence.get('url'), selected.get('url'))
  assert.equal(evidence.get('site'), a)
  selected.set('site', site.fixture.b)
  await page.goto(site.origin + '/#/content?' + selected.toString())
  await visible('Dieses Ziel ist nicht verfügbar')
  assert.equal(await page.getByText('/garten/', { exact: true }).count(), 0)
  assert.equal(await page.getByText('Beispieldaten · alpenrad.de').count(), 0)
  await page.goto(inventory + '&url=invalid')
  await visible('Dieses Ziel ist nicht verfügbar')
  assert.equal(await page.getByText('/garten/', { exact: true }).count(), 0)
  await page.evaluate(() => localStorage.setItem('cf.lang', 'en'))
  await page.reload()
  await visible('This destination is unavailable')
  await click('Back to content inventory')
  await visible('/garten/')
  await screens('content-en')
  p.clean()
})
