// A code works only in the session that requested the change.
import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { fakeSmtp } from '../smtp.ts'
import { test } from 'node:test'
import { Client } from 'pg'
import { issueCode } from '@crawlfoundry/database/operator'
import { blankInstallation } from '../../tools/local.ts'
import { secret } from '../../tools/postgres.ts'
import { launch } from './browser.ts'
import { accessibility, verifyLayout } from './checks.ts'

await test('a person changes the own address with the mailed code', async () => {
  await using smtp = await fakeSmtp()
  await using t = await blankInstallation({
    web: true,
    mail: { resolve: () => Promise.resolve('127.0.0.1'), plaintext: true, timeout: 5000 },
  })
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

    await pg.query(
      `INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
      VALUES('smtp.example',$1,'tls','post@seo.example',1,1)`,
      [smtp.port],
    )
    await page.goto(t.origin + '/account')
    const open = () => main.getByRole('button', { name: 'E-Mail-Adresse ändern' }).click()
    const send = dialog.getByRole('button', { name: 'Code schicken' })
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
    const waiting = main.getByText('Bestätige ' + after, { exact: false })
    await waiting.waitFor()
    assert.equal(await dialog.count(), 0)
    await verifyLayout(page, 'Pending address')
    await accessibility(page)
    await shot('pending')

    const readCode = async (index: number) => {
      for (let i = 0; i < 100 && !smtp.messages[index]; i++) await delay(100)
      const message = smtp.messages[index]!
      const text = Buffer.from(message.split('\r\n\r\n')[1]!, 'base64').toString()
      const code = /\b(\d{6})\b/.exec(text)?.[1]
      assert.ok(code)
      assert.ok(!message.includes('/email#'))
      return code
    }
    const withdrawn = await readCode(0)
    await main.getByRole('button', { name: 'Änderung zurückziehen' }).click()
    await main.getByText('Die Adresse bleibt, wie sie ist.', { exact: true }).waitFor()
    // The server allows one mail per minute.
    await pg.query('UPDATE app.email_change SET created_at=created_at-61000,expires_at=expires_at-61000')
    await pg.query("DELETE FROM app.attempt_limit WHERE kind='mail_minute'")
    await open()
    await fill(after, password)
    await send.click()
    await waiting.waitFor()

    const visitor = await (await browser.newContext()).newPage()
    const code = await readCode(1)
    const response = await visitor.request.post(t.origin + '/api/v1/account', {
      headers,
      data: { action: 'confirmEmail', code },
    })
    assert.equal(response.status(), 403)
    const expired = await visitor.request.post(t.origin + '/api/v1/account', {
      headers: { ...headers, 'X-Crawl-Session': '0'.repeat(64) },
      data: { action: 'confirmEmail', code },
    })
    assert.equal(expired.status(), 401)
    await visitor.goto(t.origin + '/')
    await visitor.getByLabel('Passwort').waitFor()
    await page.setViewportSize({ width: 375, height: 814 })
    const confirm = main.getByRole('button', { name: 'Adresse bestätigen' })
    const field = main.locator('input[name=code]')
    assert.ok(await confirm.isDisabled())
    await field.fill(
      withdrawn === code ? String((Number(code) + 1) % 1000000).padStart(6, '0') : withdrawn,
    )
    await confirm.click()
    await main.getByText(/^Der Code stimmt nicht/).waitFor()
    await shot('gone')
    const address = async () =>
      (await pg.query<{ email: string }>('SELECT email FROM auth."user"')).rows[0]!.email
    assert.equal(await address(), before)
    await verifyLayout(page, 'Confirm address mobile')
    await accessibility(page)
    await shot('confirm')
    await field.fill(code)
    await confirm.click()
    await main.getByText(after, { exact: true }).waitFor()
    assert.equal(await address(), after)
    await shot('done')
    await page.reload()
    await main.getByText(after, { exact: true }).waitFor()
    assert.equal(await field.count(), 0)
    // A link already sent before the upgrade still works once, also in another browser.
    const token = randomBytes(32).toString('base64url')
    await pg.query(
      `INSERT INTO app.email_change(user_id,email,token_hash,epoch,created_at,expires_at)
       SELECT id,$1,encode(sha256($2::bytea),'hex'),$3,1,9999999999999 FROM auth."user" WHERE email=$4`,
      [before, token, t.epoch, after],
    )
    await visitor.goto(t.origin + '/email#' + token)
    await visitor.getByRole('heading', { name: 'E-Mail-Adresse bestätigen' }).waitFor()
    assert.equal(new URL(visitor.url()).hash, '')
    assert.equal(await address(), after)
    await accessibility(visitor)
    await visitor.getByRole('button', { name: 'Adresse bestätigen' }).click()
    await visitor.getByText('Deine neue Adresse gilt', { exact: true }).waitFor()
    assert.equal(await address(), before)
    await visitor.getByRole('button', { name: 'Zur Anmeldung' }).click()
    await visitor.waitForURL((url) => url.pathname === '/')
    await page.goto(t.origin + '/email#' + token)
    await page.getByRole('button', { name: 'Adresse bestätigen' }).click()
    await page.getByText('Dieser Link gilt nicht mehr', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Weiter zu Crawl Foundry' }).click()
    await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor()
    assert.deepEqual(errors, [])
  } finally {
    await pg.end()
    await browser.close()
  }
})
