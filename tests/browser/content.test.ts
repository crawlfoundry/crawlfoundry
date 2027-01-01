import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Opportunities } from '@crawlfoundry/contracts/agent/content'
import { contentOpportunities, policy, startAudit } from '@crawlfoundry/core'
import { openDatabase } from '@crawlfoundry/database'
import { processAudit } from '@crawlfoundry/core/worker'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { standard } from '../setup.ts'
import { product } from './product.ts'
import { back } from './shell.ts'

await test('a comparison link cannot read another website or fetch a page for a reader', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, context, visible } = p
  const { owner, a, b } = site.fixture
  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  try {
    const { operationId } = await startAudit(site.db, owner, a, randomUUID(), standard)
    await processAudit(worker, sampleSource, operationId)
  } finally {
    await worker.close()
  }
  const data = await contentOpportunities(site.db, owner, a, { scope: 'all' })
  const id = data.items.find((row) => row.url?.endsWith('/garten/'))?.pageId
  assert.ok(id)
  const link = (siteId: string) =>
    site.origin + '/#/content?site=' + siteId + '&coView=compare&url=' + id
  const field = page.getByLabel('Text oder Adresse deiner Seite')
  let reads = 0
  await page.route('**/content/check-address', (route) => {
    reads++
    return route.abort()
  })
  await page.goto(link(b))
  await visible('Die letzte Prüfung kennt diese Seite nicht mehr.')
  assert.equal(await field.count(), 0)
  assert.equal(await page.getByText('/garten/', { exact: true }).count(), 0)

  const reader = await context.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'reader' },
  })
  assert.ok(reader.ok())
  const score = '**/content/scores/' + id
  const release = Promise.withResolvers<void>()
  await page.route(score, async (route) => {
    await release.promise
    await route.continue()
  })
  try {
    const waiting = page.waitForRequest(score)
    await page.goto(link(a))
    await waiting
    assert.equal(await field.count(), 0)
  } finally {
    release.resolve()
  }
  await page.getByText(/^Seiten lesen darf nur, wer Content bearbeiten darf\./).waitFor()
  assert.match(await field.inputValue(), /\/garten\/$/)
  assert.ok(await page.getByRole('button', { name: 'Vergleichen', exact: true }).isDisabled())
  assert.equal(reads, 0)
  p.clean()
})

await test('content starts with the first audit and keeps private text separate from the selected audit and its evidence', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, visible, screens } = p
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
  const field = page.getByLabel('Text oder Adresse deiner Seite')
  await click('Text prüfen')
  assert.match(new URL(page.url()).pathname, /\/content\/compare$/)
  await field.fill('Kleine Gärten für die Stadt.')
  await click('Vergleichen')
  await click('Aufbau')
  await page.getByLabel('Seitentitel (optional)').fill('Kleine Gärten')
  await page.getByLabel('Suchbegriff (optional)').fill('kleine Gärten')
  await visible('2 von 2 Kriterien erfüllt')
  await screens('content-check')
  // The text went out once, for the comparison, and comes back for the next change.
  assert.deepEqual(
    writes.map((url) => url.split('/').at(-1)),
    ['check-text'],
  )
  await click('Bearbeiten')
  assert.equal(await field.inputValue(), 'Kleine Gärten für die Stadt.')
  await back(page, 'Content')
  await empty.waitFor()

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
  // Its menu leads to the comparison, which reads the page without another click.
  await page.route('**/content/check-address', (route) => route.abort(), { times: 1 })
  await click('Mehr')
  await page.getByRole('menuitem', { name: 'Mit Wissen vergleichen', exact: true }).click()
  await page.getByRole('button', { name: 'Erneut versuchen', exact: true }).waitFor()
  assert.equal(new URL(page.url()).pathname, address.replace('/page/', '/compare/'))
  assert.match(await field.inputValue(), /\/garten\/$/)
  // The own pages are one click away as well.
  const own = page.locator('main .kx-recent .kx-source')
  await own.first().waitFor()
  assert.ok((await own.count()) <= 4)
  // Reopening the comparison must resolve its address before accepting any text.
  await page.route('**/content/scores/*', (route) => route.abort(), { times: 1 })
  await page.route('**/content/check-address', (route) => route.abort(), { times: 1 })
  await page.reload()
  const retry = page.getByRole('button', { name: 'Erneut versuchen', exact: true })
  await retry.waitFor()
  assert.equal(await field.count(), 0)
  await retry.click()
  await field.waitFor()
  assert.match(await field.inputValue(), /\/garten\/$/)
  await retry.waitFor()
  await back(page, 'Seite')
  await page.locator('.cx-hero').waitFor()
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
  assert.equal(await page.getByText(/Beispieldaten · alpenrad\./).count(), 0)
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

  // A missing page has no score step. Both buttons must use the care endpoint.
  await page.evaluate(() => localStorage.setItem('cf.lang', 'de'))
  const taskId = randomUUID()
  const planned: unknown[] = []
  let missing: string | null = null
  await page.route('**/content/opportunities', async (route) => {
    const response = await route.fetch()
    const result = Opportunities.parse(await response.json())
    const item = result.items.find((item) => item.url?.endsWith('/garten/'))
    assert.ok(item?.pageId)
    missing = item.pageId
    item.next = null
    item.primary = 'gone'
    item.careAction = 'redirect'
    item.score = null
    item.left = false
    await route.fulfill({ response, json: result })
  })
  await page.route('**/content/page-tasks', async (route) => {
    planned.push(route.request().postDataJSON())
    const release = await page.locator('meta[name=cf-release]').getAttribute('content')
    const status = ['created', 'same', 'dismissed', 'created', 'same'][planned.length - 1]
    await route.fulfill({
      headers: { 'X-Crawl-Release': release ?? '' },
      json: { tasks: [{ id: missing, taskId, status }] },
    })
  })
  await page.reload()
  const broken = row('/garten/')
  await broken.getByRole('button').first().focus()
  await page.keyboard.press('Enter')
  await detail.getByRole('button', { name: 'In Planung' }).click()
  await visible('In die Planung übernommen.')
  await broken.getByRole('checkbox').check()
  const bar = page.getByRole('region', { name: 'Ausgewählte Seiten' })
  await bar.getByRole('button', { name: 'In Planung' }).click()
  await visible('0 angelegt, 1 schon vorhanden, 0 ohne offene Schritte, 0 fehlgeschlagen.')
  await detail.getByRole('button', { name: 'In Planung' }).click()
  await visible('Eine entfernte Aufgabe bleibt entfernt.')
  assert.deepEqual(planned, Array(3).fill({ pages: [missing] }))
  await detail.getByRole('button', { name: 'Seite öffnen', exact: true }).click()
  await visible('Weiterleitung prüfen')
  await click('In Planung')
  await visible('In die Planung übernommen.')
  await click('Mehr')
  const response = page.waitForResponse('**/content/page-tasks')
  await page.getByRole('menuitem', { name: 'In Planung', exact: true }).click()
  await response
  assert.deepEqual(planned, Array(5).fill({ pages: [missing] }))
  p.clean()
})
