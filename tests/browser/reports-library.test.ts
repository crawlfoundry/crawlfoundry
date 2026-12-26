// Templates in the create dialog, files, mails for later, the trash and new recipients
// (docs/reports.md). The rules behind them are in tests/db/report-library.test.ts.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { Client } from 'pg'
import { ConnectResult } from '@crawlfoundry/contracts/sources'
import { featureClient, ok } from '../features.ts'
import { analyticsFixture } from '../tracking.ts'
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
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(site.origin + '/#/berichte?site=' + a)
  const dialog = page.getByRole('dialog')
  const button = (name: string) => dialog.getByRole('button', { name, exact: true })

  // A connection named an address. A person decides once, then the notice is gone.
  await page.getByText('Ein neuer Empfänger wartet auf Bestätigung').waitFor()
  await shot('waiting')
  await page.getByRole('button', { name: 'Empfänger prüfen' }).click()
  await shot('recipients')
  await button('neu@kunde.example erlauben').click()
  await page.getByText('Ein neuer Empfänger wartet auf Bestätigung').waitFor({ state: 'detached' })

  // The sample website has no public address, so its look cannot be read. The form stays usable.
  await page.getByRole('button', { name: 'Branding', exact: true }).click()
  await button('Aus der Website übernehmen').click()
  await dialog.getByText(/^Die Startseite von garten.example ließ sich nicht lesen/).waitFor()
  await shot('brand')
  await button('Abbrechen').click()

  // The first template takes the settings of the open dialog.
  await page.getByRole('button', { name: 'Bericht erstellen', exact: true }).first().click()
  await button('Schlicht').or(button('Tabelle')).or(button('Karten')).first().waitFor()
  await dialog.getByRole('button', { name: 'Veränderungen', exact: true }).click()
  await dialog.getByRole('button', { name: 'Aktionen für die Vorlage' }).click()
  await page.getByRole('menuitem', { name: 'Als Vorlage speichern' }).click()
  await dialog.getByLabel('Name der Vorlage').fill('Monatsbericht')
  await button('Speichern').click()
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

  await menu('Per E-Mail senden')
  await dialog.getByLabel('E-Mail-Adresse').fill('neu@kunde.example')
  await dialog.getByLabel('E-Mail-Adresse').press('Enter')
  await button('Später').click()
  await button('Versand planen').click()
  await dialog.getByText('Der Versand ist geplant.').waitFor()
  await dialog.getByText(/^Geplant für /).waitFor()
  await shot('send')
  await button('Versand abbrechen').click()
  await dialog.getByText('Abgebrochen').waitFor()
  await dialog.getByRole('button', { name: 'Schließen' }).last().click()

  await menu('In den Papierkorb')
  await shot('trash')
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
