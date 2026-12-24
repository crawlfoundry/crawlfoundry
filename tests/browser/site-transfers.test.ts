import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openDatabase } from '@crawlfoundry/database'
import { policy } from '@crawlfoundry/core'
import { account, add, submit, finish } from '../site-transfer.ts'
import { featureClient, ok } from '../features.ts'
import { pictures } from './browser.ts'
import { serveBundle } from './bundle.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { addClient } from './clients.ts'
import { product } from './product.ts'

await test('two organizations review an actual website transfer and a former tab loses the site', async () => {
  await using app = await product(undefined, undefined, undefined, { open: false })
  const { site, page, dialog, click, accept, screens } = app
  const { b, foreignOrg } = site.fixture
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
  const press = async (name: string) => target.getByRole('button', { name, exact: true }).click()
  const access = (id: string) => site.origin + '/#/einstellungen?site=' + id + '&s=zugriff'
  const settings = site.origin + '/#/org/einstellungen?org=' + foreignOrg
  const client = await featureClient(site, 'owner')
  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  // What the website holds, while the receiving owner creates the code in the other browser.
  const fill = async () => {
    const job = await submit(client, a)
    const report = await finish(worker, client, a, job)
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
        b,
      ),
    )
    return { job, report }
  }
  const issue = async () => {
    await target.goto(settings)
    await press('Empfangscode erstellen')
    const code = await receiverDialog.getByLabel('Empfangscode', { exact: true }).inputValue()
    assert.match(code, /^[A-Za-z0-9_-]{43}$/)
    assert.ok(!target.url().includes(code))
    await verifyLayout(target, 'one-time code')
    await accessibility(target)
    await receiverDialog.getByText('Schließen', { exact: true }).click()
    await target.reload()
    await target.getByRole('button', { name: 'Code zurückziehen' }).waitFor()
    assert.equal(await target.getByLabel('Empfangscode', { exact: true }).count(), 0)
    await press('Dunkle Darstellung')
    await press('Sprache wechseln · EN')
    await target.getByRole('button', { name: 'Revoke code' }).waitFor()
    return code
  }
  const [{ job, report }, code] = await Promise.all([fill(), issue()])
  const preview = async (id: string) => {
    await page.goto(access(id))
    await click('Website übergeben')
    const field = dialog.getByLabel('Empfangscode')
    assert.equal(await field.getAttribute('type'), 'password')
    await field.fill(code.slice(0, 40))
    await dialog.getByText(/allen 43 Zeichen/).waitFor()
    assert.ok(await dialog.getByRole('button', { name: 'Ziel prüfen' }).isDisabled())
    await field.fill(code)
    await accept('Ziel prüfen')
    await dialog.getByText('Atelier West', { exact: true }).waitFor()
    assert.ok(!page.url().includes(code))
  }
  await preview(b)
  await dialog.getByText('Übergabe derzeit nicht möglich').waitFor()
  assert.equal(await dialog.getByRole('button', { name: 'Übergabe anbieten' }).count(), 0)
  await dialog.getByText('Schließen', { exact: true }).click()
  await preview(a)
  await dialog.getByText('Atelier West', { exact: true }).click()
  await dialog.getByText(foreignOrg, { exact: true }).waitFor()
  await dialog.getByText('Atelier West', { exact: true }).click()
  await dialog.getByText(/Seitenlimit 17/).waitFor()
  await dialog.getByText('transfer.example', { exact: true }).waitFor()
  const offer = dialog.getByRole('button', { name: 'Übergabe anbieten' })
  await dialog.getByRole('checkbox', { name: /Ich bestätige das Ziel/ }).check()
  assert.ok(await offer.isDisabled())
  await dialog.getByRole('checkbox', { name: /1 Keyword/ }).check()
  assert.ok(await offer.isDisabled())
  await dialog.getByRole('checkbox', { name: /1 statische HTML-Prüfung/ }).check()
  await screens('site-transfer-offer')
  await page.evaluate(() => {
    document.documentElement.style.zoom = '2'
  })
  await verifyLayout(page, 'site transfer 200% zoom')
  await offer.click()
  await page.evaluate(() => {
    document.documentElement.style.zoom = ''
  })
  await page.getByText(/Die Übergabe an Atelier West ist offen/).waitFor()
  await page.goto(site.origin + '/#/einstellungen?site=' + a)
  await page.getByText('Für diese Website sind Änderungen während der Übergabe pausiert.').waitFor()
  assert.equal(await page.getByRole('button', { name: 'Angaben ändern' }).count(), 0)
  await page.getByRole('link', { name: 'Übergabe ansehen', exact: true }).click()
  await page.getByText(/Die Übergabe an Atelier West ist offen/).waitFor()
  await press('Review transfer')
  await receiverDialog.getByText(/Page limit 17/).waitFor()
  assert.doesNotMatch(
    await receiverDialog.innerText(),
    /Blumensamen|Bisheriger interner Name|Private Notiz/,
  )
  const acceptSite = receiverDialog.getByRole('button', { name: 'Accept transfer' })
  await receiverDialog.getByRole('checkbox', { name: /1 keyword/ }).check()
  assert.ok(await acceptSite.isDisabled())
  await receiverDialog.getByRole('checkbox', { name: /I confirm the source/ }).check()
  assert.ok(await acceptSite.isDisabled())
  await receiverDialog.getByRole('checkbox', { name: /1 static HTML audit/ }).check()
  for (const width of [1440, 1024, 768, 375]) {
    await target.setViewportSize({ width, height: 800 })
    await verifyLayout(target, 'review ' + width)
    if (pictures && (width === 1440 || width === 375))
      await target.screenshot({
        path: '.agent-work/staging/browser/site-transfer-inbox-' + width + '.png',
      })
  }
  await accessibility(target)
  // The new access reaches the page before the answer does. The page starts anew and still
  // leads to the received website.
  await target.route(
    '**/site-transfers',
    async (route) => {
      const response = await route.fetch()
      await receiverDialog.waitFor({ state: 'hidden' })
      await route.fulfill({ response })
    },
    { times: 1 },
  )
  await acceptSite.click()
  await receiverDialog.waitFor({ state: 'hidden' })
  await target
    .getByRole('main')
    .getByRole('button', { name: 'transfer.example', exact: true })
    .first()
    .waitFor()
  await page.getByText('Dieses Ziel ist nicht verfügbar', { exact: true }).waitFor()
  assert.doesNotMatch(await page.getByRole('main').innerText(), /Bisheriger interner Name|Atelier West/)
  await target.goto(site.origin + '/#/einstellungen?site=' + a)
  await target.getByRole('button', { name: 'Edit details' }).click()
  assert.equal(await target.getByLabel('Website name').inputValue(), 'transfer.example')
  // The received audit opens with its finding and the button for a work package.
  const receipt = (tab: typeof target) =>
    tab.getByRole('button', {
      name: /(Create work package|Arbeitspaket anlegen) · (Missing page title|Seitentitel fehlt)/,
    })
  await target.goto(
    site.origin + '/#/audit?site=' + a + '&report=' + report + '&ansicht=findings&rule=title_missing',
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
  await receiverDialog.getByText(/permanently ends access for the entire team/).waitFor()
  await receiverDialog.getByRole('button', { name: 'Cancel' }).click()
  await press('Change language · DE')
  await target.goto(site.origin + '/#/einstellungen?site=' + a)
  const customer = target.getByRole('region', { name: 'Kunde', exact: true })
  const select = receiverDialog.getByRole('combobox', { name: /^(Neuer )?Kunde$/ })
  await customer.getByRole('button', { name: 'Kunden zuordnen' }).click()
  await select.selectOption({ label: 'Floristik' })
  const warning = receiverDialog.getByText(/verliert das gesamte Team dauerhaft den Zugriff/)
  await warning.waitFor()
  await verifyLayout(target, 'received audit assignment')
  await accessibility(target)
  await receiverDialog.getByRole('button', { name: 'Kunden zuordnen' }).click()
  await receiverDialog.waitFor({ state: 'hidden' })
  await retained
    .getByText(/^(This destination is unavailable|Dieses Ziel ist nicht verfügbar)$/)
    .waitFor({ timeout: 23000 })
  assert.equal(await receipt(retained).count(), 0)
  await target.reload()
  await customer.getByRole('button', { name: 'Zuordnung ändern' }).click()
  await select.selectOption('')
  await receiverDialog.getByRole('button', { name: 'Zuordnung aufheben' }).waitFor()
  assert.equal(await warning.count(), 0)
  await receiverDialog.getByRole('button', { name: 'Abbrechen' }).click()
  await target.goto(site.origin + '/#/audit?site=' + a + '&report=' + report)
  await target.getByText('Dieses Ziel ist nicht verfügbar', { exact: true }).waitFor()
  assert.equal(await receipt(target).count(), 0)
  await page.goto(access(b))
  await page.getByRole('button', { name: 'Website übergeben', exact: true }).waitFor()
  assert.deepEqual(errors, [])
  app.clean()
})
