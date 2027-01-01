import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { issueCode } from '@crawlfoundry/database/operator'
import { blankInstallation } from '../../tools/local.ts'
import { secret } from '../../tools/postgres.ts'
import { launch } from './browser.ts'
import { serveBundle } from './bundle.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { addClient } from './clients.ts'
import { product } from './product.ts'

await test('a website goes to the archive and the trash and comes back, its client takes it along', async () => {
  await using p = await product()
  const { site, page, dialog, accept, click, visible, screens } = p
  const { org, a } = site.fixture
  const main = page.getByRole('main')
  const toast = page.locator('.closure-toast')
  const button = (name: string) => main.getByRole('button', { name, exact: true })
  const settings = site.origin + '/#/einstellungen?s=general&site=' + a
  const places = site.origin + '/#/org/einstellungen?s=archive&org=' + org
  const both = async (name: string) => {
    await screens(name)
    await page.emulateMedia({ colorScheme: 'dark' })
    await screens(name + '-dark')
    await page.emulateMedia({ colorScheme: 'light' })
  }

  // Nothing closed yet: one place says so.
  await page.goto(places)
  await visible('Nichts archiviert')
  await both('closure-empty')

  await page.goto(settings)
  await visible('Website abgeben oder beenden')
  await both('closure-card')
  await button('Archivieren').click()
  await dialog.getByText('garten.example archivieren?').waitFor()
  await both('closure-archive')
  await accept('Archivieren')
  await toast.getByText('garten.example ist archiviert.').waitFor()
  await main.getByText(/^Archiviert seit/).waitFor()
  await both('closure-archived')
  // The same website is offered back instead of being added twice.
  await page.goto(site.origin + '/')
  await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor()
  assert.equal(
    await main.locator('.db-registry').getByText('garten.example', { exact: true }).count(),
    0,
  )
  await click('Website hinzufügen')
  await dialog.getByRole('textbox', { name: 'Adresse der Website' }).fill('www.garten.example')
  await dialog.getByText('garten.example liegt im Archiv').waitFor()
  await both('closure-known')
  await accept('Archiv öffnen')
  await main.getByRole('row').filter({ hasText: 'garten.example' }).waitFor()
  await both('closure-place')
  await button('Zurückholen').click()
  await accept('Zurückholen')
  await toast.getByText(/garten\.example/).waitFor()
  await visible('Nichts archiviert')

  await page.goto(settings)
  await button('Löschen').click()
  await dialog.getByText('garten.example löschen?').waitFor()
  await both('closure-delete')
  // What it means comes first, the name to type stands beside the last button.
  await accept('Weiter')
  const remove = dialog.getByRole('button', { name: 'In den Papierkorb', exact: true })
  assert.ok(await remove.isDisabled())
  await dialog.getByLabel('Bestätigung').fill('Garten.example ')
  await remove.click()
  await toast.getByText(/garten\.example liegt im Papierkorb/).waitFor()
  await both('closure-toast')
  await toast.getByRole('button', { name: 'Rückgängig' }).click()
  await main.locator('.db-registry').getByText('garten.example', { exact: true }).waitFor()

  // A client with its website.
  await addClient(page, site.origin, org, 'Mülvox', [a])
  await page.reload()
  await main.locator('.db-registry').getByText('Mülvox', { exact: true }).first().click()
  await page.getByRole('heading', { name: 'Mülvox', level: 1 }).waitFor()
  await button('Löschen').click()
  await dialog.getByText('Mit der Website').waitFor()
  await both('closure-client')
  await accept('Weiter')
  await accept('Weiter')
  await dialog.getByLabel('Bestätigung').fill('Mülvox')
  await accept('In den Papierkorb')
  await toast.getByRole('link', { name: 'Papierkorb öffnen' }).click()
  await main.getByRole('row').filter({ hasText: 'Mülvox' }).waitFor()
  // Nothing is deleted for good yet, so no day and no such action appears.
  assert.equal(await main.getByText('Endgültig weg am').count(), 0)
  assert.equal(await main.getByRole('button', { name: 'Aktionen für Mülvox' }).count(), 0)
  await both('closure-trash')
  p.clean()
})

await test('an account in its period offers only to stay', async () => {
  await using t = await blankInstallation({ web: true, worker: false })
  const browser = await launch()
  await using end = new AsyncDisposableStack()
  end.defer(() => browser.close())
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await serveBundle(context, t.origin)
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  const headers = { origin: t.origin }
  const operator = { email: 'operator@owner.example', password: secret() }
  const setup = await page.request.post(t.origin + '/api/v1/setup', {
    headers,
    data: {
      ...operator,
      language: 'de',
      code: await issueCode(t.urls.migrate, t.epoch),
      organization: 'Küste',
    },
  })
  assert.equal(setup.status(), 200)
  await page.goto(t.origin + '/account')
  const main = page.getByRole('main')
  await main.getByText('Du betreibst diese Installation.', { exact: false }).waitFor()
  // Without this duty the account may go.
  const admin = new Client({ connectionString: t.urls.migrate })
  await admin.connect()
  end.defer(() => admin.end())
  await admin.query(`INSERT INTO auth."user"(id,name,email,"emailVerified","createdAt","updatedAt")
    VALUES('successor','Nachfolge','successor@owner.example',true,now(),now())`)
  await admin.query("UPDATE app.installation SET operator_id='successor'")
  await page.reload()
  await main.getByRole('button', { name: 'Konto löschen' }).click()
  const dialog = page.getByRole('dialog')
  const look = async (name: string) => {
    for (const colorScheme of ['light', 'dark'] as const)
      for (const width of [1440, 375]) {
        await page.emulateMedia({ colorScheme })
        await page.setViewportSize({ width, height: 900 })
        await verifyLayout(page, name)
        await page.screenshot({
          path: `.agent-work/staging/browser/${name}-${colorScheme}-${String(width)}.png`,
          fullPage: true,
        })
      }
    await accessibility(page)
    await page.setViewportSize({ width: 1440, height: 900 })
  }
  await dialog.getByRole('combobox').selectOption({ label: 'Mit löschen' })
  await look('closure-account')
  await dialog.getByRole('button', { name: 'Weiter' }).click()
  await dialog.getByLabel('Bestätigung').fill(operator.email)
  await dialog.getByLabel('Dein Passwort').fill(operator.password)
  await dialog.getByRole('button', { name: 'Konto löschen' }).click()
  const signIn = async () => {
    await page.getByRole('textbox', { name: 'E-Mail' }).fill(operator.email)
    await page.getByLabel('Passwort', { exact: true }).fill(operator.password)
    await page.getByRole('button', { name: 'Anmelden', exact: true }).click()
  }
  await signIn()
  await page.getByText('Dein Konto ist zum Löschen vorgemerkt').waitFor()
  await look('closure-staying')
  await page.getByRole('button', { name: 'Konto behalten' }).click()
  // The organization still lies in the trash, its owner finds it.
  await main.getByText('Organisationen im Papierkorb').waitFor()
  await look('closure-organization')
  await main.getByRole('button', { name: 'Zurückholen' }).click()
  await dialog.getByRole('button', { name: 'Zurückholen' }).click()
  await main.getByText('Organisationen im Papierkorb').waitFor({ state: 'detached' })
})
