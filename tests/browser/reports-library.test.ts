// Templates in the create dialog, files, mails for later, the trash and new recipients
// (docs/reports.md). The rules behind them are in tests/db/report-library.test.ts.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { Client } from 'pg'
import { ReportDeliveries } from '@crawlfoundry/contracts/shared-reports'
import { ConnectResult } from '@crawlfoundry/contracts/sources'
import { featureClient, ok } from '../features.ts'
import { analyticsFixture } from '../tracking.ts'
import { stepsFit, windowFits, windowSizes } from './checks.ts'
import { product } from './product.ts'

await test('a report starts from a template, becomes a file and comes back from the trash', async () => {
  const { providers } = analyticsFixture()
  await using p = await product(providers, undefined, undefined, { open: false })
  const { site, page } = p
  const { a, org, owner } = site.fixture
  const client = await featureClient(site, 'owner')
  ConnectResult.parse(
    await ok(
      await client.call('sources/connect', { request: randomUUID(), input: { provider: 'tracking' } }),
    ),
  )
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  try {
    await admin.query(
      `INSERT INTO app.report_recipient(workspace_id,organization_id,key,address,state,added_by,added_at)
       VALUES($1,$2,'neu@kunde.example','neu@kunde.example','waiting',$3,$4)`,
      [a, org, owner.subject, Date.now()],
    )
  } finally {
    await admin.end()
  }
  const folder = '.agent-work/staging/browser'
  await mkdir(folder, { recursive: true })
  const shot = (name: string) => page.screenshot({ path: `${folder}/reports-library-${name}.png` })
  // Every window fits without a scrollbar.
  const seen = async (name: string) => {
    for (const [width, height] of windowSizes) {
      await page.setViewportSize({ width, height })
      await shot(name + '-' + width)
      await windowFits(page, name + ' ' + width)
    }
    await page.setViewportSize({ width: 1440, height: 900 })
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(site.origin + '/#/berichte?site=' + a)
  const dialog = page.getByRole('dialog')
  const button = (name: string) => dialog.getByRole('button', { name, exact: true })

  // A connection named an address. A person decides once, then the notice is gone.
  await page.getByText('Ein neuer Empfänger wartet auf Bestätigung').waitFor()
  await shot('waiting')
  await page.getByRole('button', { name: 'Empfänger prüfen' }).click()
  await seen('recipients')
  await button('neu@kunde.example erlauben').click()
  await page.getByText('Ein neuer Empfänger wartet auf Bestätigung').waitFor({ state: 'detached' })

  // The sample website has no public address, so its look cannot be read. The form stays usable.
  await page.getByRole('button', { name: 'Branding', exact: true }).click()
  await dialog.getByLabel('Agenturname').fill('')
  assert.ok(await button('Weiter').isDisabled())
  await dialog.getByLabel('Agenturname').fill('Gartenagentur')
  await dialog.getByLabel('Absender-Name').fill('Garten & Partner')
  await seen('brand-1')
  await button('Weiter').click()
  await button('Aus der Website übernehmen').click()
  await dialog.getByText(/^Die Startseite von garten.example ließ sich nicht lesen/).waitFor()
  await seen('brand-2')
  await button('Speichern').click()
  await dialog.waitFor({ state: 'detached' })
  // Saved, and a website may take over what the organization set in one step.
  await page.getByRole('button', { name: 'Branding', exact: true }).click()
  await dialog.locator('input[value="Gartenagentur"]').waitFor()
  assert.equal(await dialog.getByLabel('Agenturname').inputValue(), 'Gartenagentur')
  await button('Diese Website').click()
  assert.equal(await dialog.getByLabel('Agenturname').count(), 0)
  await button('Speichern').waitFor()
  await seen('brand-taken')
  await button('Abbrechen').click()

  // The first template takes the settings of the open dialog.
  await page.getByRole('button', { name: 'Bericht erstellen', exact: true }).first().click()
  await button('Schlicht').or(button('Tabelle')).or(button('Karten')).first().waitFor()
  await dialog.getByRole('button', { name: 'Veränderungen', exact: true }).click()
  await dialog.getByRole('button', { name: 'Aktionen für die Vorlage' }).click()
  await page.getByRole('menuitem', { name: 'Als Vorlage speichern' }).click()
  await dialog.getByLabel('Name der Vorlage').fill('Monatsbericht')
  await seen('template-name')
  // Enter saves the name and stays in the step.
  await dialog.getByLabel('Name der Vorlage').press('Enter')
  const select = dialog.getByRole('combobox', { name: 'Vorlage' })
  await select.waitFor()
  await dialog.getByRole('option', { name: 'Monatsbericht' }).waitFor({ state: 'attached' })
  await shot('template')
  await button('Abbrechen').click()

  // Another report starts with it.
  await page.getByRole('button', { name: 'Bericht erstellen', exact: true }).first().click()
  await select.selectOption({ label: 'Monatsbericht' })
  const changes = dialog.getByRole('button', { name: 'Veränderungen', exact: true })
  assert.equal(await changes.getAttribute('aria-pressed'), 'true')
  await button('Weiter').click()
  await button('Weiter').click()
  await button('Nur Link').click()
  await dialog.getByRole('button', { name: 'Bericht erstellen', exact: true }).click()
  await button('Bericht öffnen').click()
  await page.getByRole('main').getByRole('article').waitFor()

  // The menu of the report: a file, a mail for later, the trash.
  const menu = async (name: string) => {
    await page.getByRole('button', { name: 'Weitere Aktionen für den Bericht' }).click()
    await page.getByRole('menuitem', { name, exact: true }).click()
  }
  const more = page.getByRole('button', { name: 'Weitere Aktionen für den Bericht' })
  // The new page comes to rest first.
  await more.evaluate(async (button) => {
    for (let calm = 0, at = 0; calm < 4; calm++) {
      const now = button.getBoundingClientRect().top
      if (now !== at) calm = 0
      at = now
      await new Promise((r) => setTimeout(r, 100))
    }
  })
  // Opened, but not painted before its place at the button is known.
  const first = await more.evaluate((button: HTMLButtonElement) => {
    button.click()
    const menu = button.nextElementSibling
    return menu && [menu.matches(':popover-open'), getComputedStyle(menu).visibility]
  })
  assert.deepEqual(first, [true, 'hidden'])
  await page.getByRole('menuitem', { name: 'HTML herunterladen' }).waitFor()
  const place = await more.evaluate((button) => {
    const menu = button.nextElementSibling?.getBoundingClientRect()
    const own = button.getBoundingClientRect()
    return menu && [Math.round(menu.top - own.bottom), Math.round(menu.right - own.right)]
  })
  assert.deepEqual(place, [4, 0])
  assert.equal(await page.locator('[role="menuitem"]:focus').count(), 1)
  // Without a renderer nobody is offered a PDF.
  assert.equal(await page.getByRole('menuitem', { name: 'PDF herunterladen' }).count(), 0)
  await shot('menu')
  await page.keyboard.press('Escape')
  const [download] = await Promise.all([page.waitForEvent('download'), menu('HTML herunterladen')])
  assert.match(download.suggestedFilename(), /\.html$/)
  assert.match(await readFile(await download.path(), 'utf8'), /^<!doctype html><html lang="de">/)

  await page.route(
    '**/report-builder/deliveries/*',
    async (route) => {
      const response = await route.fetch()
      const history = ReportDeliveries.parse(await response.json())
      const mail: ReportDeliveries['items'][number] = {
        id: randomUUID(),
        state: 'sent',
        at: Date.now(),
        note: null,
        linkId: null,
        failure: null,
        recipients: [
          { address: 'failed@kunde.example', state: 'failed' },
          { address: 'waiting@kunde.example', state: 'pending' },
        ],
      }
      await route.fulfill({ response, json: { ...history, items: [mail] } })
    },
    { times: 1 },
  )
  await menu('Per E-Mail senden')
  await dialog.getByText(/^Nicht gesendet am /).waitFor()
  assert.match(
    await dialog.innerText(),
    /failed@kunde.example \(Nicht zugestellt\).*waiting@kunde.example \(Im Versand\)/,
  )
  await dialog.getByRole('button', { name: 'Schließen' }).last().click()
  await dialog.waitFor({ state: 'detached' })
  await menu('Per E-Mail senden')
  await dialog.getByLabel('E-Mail-Adresse').fill('neu@kunde.example')
  await dialog.getByLabel('E-Mail-Adresse').press('Enter')
  await button('Später').click()
  // Only the response is lost. Retrying must find the committed mail.
  await page.route(
    '**/report-builder/deliveries/*',
    async (route) => {
      assert.equal(route.request().method(), 'POST')
      assert.ok((await route.fetch()).ok())
      await route.abort()
    },
    { times: 1 },
  )
  const failed = page.waitForEvent('requestfailed', {
    predicate: (r) => r.method() === 'POST' && r.url().includes('/report-builder/deliveries/'),
  })
  await button('Versand planen').click()
  await failed
  await button('Versand planen').click()
  await dialog.getByText('Der Versand ist geplant.').waitFor()
  await dialog.getByText(/^Geplant für /).waitFor()
  await seen('send')
  await button('Versand abbrechen').click()
  await dialog.getByText('Abgebrochen').waitFor()
  // More mails turn over in pages instead of scrolling.
  for (let count = 2; count <= 4; count++) {
    await dialog.getByLabel('E-Mail-Adresse').fill('neu@kunde.example')
    await dialog.getByLabel('E-Mail-Adresse').press('Enter')
    await button('Versand planen').click()
    await dialog.getByLabel('neu@kunde.example entfernen').waitFor({ state: 'detached' })
    if (count > 2) await dialog.getByText('1 von 2', { exact: true }).waitFor()
  }
  const mails = dialog
    .getByRole('list', { name: 'Bisherige und geplante E-Mails' })
    .getByRole('listitem')
  assert.equal(await mails.count(), 2)
  await seen('send-many')
  await button('Nächste Seite').click()
  await dialog.getByText('2 von 2', { exact: true }).waitFor()
  // Three and four entries both have two pages. Clearing the recipient field
  // confirms the POST, but the refreshed list can still be in flight.
  await mails.nth(1).waitFor()
  assert.equal(await mails.count(), 2)
  await dialog.getByRole('button', { name: 'Schließen' }).last().click()

  // The other windows of a report fit too.
  for (const [open, name] of [
    ['Für Kunden freigeben', 'release'],
    ['Öffentliche Links', 'links'],
    ['Versand an Kunden', 'plan'],
  ] as const) {
    if (name === 'plan')
      await page.route('**/report-delivery/plan/*', (route) => route.abort(), { times: 1 })
    await page.getByRole('main').getByRole('button', { name: open, exact: true }).click()
    if (name === 'plan') {
      const retry = button('Erneut versuchen')
      await retry.waitFor()
      assert.equal(await button('Weiter zum Zeitplan').count(), 0)
      await retry.click()
      await button('Weiter zum Zeitplan').waitFor()
    }
    await seen(name)
    if (name === 'plan') {
      // The schedule belongs to every area and has its own window.
      await button('Weiter zum Zeitplan').click()
      await dialog.getByRole('heading', { name: /^Automatisierung · Berichte/ }).waitFor()
      await dialog.locator('.auto-numbers', { hasText: /\d/ }).waitFor()
      // Nothing to pay and little to set: one step without a trail.
      assert.equal(await dialog.locator('.source-steps').count(), 0)
      await stepsFit(page, 'zeitplan-berichte')
    }
    await dialog.getByRole('button', { name: 'Schließen' }).first().click()
    await dialog.waitFor({ state: 'detached' })
  }
  await menu('Als Vorlage speichern')
  await seen('template-of-report')
  await dialog.getByRole('button', { name: 'Schließen' }).first().click()
  await dialog.waitFor({ state: 'detached' })

  await menu('In den Papierkorb')
  await seen('trash')
  await button('In den Papierkorb').click()
  await page.getByRole('main').getByRole('link', { name: 'Papierkorb', exact: true }).click()
  const row = page
    .getByRole('main')
    .getByRole('listitem')
    .filter({ hasText: /SEO|Bericht/ })
  await row.getByRole('button', { name: /zurückholen$/ }).click()
  await page.getByText('Der Papierkorb ist leer').waitFor()
  await page.goBack()
  await page
    .getByRole('table')
    .getByRole('button', { name: /SEO|Bericht/ })
    .first()
    .waitFor()
})
