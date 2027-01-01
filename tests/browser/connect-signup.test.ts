import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from 'pg'
import { local } from '../../tools/local.ts'
import { fakeSmtp } from '../smtp.ts'
import { launch } from './browser.ts'

await test('Connect keeps the pairing link through signup and the top-up link through an account switch', async () => {
  await using smtp = await fakeSmtp()
  await using t = await local({
    web: true,
    mail: { resolve: () => Promise.resolve('127.0.0.1'), plaintext: true, timeout: 5000 },
  })
  const browser = await launch()
  const pg = new Client({ connectionString: t.urls.migrate })
  await pg.connect()
  try {
    await pg.query(
      'UPDATE app.installation SET operator_id=$1, allow_registration=true, allow_organizations=true, registration_mode=$2',
      [t.fixture.owner.subject, 'code'],
    )
    await pg.query(
      `INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
       VALUES('smtp.example',$1,'tls','post@seo.example',1,1)`,
      [smtp.port],
    )
    const context = await browser.newContext({ viewport: { width: 375, height: 820 } })
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    await page.clock.install()
    const id = randomUUID()
    const installation = randomUUID()
    const funds = t.origin + '/o/studio-nord/funds?connect=' + installation
    let returns = 0
    const address = t.origin + '/connect/' + id
    const email = 'connect-signup@demo.example'
    let expired = false
    const calls: string[] = []
    const headers: Record<string, string> = {}
    // Simulate Cloud capabilities, the pairing request and the return address. Registration, code, new
    // organization and session use the server, which mails to a loopback server.
    await page.route('**/*', async (route) => {
      const request = route.request()
      const { origin, pathname } = new URL(request.url())
      if (origin !== t.origin) return route.abort()
      if (pathname === '/api/v1/capabilities') {
        const response = await route.fetch()
        const data = (await response.json()) as { release: string }
        headers['X-Crawl-Release'] = data.release
        return route.fulfill({
          response,
          json: { ...data, demo: false, sample: false, hosted: true, connect: true, signup: 'code' },
        })
      }
      if (pathname.endsWith('/installations/' + installation + '/origin')) {
        returns++
        return route.fulfill({ headers, json: { origin: 'http://127.0.0.1:3100' } })
      }
      if (pathname.endsWith('/connect-requests/' + id)) {
        calls.push(request.method())
        return route.fulfill({
          headers,
          json: {
            id,
            origin: 'http://127.0.0.1:3100',
            createdAt: Date.now() - 890_000,
            expiresAt: expired ? Date.now() - 1000 : Date.now() + 10_000,
            state: expired ? 'expired' : 'open',
            renews: null,
          },
        })
      }
      return route.continue()
    })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const password = page.locator('input[name=password]')
    await page.goto(address)
    await button('Passwort vergessen?').click()
    await page.getByRole('heading', { name: 'Passwort vergessen' }).waitFor()
    assert.equal(page.url(), address)
    await page.goBack()
    await button('Konto erstellen').click()
    await page.getByRole('heading', { name: 'Konto erstellen' }).waitFor()
    assert.equal(page.url(), address)
    await page.locator('input[type=email]').fill(email)
    await password.fill(t.password)
    await button('Konto erstellen').click()
    const code = page.getByLabel('Code, 6 Ziffern', { exact: true })
    await code.waitFor()
    assert.equal(page.url(), address)
    await page.reload()
    // The outbox keeps the code sealed, only the message shows it.
    for (let i = 0; i < 100 && !smtp.messages.length; i++) await delay(100)
    assert.equal(smtp.messages.length, 1)
    const text = Buffer.from(smtp.messages[0]!.split('\r\n\r\n')[1]!, 'base64').toString()
    const digits = text.match(/\b\d{6}\b/)?.[0]
    assert.ok(digits)
    await code.fill(digits)
    await password.fill(t.password)
    await button('Weiter').click()
    await button('Verbinden').waitFor()
    assert.equal(page.url(), address)
    assert.deepEqual(calls, ['GET'])
    const account = await pg.query(
      `SELECT m.role, u."emailVerified" AS verified FROM auth."user" u JOIN app.membership m ON m.user_id=u.id WHERE u.email=$1`,
      [email],
    )
    assert.deepEqual(account.rows, [{ role: 'owner', verified: true }])
    await page.getByText(/Bestätige die Anfrage bis/).waitFor()
    expired = true
    await page.clock.fastForward(12_000)
    await page.getByText('Die Anfrage ist abgelaufen').waitFor()
    const back = page.getByRole('link', { name: 'Zurück zur Installation' })
    assert.equal(await back.getAttribute('href'), 'http://127.0.0.1:3100/admin/connect')
    assert.equal(await button('Verbinden').count(), 0)
    assert.deepEqual(calls, ['GET', 'GET'])
    await page.reload()
    await page.getByText('Die Anfrage ist abgelaufen').waitFor()
    await back.waitFor()
    assert.deepEqual(calls, ['GET', 'GET', 'GET'])

    // A browser signed in to a different organization must not see the payer's data.
    await page.goto(funds + '&connect=' + randomUUID())
    await page.getByText('Keine Website verfügbar').waitFor()
    assert.equal(await button('Konto wechseln').count(), 0)
    await page.goto(funds)
    await button('Konto wechseln').waitFor()
    assert.equal(await back.count(), 0)
    assert.equal(returns, 0)
    assert.equal(await page.getByText('Studio Nord', { exact: true }).count(), 0)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    await button('Konto wechseln').click()
    await button('Passwort vergessen?').click()
    await page.getByRole('heading', { name: 'Passwort vergessen' }).waitFor()
    assert.equal(page.url(), funds)
    await page.goBack()
    await page.locator('input[type=email]').fill('owner@demo.example')
    await password.fill(t.password)
    await button('Anmelden').click()
    await page.getByRole('heading', { name: 'Team und Guthaben', exact: true }).waitFor()
    await back.waitFor()
    assert.equal(page.url(), funds)
    assert.equal(await back.getAttribute('href'), 'http://127.0.0.1:3100/admin/connect')
    assert.equal(returns, 1)
  } finally {
    await pg.end()
    await browser.close()
  }
})
