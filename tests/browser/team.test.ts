import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client as Postgres } from 'pg'
import type { Locator, Page } from 'playwright'
import { local } from '../../tools/local.ts'
import { fakeSmtp } from '../smtp.ts'
import { launch } from './browser.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { switchLanguage, switchTheme } from './language.ts'

async function copyOnce(page: Page) {
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Link kopieren' }).click()
  await dialog.getByRole('button', { name: 'Kopiert' }).waitFor()
  const url = await page.evaluate(() => navigator.clipboard.readText())
  // The token lives only in the fragment of /invite (ADR 0010).
  const token = new URL(url).hash.slice(1)
  assert.ok(/^[A-Za-z0-9_-]{43}$/.test(token))
  assert.ok(url === new URL('/invite#' + token, page.url()).href)
  await dialog.getByRole('button', { name: 'Verstanden' }).click()
  await dialog.waitFor({ state: 'hidden' })
  const persisted = await page.evaluate(() =>
    JSON.stringify([localStorage, sessionStorage, document.body.innerText, location.href]),
  )
  assert.ok(!persisted.includes(token))
  return token
}

// To the last step of the window. How many there are depends on the access that is given.
async function forward(dialog: Locator) {
  const next = dialog.getByRole('button', { name: 'Weiter', exact: true })
  while (await next.isVisible()) await next.click()
}

await test('team scopes, single-use links, explicit renewal, revocation and ownership work across separate sessions', async () => {
  await using t = await local({ web: true, worker: false })
  const browser = await launch()
  const url = t.origin + '/#/org/team?org=' + t.fixture.org
  const errors: string[] = []
  async function visit(profile: 'owner' | 'editor' | 'reader', title = 'Team und Guthaben') {
    const context = await browser.newContext({ viewport: { width: 1440, height: 940 } })
    const account = await context.request.post(t.origin + '/api/v1/demo', {
      headers: { origin: t.origin },
      data: { profile },
    })
    assert.equal(account.status(), 200)
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('request', (req) => {
      if (new URL(req.url()).origin !== t.origin)
        errors.push('Unexpected request outside this installation')
    })
    // Keep even synthetic invitation links off the system clipboard.
    await page.addInitScript(() => {
      let contents = ''
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: (value: string) => {
            contents = value
            return Promise.resolve()
          },
          readText: () => Promise.resolve(contents),
        },
      })
    })
    await page.goto(url)
    await page.getByRole('heading', { name: title, exact: true }).waitFor()
    return page
  }
  try {
    const page = await visit('owner')
    const main = page.getByRole('main')
    const dialog = page.getByRole('dialog')
    const click = (name: string) => main.getByRole('button', { name, exact: true }).click()
    const act = async (name: string, action: string) => {
      await click('Aktionen für ' + name)
      await page.getByRole('menuitem', { name: action, exact: true }).click()
    }
    const submit = async (name: string) => {
      if (name !== 'Abbrechen') await forward(dialog)
      await dialog.getByRole('button', { name, exact: true }).click()
    }
    const receipt = (value: string) => main.getByText(value, { exact: true }).waitFor()
    await receipt('Eli Bach')
    assert.equal(await main.getByText('Alex Jordan', { exact: true }).count(), 0)
    for (const width of [1440, 1024, 768, 375]) {
      await page.setViewportSize({ width, height: 855 })
      await verifyLayout(page, 'Team ' + width)
    }
    // Leaders, people and invitations stay in separate lists with the same columns.
    await main.getByRole('table', { name: 'Organisation' }).getByText('Inhaber').waitFor()
    const people = main.getByRole('table', { name: 'Team und Kunden' })
    await people.getByText('reader@demo.example', { exact: true }).waitFor()
    assert.equal(await main.getByRole('heading', { name: 'Eingeladen' }).count(), 0)
    const menu = main.getByRole('button', { name: 'Aktionen für Eli Bach' })
    await menu.press('Enter')
    const entries = page.getByRole('menuitem')
    await entries.first().waitFor()
    assert.deepEqual(await entries.allInnerTexts(), ['Zugriff ändern', 'Aus dem Team entfernen'])
    // Every entry has its own line inside the menu. Nothing hides beside it.
    const [upper, lower] = await Promise.all([
      entries.first().boundingBox(),
      entries.last().boundingBox(),
    ])
    assert.ok(upper && lower && lower.x === upper.x && lower.y >= upper.y + upper.height)
    await accessibility(page)
    await page.keyboard.press('Escape')
    await entries.first().waitFor({ state: 'hidden' })
    const mail = 'team@agency.example'
    await click('Person einladen')
    await dialog.getByLabel('E-Mail-Adresse').fill(mail)
    await dialog.getByText(/öffentlich erreichbare, bestätigte Adresse/).waitFor()
    const create = dialog.getByRole('button', { name: 'Einladungslink erstellen' })
    const billing = dialog.getByRole('checkbox', { name: 'Rechnungen und Aufladen' })
    await billing.check()
    await dialog.getByRole('combobox', { name: 'Zugriff' }).selectOption('customer')
    assert.equal(await billing.count(), 0)
    await forward(dialog)
    assert.ok(await create.isDisabled())
    await dialog.getByRole('checkbox', { name: 'garten.example' }).check()
    await verifyLayout(page, 'Client invitation mobile')
    await accessibility(page)
    await create.click()
    const first = await copyOnce(page)
    await page.reload()
    await receipt(mail)
    assert.ok(!(await page.locator('body').innerText()).includes(first))
    await act(mail, 'Link erneuern')
    await submit('Abbrechen')
    await act(mail, 'Link erneuern')
    await submit('Link erneuern')
    const replacement = await copyOnce(page)
    assert.ok(first !== replacement)

    await click('Zugriff für Eli Bach ändern')
    await dialog.getByRole('combobox', { name: 'Zugriff' }).selectOption('manage')
    await submit('Speichern')
    await receipt('Zugriff geändert.')
    const manager = await visit('reader', 'Team')
    const mine = manager.getByRole('main')
    await mine.getByRole('heading', { name: 'Mein Zugriff' }).waitFor()
    await mine.getByText('Verwalten', { exact: true }).waitFor()
    assert.equal(await mine.getByText(mail, { exact: true }).count(), 0)
    assert.equal(await mine.getByText('Jana Wolf', { exact: true }).count(), 0)
    await mine.getByRole('button', { name: 'Person einladen' }).click()
    const limited = manager.getByRole('dialog')
    assert.equal(
      await limited
        .locator('option[value="manage"],option[value="all"],option[value="none"],option[value="admin"]')
        .count(),
      0,
    )
    // A delegate cannot use invitation conflicts to read another issuer's invitation or its rights.
    await limited.getByLabel('E-Mail-Adresse').fill(mail)
    await forward(limited)
    assert.equal(await limited.getByRole('checkbox').count(), 1)
    await limited.getByRole('checkbox', { name: 'garten.example' }).check()
    await limited.getByRole('button', { name: 'Einladungslink erstellen' }).click()
    assert.equal(
      await limited.getByRole('alert').innerText(),
      'Die Einladung konnte nicht erstellt werden. Prüfe die Eingaben und lade die Teamseite neu.',
    )
    assert.equal(await limited.locator('code').count(), 0)
    await limited.getByRole('button', { name: 'Zurück', exact: true }).click()
    await limited.getByLabel('E-Mail-Adresse').fill('coeditor@agency.example')
    await forward(limited)
    await limited.getByRole('button', { name: 'Einladungslink erstellen' }).click()
    await copyOnce(manager)
    await mine.getByText('coeditor@agency.example', { exact: true }).waitFor()
    await manager.context().close()

    await page.reload()
    await receipt('coeditor@agency.example')
    await act(mail, 'Einladung widerrufen')
    await submit('Einladung widerrufen')
    await receipt('Einladung widerrufen.')
    assert.equal(await main.getByText(mail, { exact: true }).count(), 0)
    await act('Eli Bach', 'Aus dem Team entfernen')
    await dialog.getByText('Das endet sofort', { exact: true }).waitFor()
    await submit('Abbrechen')
    await act('Eli Bach', 'Aus dem Team entfernen')
    await submit('Aus dem Team entfernen')
    await receipt('Mitglied entfernt.')
    assert.equal(await main.getByText('coeditor@agency.example', { exact: true }).count(), 0)

    await click('Aktionen für Jana Wolf')
    assert.equal(await page.getByRole('menuitem', { name: 'Inhaberschaft übertragen' }).count(), 0)
    await page.getByRole('menuitem', { name: 'Zugriff ändern' }).click()
    await dialog.getByRole('combobox', { name: 'Zugriff' }).selectOption('admin')
    await submit('Speichern')
    await receipt('Zugriff geändert.')
    await act('Jana Wolf', 'Inhaberschaft übertragen')
    const transfer = dialog.getByRole('button', { name: 'Inhaberschaft übertragen' })
    assert.ok(await transfer.isDisabled())
    await dialog.getByRole('textbox').fill('editor@demo.example')
    await transfer.click()
    await main.getByRole('button', { name: 'Organisation verlassen' }).waitFor()
    const successor = await visit('editor')
    await successor.getByRole('row', { name: /Jana Wolf.*Inhaber/ }).waitFor()
    await page.setViewportSize({ width: 1440, height: 900 })
    await switchLanguage(page, 'EN')
    await switchTheme(page, 'dark')
    await verifyLayout(page, 'Team English dark')
    await accessibility(page)
    await click('Leave organization')
    const leave = dialog.getByRole('button', { name: 'Leave organization' })
    assert.ok(await leave.isDisabled())
    await dialog.getByRole('textbox').fill('Studio Nord')
    await leave.click()
    await dialog.waitFor({ state: 'detached' })
    await page.waitForURL((url) => url.pathname === '/' && !url.hash)
    await main.getByRole('button', { name: 'Leave organization' }).waitFor({ state: 'hidden' })
    await successor.reload()
    await successor.getByText('Wen möchtest du dazuholen?', { exact: true }).waitFor()
    // Alone there are no roles, only the way to the first invitation.
    assert.equal(await successor.getByRole('main').getByRole('table').count(), 0)
    await verifyLayout(successor, 'Team alone')
    await accessibility(successor)
    await successor.getByLabel('E-Mail-Adresse').fill('first@agency.example')
    await successor.getByRole('button', { name: 'Weiter', exact: true }).click()
    const next = successor.getByRole('dialog')
    assert.equal(await next.getByLabel('E-Mail-Adresse').inputValue(), 'first@agency.example')
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

await test('admins cannot push each other out, and invitations go out by mail', async () => {
  await using smtp = await fakeSmtp()
  await using t = await local({
    web: true,
    worker: false,
    mail: { resolve: () => Promise.resolve('127.0.0.1'), plaintext: true, timeout: 5000 },
  })
  const admin = new Postgres({ connectionString: t.urls.migrate })
  await admin.connect()
  await admin.query(
    `INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
     VALUES('smtp.test',$1,'starttls','team@studio.example',1,$2)`,
    [smtp.port, Date.now()],
  )
  await admin.query(
    `UPDATE app.membership SET role='admin',scope='all',level='manage',billing=true
     WHERE organization_id=$1 AND role='member'`,
    [t.fixture.org],
  )
  await admin.query('DELETE FROM app.assignment WHERE organization_id=$1', [t.fixture.org])
  await admin.end()
  const browser = await launch()
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 940 } })
    const account = await context.request.post(t.origin + '/api/v1/demo', {
      headers: { origin: t.origin },
      data: { profile: 'editor' },
    })
    assert.equal(account.status(), 200)
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    await page.goto(t.origin + '/#/org/team?org=' + t.fixture.org)
    const main = page.getByRole('main')
    const dialog = page.getByRole('dialog')
    await main.getByText('Eli Bach', { exact: true }).waitFor()
    // Another admin and the owner have no actions here.
    assert.equal(await main.getByRole('button', { name: /^Aktionen für/ }).count(), 0)
    assert.equal(await main.getByRole('button', { name: /^Zugriff für/ }).count(), 0)
    await main.getByRole('button', { name: 'Person einladen' }).click()
    assert.equal(await dialog.locator('option[value="admin"]').count(), 0)
    await dialog.getByLabel('E-Mail-Adresse').fill('noa@agency.example')
    await forward(dialog)
    await dialog.getByRole('checkbox', { name: 'garten.example' }).check()
    await verifyLayout(page, 'Invitation by mail')
    await dialog.getByRole('button', { name: 'Einladung senden' }).click()
    await main.getByText('Einladung wird verschickt.', { exact: true }).waitFor()
    await main
      .getByRole('table', { name: 'Eingeladen' })
      .getByText('noa@agency.example', { exact: true })
      .waitFor()
    await main.getByRole('button', { name: 'Aktionen für noa@agency.example' }).click()
    await page.getByRole('menuitem', { name: 'Erneut senden' }).click()
    await dialog.getByRole('button', { name: 'Erneut senden' }).click()
    await dialog.getByText('An diese Adresse ging gerade erst eine E-Mail.', { exact: false }).waitFor()
    await dialog.getByRole('button', { name: 'Nur Link erstellen' }).click()
    await dialog.getByRole('button', { name: 'Link kopieren' }).waitFor()
  } finally {
    await browser.close()
  }
})
