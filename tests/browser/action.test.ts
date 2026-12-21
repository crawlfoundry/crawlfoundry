import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Accepted } from '@crawlfoundry/contracts/audit'
import { WorkList, WorkPackage } from '@crawlfoundry/contracts/evidence'
import { openDatabase } from '@crawlfoundry/database'
import { policy, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { product } from './product.ts'
import { standard } from '../setup.ts'

const month = new Intl.DateTimeFormat('de', { month: 'long', timeZone: 'UTC' }).format(Date.now())

await test('Action Center plans, opens, rechecks and removes the work of the selected site', async () => {
  await using p = await product()
  const { site, page, click, visible, accept, dialog, screens } = p
  const root = site.origin + '/#/action?site=' + site.fixture.a
  const tab = (name: string) => page.getByRole('link', { name, exact: true }).first().click()
  await page.goto(root)
  // An empty website shows the faded board, never example data.
  await visible('Noch keine Arbeitspakete')
  assert.doesNotMatch(await page.getByRole('main').innerText(), /alpenrad|Beispieldaten/)
  await screens('action-empty')
  await tab('Agenten')
  await visible('Noch keine Agenten')
  await click('Agenten einrichten')
  await visible('Wo deine Agenten arbeiten')
  await click('Weiter')
  // Self-hosted: own plans connect like any plan, no cloud labels.
  await visible('Noch nicht eingerichtet')
  assert.equal(await page.getByText(/Nur bei Self-Hosting|Kommt bald/).count(), 0)
  await click('Weiter')
  await visible('Stratege')
  await screens('action-setup')
  await page.getByRole('main').getByRole('button', { name: 'Agenten', exact: true }).click()
  await visible('Noch keine Agenten')
  await tab('Wirkung')
  // Without a single measurement the whole tab is one empty state.
  await visible('Noch keine Wirkung messbar')
  assert.equal(await page.locator('.ac-kpis, .ac-work').count(), 0)
  await tab('Läufe')
  await visible('Crawls und Nachprüfungen')
  await tab('Plan')
  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  async function start(recheck = false) {
    // The first check starts in the Site Audit, a recheck on the task page.
    if (!recheck) await page.goto(site.origin + '/#/audit?site=' + site.fixture.a)
    await click(recheck ? 'Nachprüfung starten' : 'Beispiel prüfen')
    const response = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/audits'),
    )
    await accept(recheck ? 'Nachprüfung starten' : 'Prüfung starten')
    const reply = await response
    assert.equal(reply.status(), 202)
    return Accepted.parse(await reply.json()).operationId
  }
  const first = await start()
  await processAudit(worker, sampleSource, first, () => Date.now() - 86400000)
  const findings = site.origin + '/#/audit?site=' + site.fixture.a + '&ansicht=findings&rule='
  await page.goto(findings + 'title_missing')
  const created = page.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().endsWith('/work-packages'),
  )
  await page.getByRole('button', { name: /Arbeitspaket anlegen · Seitentitel fehlt/ }).click()
  const task = WorkPackage.parse(await (await created).json())
  // The task page: evidence on the left, who works on it and the status beside it.
  await visible('Wer daran arbeitet')
  await page
    .getByText(/^Schritte und Übergaben/)
    .first()
    .waitFor()
  await visible('Gefunden von')
  // Example data exists only in the local demo and stays folded.
  await page.getByText('Beispiel bearbeiten', { exact: true }).click()
  await page.getByLabel('Neuer Seitentitel').fill('Pflanzen im Sommer')
  await click('Beispiel speichern')
  await click('Manuell umgesetzt')
  const second = await start(true)
  await page.goto(root)
  const card = page.locator('.task-card').filter({ hasText: 'Seitentitel fehlt' })
  await card.getByText('Nachprüfung läuft', { exact: true }).waitFor()
  await card.getByText('Site Audit', { exact: true }).waitFor()
  await screens('action-work')
  await page.setViewportSize({ width: 375, height: 840 })
  await page.getByRole('button', { name: 'Geplant 1', exact: true }).click()
  await card.getByText('Nachprüfung läuft', { exact: true }).waitFor()
  await page.setViewportSize({ width: 1440, height: 940 })
  await tab('Läufe')
  await click('Wartet 1')
  assert.equal(await page.locator('.ac-runs tbody tr').count(), 1)
  // The run opens by its number. Only the API still names it by its ID.
  const openedSecond = page.waitForResponse((r) => r.url().includes(second) && r.ok())
  await click('Lauf öffnen')
  await openedSecond
  assert.ok(!page.url().includes(second))
  await page.locator('main').getByRole('button', { name: 'Action Center', exact: true }).click()
  await visible('Wartet 1')
  await processAudit(worker, sampleSource, second, Date.now)
  await click('Alle 2')
  await page.locator('.ac-runs').getByText('Behoben', { exact: true }).waitFor()
  await screens('action-runs')
  await tab('Wirkung')
  await visible('Behoben im ' + month)
  await click('Vorher / nachher')
  const measured = page.locator('.ac-measures li').filter({ hasText: 'Seitentitel fehlt' })
  await measured.waitFor()
  await screens('action-impact')
  await measured.getByRole('button').first().click()
  // The package appears by its number in the readable address.
  await page.waitForURL(/\/actions\/packages\/\d+(\?|$)/)
  assert.ok(!page.url().includes(task.packageId))
  await visible('Pflanzen im Sommer')
  await page.goBack()
  await visible('Arbeit der Agenten')
  await page.goto(site.origin + '/#/org/aktivitaet?org=' + site.fixture.org)
  const log = page.locator('.org-history')
  await log.getByText('Arbeitspaket als umgesetzt markiert', { exact: true }).waitFor()
  await log.getByRole('combobox', { name: 'Ereignisart' }).selectOption('work')
  await log.getByRole('link', { name: 'Arbeitspaket angelegt' }).click()
  await visible('Pflanzen im Sommer')
  // The card menu removes a task with a reason.
  await page.goto(findings + 'description_missing')
  await page.getByRole('button', { name: /Arbeitspaket anlegen · Meta-Beschreibung fehlt/ }).click()
  await visible('Wer daran arbeitet')
  await page.goto(root)
  const other = page.locator('.task-card').filter({ hasText: 'Meta-Beschreibung fehlt' })
  await other.getByRole('button', { name: 'Weitere Aktionen für Meta-Beschreibung fehlt' }).click()
  await screens('action-menu')
  await page.getByRole('menuitem', { name: 'Entfernen' }).click()
  const remove = dialog.getByRole('button', { name: 'Aufgabe entfernen', exact: true })
  assert.ok(await remove.isDisabled())
  await dialog.getByText('Nicht relevant', { exact: true }).click()
  await screens('action-remove')
  await remove.click()
  await dialog.waitFor({ state: 'hidden' })
  // A removed task leaves the plan or stays without actions.
  await other.locator('.ac-more').waitFor({ state: 'detached' })
  await click('Sprache wechseln · EN')
  await tab('Impact')
  await visible('Agent work')
  await screens('action-english')
  const secondSite = site.origin + '/#/action?site=' + site.fixture.b + '&action=wirkung'
  await page.route(
    '**/workspaces/' + site.fixture.b + '/work-packages',
    async (route) => {
      const response = await route.fetch()
      const reply = WorkList.parse(await response.json())
      await route.fulfill({ response, json: { ...reply, packages: [task] } })
    },
    { times: 1 },
  )
  await page.goto(secondSite)
  await visible('The server returned an invalid response.')
  // The head stands while the packages fail.
  await page.getByRole('heading', { name: 'Action Center', exact: true }).waitFor()
  assert.equal(await page.locator('.task-card,.ac-measures,.ac-board').count(), 0)
  await click('Try again')
  await visible('No impact to measure yet')
  assert.equal(await page.locator('.ac-measures li').count(), 0)
  const reader = await p.context.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'reader' },
  })
  assert.equal(reader.status(), 200)
  await page.goto(root)
  await page.reload()
  // The reader on this device must not inherit the owner's language.
  await card.waitFor()
  assert.equal(await page.locator('.ac-more').count(), 0)
  await click('Sprache wechseln · EN')
  await page.locator('.task-card .ac-open').filter({ hasText: 'Missing page title' }).click()
  await visible('Pflanzen im Sommer')
  assert.equal(await page.getByRole('button', { name: 'Start recheck' }).count(), 0)
  const denied: string[] = []
  page.on('request', (req) => {
    if (req.url().includes('/workspaces/' + site.fixture.b + '/')) denied.push(req.url())
  })
  // An old address of a website the reader cannot open falls back to the dashboard,
  // like an unknown one, without asking that website for anything.
  await page.goto(secondSite)
  await page.waitForURL((url) => url.pathname === '/')
  await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor()
  assert.deepEqual(denied, [])
  assert.equal(await page.getByText('Pflanzen im Sommer').count(), 0)
  p.clean()
})

await test('run history keeps the site, cursor and status across navigation', async () => {
  await using p = await product()
  const { site, page, click } = p
  const { a, b, owner } = site.fixture
  const first = await startAudit(site.db, owner, a, crypto.randomUUID(), standard)
  for (let i = 0; i < 20; i++) await startAudit(site.db, owner, a, crypto.randomUUID(), standard)
  await startAudit(site.db, owner, b, crypto.randomUUID(), standard)
  await page.goto(site.origin + '/#/action?site=' + a + '&action=laeufe')
  await page.reload()
  await click('Wartet 21')
  const rows = page.locator('.ac-runs tbody tr')
  await rows.nth(19).waitFor()
  assert.equal(await rows.count(), 20)
  await click('Weiter')
  await rows.nth(1).waitFor({ state: 'detached' })
  await rows.first().waitFor()
  assert.equal(await rows.count(), 1)
  const url = page.url()
  assert.match(url, /status=queued/)
  assert.match(url, /position=after/)
  const opened = page.waitForResponse((r) => r.url().includes(first.operationId) && r.ok())
  await click('Lauf öffnen')
  await opened
  assert.ok(!page.url().includes(first.operationId))
  await page.locator('main').getByRole('button', { name: 'Action Center', exact: true }).click()
  await rows.first().waitFor()
  assert.equal(await rows.count(), 1)
  assert.equal(page.url(), url)
  await click('Alle 21')
  await rows.nth(19).waitFor()
  assert.doesNotMatch(page.url(), /position=|status=/)
  p.clean()
})
