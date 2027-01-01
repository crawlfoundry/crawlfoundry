import assert from 'node:assert/strict'
import { Client } from 'pg'
import { setTimeout as delay } from 'node:timers/promises'
import { fakeSmtp } from '../smtp.ts'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { issueCode } from '@crawlfoundry/database/operator'
import { blankInstallation } from '../../tools/local.ts'
import { secret } from '../../tools/postgres.ts'
import { totp } from '../totp.ts'
import { launch } from './browser.ts'
import { accessibility, verifyLayout } from './checks.ts'

await test('an own server: setup, sign-up with approval, second step and a forgotten password', async () => {
  await using smtp = await fakeSmtp()
  await using t = await blankInstallation({
    web: true,
    mail: { resolve: () => Promise.resolve('127.0.0.1'), plaintext: true, timeout: 5000 },
  })
  const [owner, guest] = [secret(), secret()]
  const browser = await launch()
  const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
  const heading = (page: Page, name: string) =>
    page.getByRole('heading', { name, exact: true }).waitFor()
  // Both widths, because the form and its picture share the page only on a wide screen.
  const look = async (page: Page, name: string) => {
    for (const [width, height] of [
      [1440, 940],
      [375, 820],
    ] as const) {
      await page.setViewportSize({ width, height })
      await verifyLayout(page, name)
      await accessibility(page)
      await page.screenshot({
        path: `.agent-work/staging/browser/signup-${name}-${width}.png`,
        fullPage: true,
      })
    }
    await page.setViewportSize({ width: 1440, height: 940 })
  }
  const open = async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 940 }, locale: 'de-DE' })
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    return page
  }
  const enter = async (page: Page, email: string, password: string) => {
    await page.locator('input[type=email]').fill(email)
    await page.locator('input[name=password]').fill(password)
  }
  try {
    const operator = await open()
    await operator.goto(t.origin)
    await heading(operator, 'Willkommen bei Crawl Foundry')
    const caps = await operator.request.get(t.origin + '/api/v1/capabilities')
    const shared = ((await caps.json()) as { sharedNetwork?: boolean }).sharedNetwork
    assert.equal(
      await operator.getByText(/Alle teilen dieselben Anmeldegrenzen/).count(),
      shared ? 1 : 0,
    )
    await look(operator, 'setup')
    await operator.getByLabel('Einmalcode').fill(await issueCode(t.urls.migrate, t.epoch))
    await button(operator, 'Weiter').click()
    await heading(operator, 'Wer bist du?')
    await operator.getByLabel('Name', { exact: true }).fill('Lin Linden')
    await operator.locator('input[type=email]').fill('linden@owner.example')
    await operator.locator('input[type=password]').fill(owner)
    await button(operator, 'Konto anlegen').click()
    await operator.waitForURL(t.origin + '/setup/mode')
    await heading(operator, 'Wofür nutzt du Crawl Foundry?')
    await operator.goto(t.origin + '/start')
    await heading(operator, 'Deine erste Website')
    await look(operator, 'start')

    const visitor = await open()
    await visitor.goto(t.origin + '/signup')
    await heading(visitor, 'Nur mit Einladung')

    await operator.goto(t.origin + '/admin/registration')
    // The pages of the operator are the first group of the settings, even before any website.
    await heading(operator, 'Registrierung')
    const entry = operator.getByRole('group', { name: 'Betreiber Ganze Installation' })
    await entry.locator('[aria-current=page]', { hasText: 'Registrierung' }).waitFor()
    await operator.getByText('Jeder', { exact: true }).click()

    await visitor.goto(t.origin)
    await look(visitor, 'signin')
    await button(visitor, 'Konto anfragen').click()
    await visitor.waitForURL(t.origin + '/signup')
    await enter(visitor, 'anna@guest.example', guest)
    await look(visitor, 'signup')
    await button(visitor, 'Konto anfragen').click()
    await heading(visitor, 'Anfrage gesendet')
    // A reload keeps the request.
    await visitor.reload()
    await heading(visitor, 'Anfrage gesendet')

    // The overview collects what waits, also a request for an account.
    await operator.goto(t.origin + '/admin')
    const request = operator.getByRole('button', { name: /^Neues Konto wartet.*anna@guest\.example/ })
    await request.click()
    await look(operator, 'admin')
    await button(operator, 'Freigeben').click()
    await request.waitFor({ state: 'detached' })

    await visitor.reload()
    await heading(visitor, 'Dein Konto ist freigegeben')
    await button(visitor, 'Zur Anmeldung').click()
    await enter(visitor, 'anna@guest.example', guest)
    await button(visitor, 'Anmelden').click()
    await heading(visitor, 'Dashboard')

    // A missing offer says nothing about the balance. Retry or add just the website.
    const unavailable = async () => {
      await visitor.route('**/api/v1/organizations/*/welcome', (route) => route.abort(), { times: 1 })
      await visitor.goto(t.origin + '/start')
      await visitor.getByText(/^Du kannst die Website jetzt hinzufügen/).waitFor()
      await visitor.getByLabel('Adresse der Website').fill('garten.example')
    }
    await unavailable()
    await button(visitor, 'Erneut versuchen').click()
    await button(visitor, 'Prüfung starten').waitFor()
    await unavailable()
    let crawls = 0
    visitor.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/crawls')) crawls++
    })
    await button(visitor, 'Website hinzufügen').click()
    await visitor.locator('.ov-setup').waitFor()
    assert.equal(crawls, 0)

    await visitor.goto(t.origin + '/account/security')
    await button(visitor, 'Einrichten').click()
    const dialog = visitor.getByRole('dialog')
    await dialog.locator('input[type=password]').fill(guest)
    await button(visitor, 'Weiter').click()
    await dialog.getByText('Von Hand eingeben').click()
    await look(visitor, 'factor')
    const key = (await dialog.locator('.factor-secret').innerText()).replaceAll(' ', '')
    await dialog.getByLabel('Code aus der App').fill(totp(key))
    await button(visitor, 'Bestätigen').click()
    await dialog.getByText('Ersatzcodes sichern').waitFor()
    await look(visitor, 'codes')
    await button(visitor, 'Codes sind gesichert').click()
    await dialog.waitFor({ state: 'detached' })

    const phone = await open()
    await phone.goto(t.origin)
    await enter(phone, 'anna@guest.example', guest)
    await button(phone, 'Anmelden').click()
    await heading(phone, 'Zweite Anmeldung')
    await look(phone, 'second')
    await phone.getByLabel('Code, 6 Ziffern').fill('000000')
    await button(phone, 'Anmelden').click()
    await phone.getByText('Der Code stimmt nicht').waitFor()
    await phone.getByLabel('Code, 6 Ziffern').fill(totp(key, Date.now() + 30_000))
    await button(phone, 'Anmelden').click()
    await heading(phone, 'Dashboard')

    const lost = await open()
    await lost.goto(t.origin)
    await button(lost, 'Passwort vergessen?').click()
    await heading(lost, 'Passwort vergessen')
    await lost.getByText('Du betreibst sie selbst?').click()
    await lost.getByText('node dist/cf.mjs reset').waitFor()
    await look(lost, 'forgot')

    const db = new Client({ connectionString: t.urls.migrate })
    await db.connect()
    try {
      await db.query(
        `INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
         VALUES('smtp.example',$1,'tls','post@seo.example',1,1)`,
        [smtp.port],
      )
    } finally {
      await db.end()
    }
    await lost.reload()
    await lost.locator('input[type=email]').fill('anna@guest.example')
    await button(lost, 'Code schicken').click()
    await heading(lost, 'Code und neues Passwort')
    await look(lost, 'reset-code')
    for (let i = 0; i < 100 && !smtp.messages.length; i++) await delay(100)
    const body = Buffer.from(smtp.messages[0]!.split('\r\n\r\n')[1]!, 'base64').toString()
    const code = /\b([A-Z2-9]{4} [A-Z2-9]{4} [A-Z2-9]{4})\b/.exec(body)?.[1]
    assert.ok(code)
    const replacement = secret()
    await lost.reload()
    await lost.locator('input[type=email]').fill('anna@guest.example')
    await button(lost, 'Code schicken').click()
    await lost.getByText(/Versuche es ab .*Postfach/).waitFor()
    await button(lost, 'Ich habe schon einen Code').click()
    await lost.getByLabel('Code, 12 Zeichen').fill(code.toLowerCase().replaceAll(' ', '-'))
    assert.equal(await lost.locator('input[name=code]').inputValue(), code)
    await lost.locator('input[name=password]').fill(replacement)
    await button(lost, 'Passwort speichern').click()
    await heading(lost, 'Dein neues Passwort gilt')
    await button(lost, 'Anmelden').click()
    await enter(lost, 'anna@guest.example', replacement)
    await button(lost, 'Anmelden').click()
    await heading(lost, 'Zweite Anmeldung')
  } finally {
    await browser.close()
  }
})
