import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openDatabase } from '@crawlfoundry/database'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { policy } from '@crawlfoundry/core'
import { account, add, submit, finish } from '../site-transfer.ts'
import { featureClient, ok } from '../features.ts'
import { pictures } from './browser.ts'
import { serveBundle } from './bundle.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { addClient } from './clients.ts'
import { product } from './product.ts'
import { switchLanguage, switchTheme } from './language.ts'

await test('a website moves to another organization with a code and the word of both owners', async () => {
  await using app = await product(undefined, undefined, undefined, { open: false })
  const { site, page, dialog, click, accept, screens } = app
  const { foreignOrg } = site.fixture
  const a = await add(await account(site, 'owner'), 'transfer.example')
  const browser = app.context.browser()
  assert.ok(browser)
  const receiver = await browser.newContext({
    serviceWorkers: 'block',
    viewport: { width: 1440, height: 940 },
  })
  const errors: string[] = []
  await serveBundle(receiver, site.origin)
  // No name but the local one resolves (product.ts). A route for that would turn off the cache.
  receiver.on('request', (req) => {
    const url = new URL(req.url())
    if (!['blob:', 'data:'].includes(url.protocol) && url.origin !== site.origin)
      errors.push('Unexpected request')
  })
  const login = await receiver.request.post(site.origin + '/api/v1/login', {
    headers: { origin: site.origin },
    data: { email: 'other@demo.example', password: site.password },
  })
  assert.equal(login.status(), 200)
  const target = await receiver.newPage()
  target.on('pageerror', (e) => errors.push(e.message))
  target.setDefaultTimeout(20_000)
  const receiverDialog = target.getByRole('dialog')
  const general = (id: string) => site.origin + '/#/einstellungen?site=' + id
  const client = await featureClient(site, 'owner')
  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  // What the website holds.
  const job = await submit(client, a)
  await finish(worker, client, a, job)
  await ok(
    await client.call(
      'settings',
      {
        name: 'Bisheriger interner Name',
        language: 'de',
        market: 'DE',
        pageLimit: 17,
        crawl: { rendering: 'auto', maxDepth: null, exclude: [] },
        revision: 0,
      },
      a,
    ),
  )
  await ok(
    await client.call(
      'keywords/import',
      {
        market: 'DE',
        language: 'de',
        device: 'desktop',
        location: null,
        engine: 'google',
        source: 'manual',
        list: 'Frühling',
        tracked: true,
        maximumCents: 0,
        entries: [{ phrase: 'Blumensamen', topic: 'Garten' }],
      },
      a,
    ),
  )
  await ok(
    await client.call(
      'documents/save',
      {
        id: crypto.randomUUID(),
        title: 'Private Notiz',
        version: null,
        maximumCents: 0,
        body: {
          kind: 'report',
          period: { from: '2026-03-01', to: '2026-03-02' },
          intro: 'Team',
          sections: [{ heading: 'Audit', date: '2026-03-02', text: 'Notes', source: 'Report' }],
        },
      },
      a,
    ),
  )

  const tile = page.getByRole('listitem').filter({ hasText: 'Übergeben' })
  const code = async () => {
    const shown = await dialog.getByText(/^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/).innerText()
    assert.ok(!page.url().includes(shown))
    return shown
  }
  await page.goto(general(a))
  await click('Übergeben')
  await dialog.getByText('1 Keyword und 1 Audit', { exact: true }).waitFor()
  await dialog.getByText('Dokumente, Aufgaben und gekaufte Suchwerte', { exact: true }).waitFor()
  await screens('site-handover-review')
  await page.evaluate(() => {
    document.documentElement.style.zoom = '2'
  })
  await verifyLayout(page, 'site handover 200% zoom')
  await page.evaluate(() => {
    document.documentElement.style.zoom = ''
  })
  await accept('Code erstellen')
  const lost = await code()
  await screens('site-handover-code')
  await accept('Fertig')
  await tile.getByText(/^Wartet auf den Empfänger/).waitFor()
  // The code is shown once. A new one ends it.
  await tile.getByRole('button', { name: 'Ansehen' }).click()
  await dialog.getByText(/^Der Code war nur einmal sichtbar/).waitFor()
  assert.equal(await dialog.getByText(lost).count(), 0)
  await accept('Neuen Code erstellen')
  await dialog.getByText('Der bisherige Code gilt dann nicht mehr.').waitFor()
  await accept('Neuen Code erstellen')
  const valid = await code()
  assert.notEqual(valid, lost)

  // The receiving owner opens the link of the lost code first.
  await target.goto(site.origin + '/#handover=' + lost)
  await receiverDialog.getByText(/^Dieser Code gilt nicht/).waitFor()
  assert.ok(!target.url().includes(lost.slice(0, 4)))
  await verifyLayout(target, 'refused handover code')
  await accessibility(target)
  await receiverDialog.getByRole('button', { name: 'Abbrechen' }).click()
  await switchTheme(target, 'dark')
  await switchLanguage(target, 'EN')
  await target.getByRole('main').getByRole('button', { name: 'Add website' }).first().click()
  await receiverDialog.getByRole('button', { name: 'Take over with code' }).click()
  const field = receiverDialog.getByLabel('Handover code')
  // Typed by hand: no dashes and no capital letters.
  await field.fill(valid.replaceAll('-', ' ').toLowerCase().slice(0, 12))
  assert.ok(await receiverDialog.getByRole('button', { name: 'Next' }).isDisabled())
  await field.fill(valid.replaceAll('-', ' ').toLowerCase())
  assert.equal(await field.inputValue(), valid)
  await receiverDialog.getByRole('button', { name: 'Next' }).click()
  await receiverDialog.getByRole('heading', { name: 'Take over transfer.example' }).waitFor()
  await receiverDialog.getByText('1 keyword and 1 audit', { exact: true }).waitFor()
  assert.doesNotMatch(await receiverDialog.innerText(), /Blumensamen|Private Notiz/)
  for (const width of [1440, 1024, 768, 375]) {
    await target.setViewportSize({ width, height: 800 })
    await verifyLayout(target, 'take over ' + width)
    if (pictures && (width === 1440 || width === 375))
      await target.screenshot({
        path: '.agent-work/staging/browser/site-handover-take-' + width + '.png',
      })
  }
  await accessibility(target)
  await target.setViewportSize({ width: 1440, height: 940 })
  await receiverDialog.getByRole('button', { name: 'Take over', exact: true }).click()
  await receiverDialog.getByText(/now confirms once more/).waitFor()
  await verifyLayout(target, 'waiting for the current owner')

  // The open window tells who accepted, without a reload and without moving a button.
  await dialog.getByText(/von Atelier West möchte sie übernehmen/).waitFor()
  await accept('Fertig')
  await tile.getByRole('button', { name: 'Bestätigen' }).click()
  await dialog.getByText(/von Atelier West möchte die Website übernehmen/).waitFor()
  await screens('site-handover-confirm')
  await accept('Endgültig übergeben')
  await page.getByText('transfer.example gehört jetzt zu Atelier West.').waitFor()
  await page.getByText('Hole die Website zuerst aus dem Archiv zurück.').waitFor()

  // The new access loads the page of the other side again. The news outlives that.
  await target.getByText(/^transfer\.example is here/).waitFor()
  assert.equal(await receiverDialog.count(), 0)
  await target.getByRole('link', { name: 'Open website' }).click()
  await target.waitForURL(/\/w\/transfer/)
  const dashboard = await receiver.request.get(site.origin + '/api/v1/dashboard')
  const received = Dashboard.parse(await dashboard.json()).sites.find(
    (s) => s.domain === 'transfer.example',
  )
  assert.ok(received && received.workspaceId !== a)
  const moved = received.workspaceId
  const report = received.receivedAudits?.[0] ?? ''
  await target.goto(general(moved))
  await target.getByRole('heading', { name: 'Bisheriger interner Name' }).waitFor()
  // The received audit opens with its finding and the button for a work package.
  const receipt = (tab: typeof target) =>
    tab.getByRole('button', {
      name: /(Create work package|Arbeitspaket anlegen) · (Missing page title|Seitentitel fehlt)/,
    })
  await target.goto(
    site.origin +
      '/#/audit?site=' +
      moved +
      '&report=' +
      report +
      '&ansicht=findings&rule=title_missing',
  )
  await receipt(target).first().waitFor()
  assert.ok(!(await target.getByRole('main').innerText()).includes(job))
  const retained = await receiver.newPage()
  retained.on('pageerror', (e) => errors.push(e.message))
  await retained.goto(target.url())
  await receipt(retained).first().waitFor()

  // Both entry points must warn before the new client severs the receipt.
  await addClient(target, site.origin, foreignOrg, 'Floristik', [])
  await target.goto(site.origin + '/#/org/kunden?org=' + foreignOrg)
  await target.locator('.db-client').getByText('Floristik', { exact: true }).waitFor()
  await target.getByRole('main').getByRole('button', { name: 'Assign client' }).click()
  await receiverDialog
    .getByRole('combobox', { name: 'Website', exact: true })
    .selectOption({ label: 'transfer.example' })
  await receiverDialog
    .getByRole('combobox', { name: 'Client', exact: true })
    .selectOption({ label: 'Floristik' })
  await receiverDialog.getByRole('button', { name: 'Next' }).click()
  await receiverDialog.getByText(/permanently ends access for the entire team/).waitFor()
  await receiverDialog.getByRole('button', { name: 'Close' }).click()
  await receiverDialog.getByRole('button', { name: 'Discard', exact: true }).click()
  await switchLanguage(target, 'DE')
  await target.goto(general(moved))
  await target.getByRole('button', { name: 'Kunde ändern' }).click()
  const row = target.getByRole('form', { name: 'Kunde' })
  const select = row.getByRole('combobox', { name: 'Kunde' })
  await select.selectOption({ label: 'Floristik' })
  const warning = row.getByText(/verliert das gesamte Team dauerhaft den Zugriff/)
  await warning.waitFor()
  await verifyLayout(target, 'received audit assignment')
  await accessibility(target)
  await row.getByRole('button', { name: 'Speichern' }).click()
  await row.waitFor({ state: 'hidden' })
  await retained
    .getByText(/^(This destination is unavailable|Dieses Ziel ist nicht verfügbar)$/)
    .waitFor({ timeout: 23000 })
  assert.equal(await receipt(retained).count(), 0)
  await target.reload()
  await target.getByRole('button', { name: 'Kunde ändern' }).click()
  await select.selectOption('')
  await row
    .getByText(/Zugriff/)
    .first()
    .waitFor()
  assert.equal(await warning.count(), 0)
  await row.getByRole('button', { name: 'Abbrechen' }).click()
  await target.goto(site.origin + '/#/audit?site=' + moved + '&report=' + report)
  await target.getByText('Dieses Ziel ist nicht verfügbar', { exact: true }).waitFor()
  assert.equal(await receipt(target).count(), 0)
  assert.deepEqual(errors, [])
  app.clean()
})
