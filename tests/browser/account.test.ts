import assert from 'node:assert/strict'
import { test } from 'node:test'
import { issueCode } from '@crawlfoundry/database/operator'
import { blankInstallation } from '../../tools/local.ts'
import { secret } from '../../tools/postgres.ts'
import { launch } from './browser.ts'
import { accessibility, verifyLayout } from './checks.ts'

await test('personal profile, security, language and theme work across two independent browsers', async () => {
  await using t = await blankInstallation({ web: true, worker: false })
  const browser = await launch()
  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
    })
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    const other = await browser.newContext({
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:146.0) Gecko/20100101 Firefox/146.0',
    })
    const endpoint = t.origin + '/api/v1'
    const headers = { origin: t.origin }
    const credentials = { email: 'account@owner.example', password: secret() }
    const next = secret()
    const setup = await page.request.post(endpoint + '/setup', {
      headers,
      data: {
        ...credentials,
        language: 'de',
        code: await issueCode(t.urls.migrate, t.epoch),
        organization: 'Küste',
      },
    })
    assert.equal(setup.status(), 200)
    const signIn = (password: string) =>
      other.request.post(endpoint + '/login', {
        headers,
        data: { email: credentials.email, password },
      })
    const signedIn = async () => (await other.request.get(endpoint + '/dashboard')).status()
    assert.equal((await signIn(credentials.password)).status(), 200)
    const urls: string[] = []
    const errors: string[] = []
    page.on('request', (req) => urls.push(req.url()))
    page.on('pageerror', (error) => errors.push(error.message))
    const main = page.getByRole('main')
    const click = (name: string) => main.getByRole('button', { name, exact: true }).click()
    const text = (value: string) => main.getByText(value, { exact: true }).waitFor()
    await page.goto(t.origin + '/account')
    await text(credentials.email)
    await verifyLayout(page, 'Account profile')
    await accessibility(page)
    const name = main.getByLabel('Anzeigename')
    await click('Name ändern')
    await name.fill('Mareike Kühn')
    await click('Speichern')
    await text('Profil gespeichert.')
    await page.reload()
    await text('Mareike Kühn')
    // Readable paths load a new document on goto, so visit the dashboard inside the app.
    await page.getByRole('link', { name: 'Crawl Foundry', exact: true }).click()
    await main.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor()
    await page.goBack()
    await text('Mareike Kühn')
    // Return while the previous save is still in flight. Its response must not strand the
    // new observer on a cancelled first read.
    const reopened = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const address = endpoint + '/account'
    await page.route(address, async (route) => {
      const response = await route.fetch()
      if (route.request().method() === 'POST') {
        await reopened.promise
        await route.fulfill({ response })
      } else {
        reopened.resolve()
        await release.promise
        // The committed profile supersedes this read. Abort it if the app hasn't already done so.
        await route.abort().catch((error: unknown) => {
          if (!(error instanceof Error && error.message.includes('Route is already handled')))
            throw error
        })
      }
    })
    try {
      await click('Name ändern')
      await name.fill('Mareike')
      const submitted = page.waitForRequest(address)
      await click('Speichern')
      await submitted
      // Browser history leaves the page and its open dialog without a new document.
      await page.goForward()
      await main.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor()
      assert.equal(new URL(page.url()).pathname, '/')
      await page.goBack()
      await text('Mareike')
      assert.equal(new URL(page.url()).pathname, '/account')
    } finally {
      reopened.resolve()
      release.resolve()
      await page.unroute(address)
    }
    await page.setViewportSize({ width: 375, height: 814 })
    // The setup left its language as the default of the account. From here every browser decides.
    await main.getByText(/^Deutsch · Helle Darstellung\./).waitFor()
    // The local choice must survive the dashboard read after removing the account default.
    const dashboard = endpoint + '/dashboard'
    const resume = Promise.withResolvers<void>()
    await page.route(dashboard, async (route) => {
      await resume.promise
      await route.continue()
    })
    try {
      const read = page.waitForRequest(dashboard)
      await click('Nur diesen Browser verwenden')
      await read
      await text('Kontovorgabe entfernt. Jeder Browser verwendet wieder seine eigene Auswahl.')
      await click('English')
      await click('Dark theme')
      assert.equal(await main.getByRole('button', { name: 'Save as account default' }).count(), 1)
    } finally {
      resume.resolve()
      await page.unrouteAll({ behavior: 'wait' })
    }
    await verifyLayout(page, 'Profile EN mobile')
    const second = await other.newPage()
    second.setDefaultTimeout(20_000)
    await second.goto(t.origin + '/#/konto')
    await second.getByRole('main').getByText(credentials.email, { exact: true }).waitFor()
    await second.locator('html[lang=de][data-theme=light]').waitFor()
    await click('Save as account default')
    await text('Account default saved.')
    await second.locator('html[lang=en][data-theme=dark]').waitFor()
    await second.reload()
    await second.getByRole('button', { name: 'Update default' }).waitFor()
    await second.locator('html[lang=en][data-theme=dark]').waitFor()
    assert.equal(await second.evaluate(() => localStorage.getItem('cf.lang')), null)
    await second.screenshot({
      path: '.agent-work/staging/browser/account-default-1440.png',
      fullPage: true,
    })
    await page.screenshot({
      path: '.agent-work/staging/browser/account-default-375.png',
      fullPage: true,
    })
    await accessibility(page)
    await click('Deutsch')
    await click('Vorgabe aktualisieren')
    await text('Kontovorgabe gespeichert.')
    await second.locator('html[lang=de][data-theme=dark]').waitFor()
    await click('Nur diesen Browser verwenden')
    await second.locator('html[lang=de][data-theme=light]').waitFor()
    await page.locator('html[lang=en][data-theme=dark]').waitFor()
    await second.close()
    await click('Deutsch')
    await click('Persönlich · Profil')
    await main.getByRole('link', { name: 'Sicherheit', exact: true }).click()
    assert.equal(new URL(page.url()).pathname, '/account/security')
    // Every place is listed, the current one first and without a way to end it.
    const places = main.getByRole('listitem').filter({ hasText: /angemeldet (bis|seit)/ })
    await places
      .first()
      .getByText(/^Dieser Browser · angemeldet bis /)
      .waitFor()
    assert.equal(await places.first().getByRole('button').count(), 0)
    await places.first().getByText('Chrome auf Windows', { exact: true }).waitFor()
    await places.nth(1).getByText('Firefox auf macOS', { exact: true }).waitFor()
    const before = await places.count()
    assert.ok(before > 1)
    await verifyLayout(page, 'Account security DE mobile')
    await accessibility(page)
    const revoke = 'Andere Sitzungen beenden'
    const dialog = page.getByRole('dialog')
    await click(revoke)
    await dialog.getByRole('button', { name: 'Abbrechen' }).click()
    assert.equal(await signedIn(), 200)
    await click(revoke)
    await dialog.getByRole('button', { name: revoke }).click()
    await text('Andere Sitzungen beendet.')
    assert.equal(await signedIn(), 401)
    assert.equal((await signIn(credentials.password)).status(), 200)
    await click('Sitzungen prüfen')
    // One other session ends on its own, this one stays.
    await main.getByText(/^Zuletzt genutzt .* · angemeldet seit /).waitFor()
    assert.equal(await places.count(), 2)
    for (const width of [1440, 375]) {
      await page.setViewportSize({ width, height: 860 })
      await verifyLayout(page, 'Account sessions ' + width)
      await page.screenshot({ path: `.agent-work/staging/browser/account-sessions-${width}.png` })
    }
    await places
      .nth(1)
      .getByRole('button', { name: /^Sitzung beenden: / })
      .click()
    await text('Sitzung beendet.')
    assert.equal(await signedIn(), 401)
    await places.nth(1).waitFor({ state: 'detached' })
    assert.equal((await signIn(credentials.password)).status(), 200)
    await click('Sitzungen prüfen')
    await places.nth(1).waitFor()
    await click('Passwort ändern')
    const password = async (value: string, confirmation = next) => {
      await main.getByLabel('Aktuelles Passwort').fill(value)
      await main.getByLabel('Neues Passwort', { exact: true }).fill(next)
      await main.getByLabel('Neues Passwort bestätigen').fill(confirmation)
      await dialog.getByRole('button', { name: 'Passwort ändern' }).click()
    }
    await password(credentials.password, secret())
    await text('Die neuen Passwörter stimmen nicht überein.')
    await password(secret())
    await text('Das aktuelle Passwort stimmt nicht.')
    assert.equal(await signedIn(), 200)
    await password(credentials.password)
    await text('Passwort geändert und andere Sitzungen beendet.')
    assert.equal(await signedIn(), 401)
    assert.equal((await signIn(next)).status(), 200)
    const stored = await page.evaluate(() =>
      JSON.stringify([
        localStorage,
        sessionStorage,
        document.body.innerText,
        ...Array.from(document.querySelectorAll('input'), (input) => input.value),
      ]),
    )
    for (const value of [credentials.password, next]) {
      assert.ok(!stored.includes(value))
      assert.ok(urls.every((url) => !url.includes(value)))
    }
    await click('Abmelden')
    await page.locator('input[type=email]').waitFor()
    // The sign-in page keeps the look this browser showed last.
    await page.locator('html[lang=de][data-theme=dark]').waitFor()
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})
