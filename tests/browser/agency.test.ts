import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { WorkPackage } from '@crawlfoundry/contracts/evidence'
import { importSite, policy, registerSite } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { openDatabase } from '@crawlfoundry/database'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'

await test('an editor flags an actual page, the owner verifies the fix and a customer sees only the approved outcome', async () => {
  await using p = await product()
  const { site, page, dialog, click, visible, accept, screens } = p
  const { org, owner, a, editor, reader } = site.fixture
  const domain = 'werkraum.example'
  const { workspaceId } = await registerSite(site.db, owner, a, {
    domain,
    organizationId: org,
    confirmed: true,
  })
  const browser = page.context().browser()
  assert.ok(browser)
  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  const errors: string[] = []
  const api = site.origin + '/api/v1'
  const grant = (userId: string, level: 'customer' | 'read' | 'edit') =>
    p.grant(userId, { role: 'member', scope: 'site', level, billing: false, targets: [workspaceId] })
  const visit = async (profile: 'editor' | 'reader', hash: string) => {
    const context = await browser.newContext({
      viewport: { width: 1024, height: 900 },
      serviceWorkers: 'block',
    })
    cleanup.defer(() => context.close())
    await context.route(
      (url) => url.origin !== site.origin && !['blob:', 'data:'].includes(url.protocol),
      (r) => r.abort('blockedbyclient'),
    )
    const login = await context.request.post(api + '/login', {
      headers: { origin: site.origin },
      data: { email: profile + '@demo.example', password: site.password },
    })
    assert.equal(login.status(), 200)
    const tab = await context.newPage()
    tab.setDefaultTimeout(13000)
    tab.on('pageerror', (e) => errors.push(e.message))
    tab.on('request', (req) => {
      const url = new URL(req.url())
      if (profile === 'reader' && url.pathname.startsWith('/api/v1/workspaces/'))
        errors.push('Customer requested workspace details')
    })
    await tab.goto(site.origin + '/#/' + hash)
    return tab
  }
  const corrected = 'Keramik aus der Werkstatt'
  const check = async (task?: WorkPackage) => {
    const html =
      '<html lang="de"><head>' +
      (task ? '<title>' + corrected + '</title>' : '') +
      '<meta name="description" content="Unsere Werkstatt"></head><body><h1>Keramik</h1></body></html>'
    const { operationId } = await importSite(site.db, owner, workspaceId, randomUUID(), {
      mode: 'export',
      pageLimit: 25,
      files: [{ path: '/', html }],
      ...(task && { packageId: task.packageId }),
    })
    await processAudit(worker, sampleSource, operationId)
  }

  await grant(editor.subject, 'edit')
  await grant(reader.subject, 'customer')
  await check()
  // The editor opens the finding in the audit, where its affected pages and the
  // button for a work package sit together.
  const editing = await visit(
    'editor',
    'audit?site=' + workspaceId + '&ansicht=findings&rule=title_missing',
  )
  const customer = await visit('reader', 'org/berichte?org=' + org)
  const portal = customer.getByRole('main')
  const empty = portal.getByText('Für dich sind noch keine Berichte freigegeben.')
  await empty.waitFor()
  const creation = editing.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().endsWith('/work-packages'),
  )
  await editing.getByRole('button', { name: /Arbeitspaket anlegen · Seitentitel fehlt/ }).click()
  const task = WorkPackage.parse(await (await creation).json())
  assert.equal(task.before.state, 'retained')
  assert.equal(task.before.snapshot?.source, 'export')
  assert.equal(task.decision, null)
  const decide = editing.getByRole('button', { name: 'Manuell umgesetzt', exact: true })
  await decide.waitFor()
  const taskLink = editing.url()
  assert.match(new URL(taskLink).pathname, /\/actions\/packages\/\d+$/)
  await grant(editor.subject, 'read')
  await decide.waitFor({ state: 'hidden', timeout: 22000 })
  await page.goto(taskLink)
  await click('Manuell umgesetzt')
  await visible('Nachprüfung starten')
  await check(task)
  await visible('Behoben')
  await visible(corrected)
  const evidence = api + '/workspaces/' + workspaceId + '/work-packages/' + task.packageId
  const verified = WorkPackage.parse(await (await editing.request.get(evidence)).json())
  assert.equal(verified.state, 'fixed')
  assert.equal(verified.before.state, 'retained')
  assert.equal(verified.after?.state, 'retained')
  assert.equal(verified.after.outcome, 'fixed')
  assert.equal(verified.before.auditId, task.before.auditId)
  assert.equal(verified.after.snapshot?.excerpt, corrected)
  assert.notEqual(verified.after.auditId, verified.before.auditId)
  assert.ok([403, 404].includes((await customer.request.get(evidence)).status()))

  // Website reports cover complete days up to yesterday. The fixture moves this
  // work back by one day, as if it had been done and rechecked yesterday.
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  try {
    const shift = [workspaceId, task.packageId, 86_400_000]
    await pg.query(
      'UPDATE data.work_package SET created_at=created_at-$3, decided_at=decided_at-$3, approved_at=approved_at-$3 WHERE workspace_id=$1 AND id=$2',
      shift,
    )
    await pg.query(
      'UPDATE data.evidence SET checked_at=checked_at-$3 WHERE workspace_id=$1 AND package_id=$2',
      shift,
    )
  } finally {
    await pg.end()
  }
  const title = 'Nachprüfung der Werkstatt'
  await page.goto(site.origin + '/#/berichte?site=' + workspaceId + '&entry=new')
  await page.getByRole('checkbox', { name: 'Erledigte Arbeiten' }).check()
  await page.getByLabel('Titel des Berichts').fill(title)
  // The letter design shows the first two figures, the ledger all of them.
  const article = page.getByRole('main').getByRole('article')
  await article.getByText('Im HTML-Export nachgeprüft', { exact: true }).waitFor()
  await page.getByRole('combobox', { name: 'Design' }).selectOption('ledger')
  await article.getByText('Im HTML-Export behoben', { exact: true }).waitFor()
  await click('Bericht speichern')
  await page.getByRole('button', { name: 'Für Kunden freigeben', exact: true }).waitFor()
  await customer.goto(customer.url())
  await empty.waitFor()
  await click('Für Kunden freigeben')
  await dialog.getByText(/Derzeit ist eine Person/).waitFor()
  await dialog.getByRole('checkbox').check()
  await accept('Diese Version freigeben')
  await visible('Für Kunden freigegeben')
  await screens('agency-proof')
  await customer.goto(customer.url())
  await portal.getByRole('button', { name: title, exact: true }).click()
  const report = portal.getByRole('article')
  await report.getByText('Im HTML-Export behoben', { exact: true }).waitFor()
  assert.match(await report.innerText(), /Im HTML-Export behoben\s+1/)
  assert.doesNotMatch(
    await report.innerText(),
    /Per HTTP bestätigt|Jana Wolf|Robin Keller|Keramik aus der Werkstatt|@demo\.example/,
  )
  assert.ok(!customer.url().includes(task.packageId) && !customer.url().includes(workspaceId))
  await customer.setViewportSize({ width: 375, height: 840 })
  await verifyLayout(customer, 'agency result')
  await accessibility(customer)
  await click('Freigabe aufheben')
  await accept('Zugriff beenden')
  await report.waitFor({ state: 'hidden', timeout: 23000 })
  assert.deepEqual(errors, [])
  p.clean()
})
