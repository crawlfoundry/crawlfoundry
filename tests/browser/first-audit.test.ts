import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { Accepted, Dashboard } from '@crawlfoundry/contracts/audit'
import { policy } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { installation, openDatabase } from '@crawlfoundry/database'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { samples } from '@crawlfoundry/worker/sample'
import { addClient } from './clients.ts'
import { product } from './product.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { switchLanguage, switchTheme } from './language.ts'

await test('a new organization site has a direct first audit in both views and keeps the selected period on return', async () => {
  await using p = await product()
  const { site, page, click, accept, dialog, visible, screens } = p
  let started = 0
  page.on('request', (req) => {
    if (req.method() === 'POST' && /\/(imports|audits)$/.test(req.url())) started++
  })
  const root = page.locator('.cu-root')
  const domain = 'katalog-nord.example'
  const first = root.getByRole('button', {
    name: 'Erste Prüfung · Eigener HTML-Export für ' + domain,
    exact: true,
  })
  const client = await addClient(page, site.origin, site.fixture.org, 'Katalog Nord', [])
  const overview = site.origin + '/o/studio-nord/clients?client=' + client + '&view=karten&period=7'
  await page.goto(overview)
  await page.getByRole('main').getByRole('button', { name: 'Website hinzufügen' }).first().click()
  const field = dialog.getByLabel('Adresse der Website', { exact: true })
  const add = dialog.getByRole('button', { name: 'Website hinzufügen' })
  await field.fill('https://localhost/shop')
  await visible(
    'Diese Adresse gibt es nur in einem internen Netz. Nimm die öffentliche Adresse der Website.',
  )
  assert.ok(await add.isDisabled())
  // A pasted address counts as its domain, which the dialog names before it is added.
  await field.fill('https://katalog-nord.example/shop')
  const found = dialog.getByRole('status').getByText(domain, { exact: true })
  await found.waitFor()
  assert.ok(await add.isEnabled())
  await field.fill(domain.toUpperCase())
  await found.waitFor()
  // A new website opens its first audit at once, the crawl waits for a click.
  await accept('Website hinzufügen')
  const crawl = page.locator('main').getByRole('button', { name: 'Neuer Crawl', exact: true })
  await crawl.waitFor()
  assert.equal(started, 0)
  await page.goto(overview)
  await first.waitFor()
  assert.equal(await root.locator('.cu-card').filter({ hasText: domain }).count(), 1)
  await screens('first-audit-cards')
  await first.press('Enter')
  // A site without a reachable origin starts with a crawl dialog that takes its HTML export.
  await crawl.waitFor()
  const dashboard = Dashboard.parse(
    await (await page.request.get(site.origin + '/api/v1/dashboard')).json(),
  )
  const created = dashboard.sites.find(
    (s) => s.organizationId === site.fixture.org && s.domain === domain,
  )
  assert.ok(created?.offline)
  assert.equal(created.slug, 'katalog-nord-example')
  assert.match(new URL(page.url()).pathname, /\/w\/katalog-nord-example\/audit$/)
  assert.equal(await dialog.count(), 0)
  assert.equal(started, 0)
  await page.goBack()
  await first.waitFor()
  assert.match(page.url(), /period=7/)
  assert.match(page.url(), /view=karten/)
  await click('Liste')
  await root.locator('table').getByText(domain, { exact: true }).waitFor()
  await screens('first-audit-list')
  await first.click()
  await crawl.waitFor()
  await screens('first-audit-entry')
  // Before the first audit the page shows its start state across the content width,
  // and it follows the space the navigation leaves.
  const width = () =>
    page
      .locator('main .empty-state')
      .evaluate((frame) => Math.round(frame.getBoundingClientRect().width))
  const wide = await width()
  await page.setViewportSize({ width: 1100, height: 900 })
  const narrow = await width()
  assert.ok(narrow < wide)
  await click('Navigation ausblenden')
  assert.ok((await width()) > narrow)
  await click('Navigation einblenden')
  assert.equal(await width(), narrow)
  await page.setViewportSize({ width: 1440, height: 940 })
  await crawl.click()
  const start = dialog.getByRole('button', { name: 'Crawl starten' })
  const ready = dialog.getByRole('button', { name: 'Crawl starten', disabled: false })
  const input = dialog.locator('input[type=file]')
  const mode = dialog.getByRole('combobox', { name: 'Quelle' })
  assert.ok(await start.isDisabled())
  await mode.selectOption('page')
  const valid = {
    name: 'start.html',
    mimeType: 'text/html',
    buffer: Buffer.from('<script>window.alert("never rendered")</script>'),
  }
  await input.setInputFiles(valid)
  await dialog.getByText(/1 Seite ausgewählt/).waitFor()
  await ready.waitFor()
  assert.doesNotMatch(await dialog.innerText(), /never rendered|start\.html/)
  await input.setInputFiles({ ...valid, buffer: Buffer.from([255]) })
  await dialog.getByRole('alert').getByText(/UTF-8/).waitFor()
  assert.ok(await start.isDisabled())
  assert.equal(await dialog.getByText(/1 Seite ausgewählt/).count(), 0)
  await screens('first-audit-invalid')
  await input.setInputFiles(valid)
  await accept('Auswahl entfernen')
  assert.ok(await start.isDisabled())
  await input.setInputFiles(valid)
  await dialog.getByText(/1 Seite ausgewählt/).waitFor()
  await mode.selectOption('folder')
  assert.ok(await start.isDisabled())
  await accept('Abbrechen')

  await page.goBack()
  await first.waitFor()
  await page.getByRole('main').getByRole('button', { name: 'Website hinzufügen' }).click()
  await field.fill(domain)
  await accept('Öffnen')
  await crawl.waitFor()
  await switchLanguage(page, 'EN')
  await switchTheme(page, 'dark')
  const english = page.locator('main').getByRole('button', { name: 'New crawl', exact: true })
  await english.click()
  await dialog.getByRole('combobox', { name: 'Source' }).selectOption('page')
  await input.setInputFiles(valid)
  await dialog.getByText(/1 page selected/).waitFor()
  await screens('first-audit-english')
  await page.setViewportSize({ width: 320, height: 680 })
  // Exercise enlarged text under the same CSP as the shipped application.
  const font = () => page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize))
  const before = await font()
  await page.evaluate(() => document.documentElement.style.setProperty('font-size', '125%', 'important'))
  try {
    assert.ok((await font()) > before)
    await verifyLayout(page, 'single file at 320px with larger text')
    assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await accessibility(page)
  } finally {
    await page.evaluate(() => document.documentElement.style.removeProperty('font-size'))
  }
  await accept('Cancel')
  await english.click()
  assert.ok(await dialog.getByRole('button', { name: 'Start crawl' }).isDisabled())
  assert.equal(await dialog.getByText(/1 page selected/).count(), 0)
  assert.equal(started, 0)

  await dialog.getByRole('combobox', { name: 'Source' }).selectOption('page')
  await input.setInputFiles({ ...valid, buffer: Buffer.from('<h1>Winter catalogue</h1>') })
  await dialog.getByText(/1 page selected/).waitFor()
  const imported = page.waitForResponse(
    site.origin + '/api/v1/workspaces/' + created.workspaceId + '/imports',
  )
  await accept('Start crawl')
  assert.equal((await imported).status(), 202)
  await dialog.waitFor({ state: 'detached' })
  // The started run shows its queue state and can be cancelled.
  await page.getByRole('button', { name: 'Cancel audit', exact: true }).first().waitFor()
  await page.locator('.audit-screen').getByRole('button', { name: 'Queued', exact: true }).waitFor()
  await page.goBack()
  await root.getByText(domain, { exact: true }).waitFor()
  assert.equal(await root.getByRole('button', { name: /First audit/ }).count(), 0)
  assert.equal(started, 1)
  p.clean()
})

await test('an approved HTTPS lab shows the exact test origin and disables the audit on profile loss', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, accept, dialog, visible, screens } = p
  await using clean = new AsyncDisposableStack()
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  clean.defer(() => admin.end())
  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  clean.defer(() => worker.close())
  const profile = await authorizedHttps(site, admin, worker)
  await page.goto(site.origin + '/#/audit?site=' + site.fixture.a)
  // The confirm dialog names the source of the audit next to the target.
  await click('Website prüfen')
  await dialog.getByText(/· Isoliertes HTTPS-Labor$/).waitFor()
  await dialog.getByText(profile.origin, { exact: true }).waitFor()
  await dialog.getByText(/freigegebenen HTTPS-Testwebsite/).waitFor()
  assert.equal(await dialog.locator('input[type=file]').count(), 0)
  await screens('first-audit-https')
  await accept('Abbrechen')
  await installation.heartbeat(worker, true, true)
  await visible('HTTPS-Labor nicht verfügbar')
  assert.equal(await page.getByRole('button', { name: 'Website prüfen' }).count(), 0)
  assert.doesNotMatch(await page.locator('body').innerText(), /HTML-Export ist nicht verbunden/)
  await switchLanguage(page, 'EN')
  await visible('HTTPS lab unavailable')
  await installation.heartbeat(worker, true, profile)
  await click('Audit website')
  await dialog.getByText(/· Isolated HTTPS lab$/).waitFor()
  const created = page.waitForResponse(site.origin + '/api/v1/workspaces/' + site.fixture.a + '/audits')
  await accept('Start audit')
  const response = await created
  assert.equal(response.status(), 202)
  const accepted = Accepted.parse(await response.json())
  await processAudit(
    worker,
    samples(undefined, ({ path, binding }) => {
      assert.equal(binding?.approvalId, profile.approvalId)
      return Promise.resolve({ ok: true, path, status: 200, redirects: 0, html: '<h1>Test</h1>' })
    }),
    accepted.operationId,
  )
  await page.getByRole('button', { name: 'Run again', exact: true }).waitFor()
  assert.ok(!(await page.locator('body').innerText()).includes(profile.approvalId))
  p.clean()
})

await test('an isolated HTTP preview has no import picker and is gated by availability and permission', async () => {
  await using p = await product()
  const { site, page, click, accept, dialog, visible, screens } = p
  let available = true
  let allowed = true
  let started = 0
  page.on('request', (req) => {
    if (req.method() === 'POST' && /\/(imports|audits)$/.test(req.url())) started++
  })
  // Only the local dashboard read is simulated. Never configure a target or start a fetch.
  await page.route(site.origin + '/api/v1/dashboard', async (route) => {
    const response = await route.fetch({ maxRedirects: 0 })
    const dashboard = Dashboard.parse(await response.json())
    const example = dashboard.sites.find((s) => s.workspaceId === site.fixture.a)
    assert.ok(example)
    example.origin = 'http://garten.example'
    example.httpReady = available
    example.canStart = allowed
    await route.fulfill({ response, json: dashboard })
  })
  await page.goto(site.origin + '/#/audit?site=' + site.fixture.a)
  await click('Website prüfen')
  await dialog.getByText(/· Isolierte HTTP-Vorschau$/).waitFor()
  await dialog.getByText('http://garten.example', { exact: true }).waitFor()
  assert.equal(await dialog.locator('input[type=file]').count(), 0)
  await screens('first-audit-preview')
  await accept('Abbrechen')
  available = false
  await page.reload()
  await visible('HTTP-Vorschau nicht verfügbar')
  assert.equal(await page.getByRole('button', { name: 'Website prüfen' }).count(), 0)
  allowed = false
  await page.reload()
  // Without edit rights the start state says so in place of the button.
  await page
    .locator('main .empty-state')
    .getByRole('heading', { name: 'Prüfen braucht Bearbeitungsrechte' })
    .waitFor()
  assert.equal(await page.getByRole('button', { name: 'Website prüfen' }).count(), 0)
  assert.equal(started, 0)
  p.clean()
})
