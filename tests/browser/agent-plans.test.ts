import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Accepted, SiteImport } from '@crawlfoundry/contracts/audit'
import {
  actionPackage,
  createPackage,
  getAuditDetails,
  getOperation,
  importSite,
  policy,
  registerSite,
} from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { openDatabase } from '@crawlfoundry/database'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { product } from './product.ts'

await test('one approved agent recheck links the supplied export, run, task and private report', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, accept, dialog, visible, screens } = p
  const { org, a, owner } = site.fixture
  const domain = 'archiv.example'
  const { workspaceId } = await registerSite(site.db, owner, a, {
    organizationId: org,
    domain,
    confirmed: true,
  })
  const root = site.origin + '/#/action?site=' + workspaceId
  await page.goto(root)
  await visible('Richte zuerst dein Agententeam ein')
  assert.doesNotMatch(await page.getByRole('main').innerText(), /alpenrad|Claude|ChatGPT/)
  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  const html =
    '<html lang="de"><head><meta name="description" content="Ausstellung"></head><body><h1>Handwerk</h1></body></html>'
  const { operationId } = await importSite(site.db, owner, workspaceId, randomUUID(), {
    mode: 'export',
    pageLimit: 25,
    files: [{ path: '/', html }],
  })
  await processAudit(worker, sampleSource, operationId)
  const { auditId } = await getOperation(site.db, owner, workspaceId, operationId)
  assert.ok(auditId)
  const first = await getAuditDetails(site.db, owner, { workspaceId, auditId })
  const issue = first.pages.flatMap((p) => p.findings).find((f) => f.rule === 'title_missing')
  assert.ok(issue)
  const { packageId } = await createPackage(site.db, owner, workspaceId, {
    auditId,
    urlId: issue.urlId,
    rule: issue.rule,
  })
  // The new package arrives on the board with the Site Audit as its requester.
  // The site holds this one task.
  const card = page.locator('.task-card:has(.url-path)')
  await card.locator('.ac-by').getByText('Site Audit').waitFor()
  await screens('agent-plans-open')
  await card.locator('.ac-open').click()
  await click('Aufgabe öffnen')
  // The number of a new package loads once before the address changes.
  await page.waitForURL(/\/actions\/packages\/\d+$/)
  assert.ok(!page.url().includes(packageId))
  // Assigning is a small action under the person who implements the task.
  await click('Zuweisen')
  await dialog.getByRole('combobox', { name: 'Zuständig' }).selectOption({ label: owner.name })
  await dialog.getByRole('button', { name: 'Zuweisen', exact: true }).click()
  await visible('Freigabe steht aus')
  assert.equal(await page.getByRole('button', { name: 'Manuell umgesetzt' }).count(), 0)
  await click('Zur Umsetzung freigeben')
  await click('Manuell umgesetzt')
  await page.locator('.ac-status').getByText('Wartet auf den nächsten Crawl').waitFor()
  const requests: string[] = []
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/imports')) requests.push(r.url())
  })
  await click('Nachprüfung starten')
  await accept('Abbrechen')
  assert.equal(requests.length, 0)
  await click('Nachprüfung starten')
  await dialog.getByRole('combobox', { name: 'Quelle' }).selectOption('page')
  const approved = dialog.getByRole('button', { name: 'Nachprüfung starten' })
  assert.ok(await approved.isDisabled())
  await dialog.locator('input[type=file]').setInputFiles({
    name: 'index.html',
    mimeType: 'text/html',
    buffer: Buffer.from(html.replace('<head>', '<head><title>Handwerk im Winter</title>')),
  })
  await dialog.getByText(/1 Seite ausgewählt/).waitFor()
  assert.ok(await approved.isEnabled())
  assert.equal(requests.length, 0)
  const posted = page.waitForResponse((response) => response.url().endsWith('/imports'))
  await approved.click()
  const receipt = await posted
  assert.equal(receipt.status(), 202)
  const attempt = Accepted.parse(await receipt.json())
  const key = receipt.request().headers()['idempotency-key']
  assert.ok(key)
  const approvedFiles = SiteImport.parse(receipt.request().postDataJSON())
  assert.equal(approvedFiles.packageId, packageId)
  assert.deepEqual(await importSite(site.db, owner, workspaceId, key, approvedFiles), attempt)
  await assert.rejects(
    importSite(site.db, owner, workspaceId, key, {
      ...approvedFiles,
      files: [{ path: '/', html }],
    }),
    { code: 'conflict' },
  )
  await processAudit(worker, sampleSource, attempt.operationId)
  await visible('Behoben')
  assert.equal(requests.length, 1)
  const verified = await actionPackage(site.db, owner, { workspaceId, packageId })
  assert.equal(verified.state, 'fixed')
  assert.ok(verified.assignment?.approvedAt)
  await page.goto(root + '&action=laeufe')
  // The newest run is the approved recheck.
  const run = page.waitForResponse((r) => r.url().includes(attempt.operationId) && r.ok())
  await page
    .locator('.ac-runs tbody tr')
    .filter({ hasText: 'Behoben' })
    .getByRole('button', { name: 'Lauf öffnen' })
    .click()
  await run
  await click('Zum letzten Paketvergleich')
  await visible('Handwerk im Winter')
  const requestsToSources: string[] = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (
      path.startsWith('/api/v1/workspaces/') &&
      (request.method() !== 'GET' ||
        path !== '/api/v1/workspaces/' + workspaceId + '/work-packages/' + packageId)
    )
      requestsToSources.push(path)
  })
  await click('Nachprüfung im Bericht öffnen')
  // The recheck finished today. The task report covers the task's own days, so
  // it appears at once. The letter design shows the first two figures only.
  const document = page.getByRole('main').getByRole('article')
  await document.getByText('Im HTML-Export nachgeprüft', { exact: true }).waitFor()
  await page.getByRole('combobox', { name: 'Design' }).selectOption('ledger')
  await document.getByText('Im HTML-Export behoben', { exact: true }).waitFor()
  assert.doesNotMatch(await document.innerText(), /Handwerk im Winter|Robin Keller|Seitentitel fehlt/)
  assert.ok(!(await document.innerText()).includes(packageId))
  await screens('agent-plans-report')
  assert.deepEqual(requestsToSources, [])
  // The changed design is an unsaved edit, so leaving asks once.
  await click('Zum Arbeitspaket')
  await dialog.getByRole('button', { name: 'Verwerfen', exact: true }).click()
  await visible('Handwerk im Winter')
  const back = page.waitForResponse((r) => r.url().includes(attempt.operationId) && r.ok())
  await click('Prüflauf')
  await back
  await page.getByRole('main').getByRole('button', { name: 'Action Center', exact: true }).click()
  await page.locator('.ac-runs').waitFor()
  await page.goto(root)
  await card.getByText('Behoben', { exact: true }).waitFor()
  await click('Sprache wechseln · EN')
  await click('Dark theme')
  await card.getByText('Fixed', { exact: true }).waitFor()
  await screens('agent-plans-dark')
  assert.equal(requests.length, 1)
  const browser = page.context().browser()
  assert.ok(browser)
  const context = await browser.newContext({ serviceWorkers: 'block' })
  cleanup.defer(() => context.close())
  await context.route(
    (url) => url.origin !== site.origin && !['blob:', 'data:'].includes(url.protocol),
    (route) => route.abort('blockedbyclient'),
  )
  await p.grant(site.fixture.reader.subject, {
    role: 'member',
    scope: 'site',
    level: 'read',
    billing: false,
    targets: [workspaceId],
  })
  const login = await context.request.post(site.origin + '/api/v1/login', {
    headers: { origin: site.origin },
    data: { email: 'reader@demo.example', password: site.password },
  })
  assert.equal(login.status(), 200)
  const viewer = await context.newPage()
  viewer.setDefaultTimeout(20_000)
  await viewer.goto(root)
  await viewer.locator('.task-card .ac-open').first().click()
  await viewer.getByRole('button', { name: 'Aufgabe öffnen', exact: true }).click()
  await viewer.getByText('Handwerk im Winter', { exact: true }).waitFor()
  assert.equal(
    await viewer
      .getByRole('button', { name: /freigeben|Nachprüfung starten|im Bericht öffnen/ })
      .count(),
    0,
  )
  p.clean()
})
