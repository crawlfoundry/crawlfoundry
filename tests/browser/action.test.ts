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

await test('Action Center separates the preview, decision, queued recheck and actual outcome for the selected site', async () => {
  await using p = await product()
  const { site, page, click, visible, accept, screens } = p
  const root = site.origin + '/#/action?site=' + site.fixture.a
  const sample = 'Beispieldaten · alpenrad.de'
  await page.goto(root)
  await visible('Noch keine Arbeitspakete')
  await visible(sample)
  await screens('action-example')
  await page.setViewportSize({ width: 375, height: 840 })
  await click('Geplant 3')
  await visible('Monatsbericht Dezember')
  await click('In Arbeit 2')
  await visible('Interne Links zu /leasing/ ergänzen')
  await click('Agenten')
  await visible('Content-Agent')
  assert.equal(await page.locator('.ac-agents :is(input,button,select)').count(), 0)
  await screens('action-agents')
  await click('Wirkung')
  await visible(sample)
  await screens('action-search')
  await click('Plan')
  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  async function start(recheck = false) {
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
  await page.locator('.ac-board').getByText('Wartet', { exact: true }).waitFor()
  assert.equal(await page.getByText(sample, { exact: true }).count(), 0)
  await processAudit(worker, sampleSource, first, () => Date.now() - 86400000)
  await page
    .locator('.ac-board')
    .getByRole('button', { name: /Erledigt.*Site Audit/ })
    .waitFor()
  await click('Zum Site Audit')
  const created = page.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().endsWith('/work-packages'),
  )
  // The overview leads to the most urgent finding and its affected pages.
  await page.getByRole('button', { name: /Seitentitel fehlt.*Jetzt prüfen/ }).click()
  await page.getByRole('button', { name: /Arbeitspaket anlegen · Seitentitel fehlt/ }).click()
  const task = WorkPackage.parse(await (await created).json())
  await visible('Manuell umgesetzt')
  await page.goto(root)
  const taskCard = page.locator('.task-card')
  await taskCard.waitFor()
  await screens('action-work')
  await page.getByRole('button', { name: 'Zu prüfen · 1', exact: true }).click()
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-lane') === 'review')
  await taskCard.click()
  await page.getByLabel('Neuer Seitentitel').fill('Pflanzen im Sommer')
  await click('Beispiel speichern')
  await page.getByRole('button', { name: 'Manuell umgesetzt' }).click()
  await visible('Nachprüfung starten')
  const second = await start(true)
  await page.goto(root)
  await taskCard.getByText('Wartet', { exact: true }).waitFor()
  await page.setViewportSize({ width: 375, height: 840 })
  await page.getByRole('button', { name: 'Geplant · 1', exact: true }).click()
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-lane') === 'planned')
  await taskCard.getByText('Wartet', { exact: true }).waitFor()
  await page.setViewportSize({ width: 1440, height: 940 })
  await click('Läufe')
  await click('Wartet 1')
  await visible('Nachprüfung')
  assert.equal(await page.locator('.ac-runs tbody tr').count(), 1)
  // The run opens by its number. Only the API still names it by its ID.
  const openedSecond = page.waitForResponse((r) => r.url().includes(second) && r.ok())
  await click('Lauf öffnen')
  await openedSecond
  assert.ok(!page.url().includes(second))
  await page.locator('main').getByRole('button', { name: 'Action Center', exact: true }).click()
  await visible('Wartet 1')
  assert.equal(await page.locator('.ac-runs tbody tr').count(), 1)
  await processAudit(worker, sampleSource, second, Date.now)
  await click('Alle 2')
  await page.locator('.ac-runs').getByText('Behoben', { exact: true }).waitFor()
  await screens('action-runs')
  await click('Erledigt 2')
  await page.locator('.ac-runs').getByRole('button', { name: 'Behoben' }).click()
  await visible('Pflanzen im Sommer')
  await page.locator('main').getByRole('button', { name: 'Action Center', exact: true }).click()
  await visible('Erledigt 2')
  assert.match(page.url(), /status=completed/)
  await click('Wirkung')
  await visible('Wochenblatt')
  await visible('Ergebnisse der Nachprüfung')
  assert.equal(await page.getByText(sample, { exact: true }).count(), 0)
  await screens('action-impact')
  await page.locator('.ac-evidence').click()
  // The package appears by its number in the readable address.
  await page.waitForURL(/\/actions\/packages\/\d+(\?|$)/)
  assert.ok(!page.url().includes(task.packageId))
  await visible('Pflanzen im Sommer')
  await page.goBack()
  await visible('Wochenblatt')
  await page.goto(site.origin + '/#/org/aktivitaet?org=' + site.fixture.org)
  const log = page.locator('.org-history')
  await log.getByText('Arbeitspaket als umgesetzt markiert', { exact: true }).waitFor()
  await log.getByRole('combobox', { name: 'Website filtern' }).selectOption(site.fixture.a)
  await log.getByRole('combobox', { name: 'Ereignisart' }).selectOption('audit')
  await log.getByText('2 von 2 Einträgen').waitFor()
  // Entries are links to their run or package.
  const recheck = page.waitForResponse((r) => r.url().includes(second) && r.ok())
  await log.getByRole('link', { name: 'Nachprüfung angefordert · Erledigt' }).click()
  await recheck
  await click('Aktivität')
  await log.getByText('2 von 2 Einträgen').waitFor()
  assert.equal(await log.getByRole('combobox', { name: 'Website filtern' }).inputValue(), site.fixture.a)
  await log.getByRole('combobox', { name: 'Ereignisart' }).selectOption('work')
  await log.getByRole('link', { name: 'Arbeitspaket angelegt' }).click()
  await visible('Pflanzen im Sommer')
  await click('Aktivität')
  await log.getByText('2 von 2 Einträgen').waitFor()
  await log.getByRole('combobox', { name: 'Ereignisart' }).selectOption('all')
  await log.getByText('4 von 4 Einträgen').waitFor()
  await screens('organization-audits')
  await page.goto(
    site.origin + '/#/audit?site=' + site.fixture.a + '&ansicht=findings&rule=description_missing',
  )
  await page.getByRole('button', { name: /Arbeitspaket anlegen · Meta-Beschreibung fehlt/ }).click()
  await click('Ablehnen')
  await accept('Abbrechen')
  await visible('Manuell umgesetzt')
  await click('Ablehnen')
  await accept('Ablehnen')
  await visible('Abgelehnt')
  assert.equal(await page.getByRole('button', { name: 'Nachprüfung starten' }).count(), 0)
  await page.goto(root + '&action=wirkung')
  await visible('Wochenblatt')
  assert.equal(await page.locator('.ac-evidence').count(), 1)
  const declined = page.locator('.ac-week tbody tr').filter({ hasText: 'Abgelehnt' })
  assert.equal(await declined.getByRole('cell', { name: '1', exact: true }).count(), 1)
  await click('Sprache wechseln · EN')
  await visible('Weekly review')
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
  assert.equal(await page.locator('.task-card,.ac-evidence,.ac-board').count(), 0)
  await click('Try again')
  await visible('No rechecks yet')
  assert.equal(await page.locator('.ac-evidence').count(), 0)
  const reader = await p.context.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'reader' },
  })
  assert.equal(reader.status(), 200)
  await page.goto(root)
  await page.reload()
  // The reader on this device must not inherit the owner's language.
  await visible('Du hast Lesezugriff.')
  await click('Sprache wechseln · EN')
  await visible('You have read-only access.')
  assert.equal(await page.getByRole('button', { name: 'Run again' }).count(), 0)
  await taskCard.filter({ hasText: 'Fixed' }).click()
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
  assert.equal(await page.getByText('Example data · alpenrad.de', { exact: true }).count(), 0)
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
