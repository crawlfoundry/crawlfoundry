// Changing the own address: the entry in the profile, the mailed link and the
// page behind it. Everything runs against the real server and database.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { issueCode } from '@crawlfoundry/database/operator'
import { blankInstallation } from '../../tools/local.ts'
import { secret } from '../../tools/postgres.ts'
import { launch } from './browser.ts'
import { accessibility, verifyLayout } from './checks.ts'

await test('a person changes the own address with the mailed link', async () => {
  await using t = await blankInstallation({ web: true, worker: false })
  const browser = await launch()
  const pg = new Client({ connectionString: t.urls.migrate })
  await pg.connect()
  try {
    const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
    page.setDefaultTimeout(20_000)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    const headers = { origin: t.origin }
    const [before, after] = ['alt@studio.example', 'neu@studio.example']
    const password = secret()
    const setup = await page.request.post(t.origin + '/api/v1/setup', {
      headers,
      data: {
        email: before,
        password,
        language: 'de',
        code: await issueCode(t.urls.migrate, t.epoch),
        organization: 'Küste',
      },
    })
    assert.equal(setup.status(), 200)
    const main = page.getByRole('main')
    const dialog = page.getByRole('dialog')
    const shot = (name: string, of = page) =>
      of.screenshot({
        path: '.agent-work/staging/browser/email-change-' + name + '.png',
        fullPage: true,
      })

    // Without a mail server the profile says why and leads the operator to it.
    await page.goto(t.origin + '/account')
    await main.getByText(/^Ändern geht erst/).waitFor()
    assert.equal(await main.getByRole('button', { name: 'E-Mail-Adresse ändern' }).count(), 0)
    await shot('no-mail')
    await main.getByRole('button', { name: 'E-Mail-Versand einrichten' }).click()
    await page.waitForURL((url) => url.pathname === '/admin/providers')

    await pg.query(`INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
      VALUES('smtp.example',465,'tls','post@seo.example',1,1)`)
    await page.goto(t.origin + '/account')
    const open = () => main.getByRole('button', { name: 'E-Mail-Adresse ändern' }).click()
    const send = dialog.getByRole('button', { name: 'Link schicken' })
    const fill = async (email: string, current: string) => {
      await dialog.getByLabel('Neue E-Mail-Adresse').fill(email)
      await dialog.getByLabel('Aktuelles Passwort').fill(current)
    }
    await open()
    assert.ok(await send.isDisabled())
    await fill('keine-adresse', password)
    assert.ok(await send.isDisabled())
    await fill(after, 'falsch')
    await send.click()
    await dialog.getByText('Das aktuelle Passwort stimmt nicht.', { exact: true }).waitFor()
    await fill(before, password)
    await send.click()
    await dialog.getByText('Das ist schon deine Adresse.', { exact: true }).waitFor()
    await fill(after, password)
    await accessibility(page)
    await shot('dialog')
    await send.click()
    const waiting = main.getByText('Wartet auf Bestätigung: ' + after, { exact: false })
    await waiting.waitFor()
    assert.equal(await dialog.count(), 0)
    await verifyLayout(page, 'Pending address')
    await accessibility(page)
    await shot('pending')

    // Withdrawn, the first link is worthless.
    const link = async () => {
      const mail = await pg.query<{ text_body: string }>(
        'SELECT text_body FROM app.mail_outbox WHERE recipient=$1 ORDER BY created_at DESC LIMIT 1',
        [after],
      )
      return /\/email#([A-Za-z0-9_-]{43})/.exec(mail.rows[0]!.text_body)![1]!
    }
    const withdrawn = await link()
    await main.getByRole('button', { name: 'Änderung zurückziehen' }).click()
    await main.getByText('Die Adresse bleibt, wie sie ist.', { exact: true }).waitFor()
    // The server allows one mail per minute.
    await pg.query('UPDATE app.email_change SET created_at=created_at-61000,expires_at=expires_at-61000')
    await open()
    await fill(after, password)
    await send.click()
    await waiting.waitFor()

    // Another browser without a session.
    const visitor = await (
      await browser.newContext({ viewport: { width: 375, height: 814 }, locale: 'de-DE' })
    ).newPage()
    visitor.setDefaultTimeout(20_000)
    const confirm = visitor.getByRole('button', { name: 'Adresse bestätigen' })
    await visitor.goto(t.origin + '/email#' + withdrawn)
    await confirm.click()
    await visitor.getByText('Dieser Link gilt nicht mehr', { exact: true }).waitFor()
    await shot('gone', visitor)
    const token = await link()
    await visitor.goto(t.origin + '/email#' + token)
    await visitor.getByRole('heading', { name: 'E-Mail-Adresse bestätigen' }).waitFor()
    assert.equal(new URL(visitor.url()).hash, '', 'the key leaves the address')
    const address = async () =>
      (await pg.query<{ email: string }>('SELECT email FROM auth."user"')).rows[0]!.email
    assert.equal(await address(), before, 'opening the link changes nothing')
    await verifyLayout(visitor, 'Confirm address mobile')
    await accessibility(visitor)
    await shot('confirm', visitor)
    await confirm.click()
    await visitor.getByText('Deine neue Adresse gilt', { exact: true }).waitFor()
    await shot('done', visitor)
    assert.equal(await address(), after)
    await visitor.getByRole('button', { name: 'Zur Anmeldung' }).click()
    await visitor.waitForURL((url) => url.pathname === '/')
    await visitor.getByLabel('Passwort').waitFor()

    // The own session stays and shows the new address.
    await page.reload()
    await main.getByText(after, { exact: true }).waitFor()
    await page.goto(t.origin + '/email#' + token)
    await page.getByRole('button', { name: 'Adresse bestätigen' }).click()
    await page.getByText('Dieser Link gilt nicht mehr', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Weiter zu Crawl Foundry' }).click()
    await main.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor()
    assert.deepEqual(errors, [])
  } finally {
    await pg.end()
    await browser.close()
  }
})
