import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { issueCode } from '@crawlfoundry/database/operator'
import { blankInstallation } from '../../tools/local.ts'
import { secret } from '../../tools/postgres.ts'
import { accessibility, verifyLayout } from './checks.ts'

await test('personal profile, security, language and theme work across two independent browsers', async () => {
  await using t = await blankInstallation({ web: true, worker: false })
  const browser = await chromium.launch()
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    page.setDefaultTimeout(9000)
    const other = await browser.newContext()
    const endpoint = t.origin + '/api/v1'
    const headers = { origin: t.origin }
    const credentials = { email: 'account@owner.example', password: secret() }
    const next = secret()
    const setup = await page.request.post(endpoint + '/setup', {
      headers,
      data: { ...credentials, code: await issueCode(t.urls.migrate, t.epoch), organization: 'Küste' },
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
    await name.fill('Mareike Kühn')
    await click('Speichern')
    await text('Profil gespeichert.')
    await page.reload()
    await name.waitFor()
    assert.equal(await name.inputValue(), 'Mareike Kühn')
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
      await name.fill('Mareike')
      const submitted = page.waitForRequest(address)
      await click('Speichern')
      await submitted
      // Readable paths load a new document on goto, so leave and return inside the app.
      await page.getByRole('button', { name: 'Crawl Foundry', exact: true }).click()
      await main.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor()
      assert.equal(new URL(page.url()).pathname, '/')
      // Browser history returns without a new document as well.
      await page.goBack()
      await name.waitFor()
      assert.equal(new URL(page.url()).pathname, '/account')
      assert.equal(await name.inputValue(), 'Mareike')
    } finally {
      reopened.resolve()
      release.resolve()
      await page.unroute(address)
    }
    await page.setViewportSize({ width: 375, height: 814 })
    await click('English')
    await click('Dark theme')
    await verifyLayout(page, 'Profile EN mobile')
    const second = await other.newPage()
    second.setDefaultTimeout(12500)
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
    await click('Sicherheit')
    await text('Weitere aktive Sitzungen')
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
    const password = async (value: string, confirmation = next) => {
      await main.getByLabel('Aktuelles Passwort').fill(value)
      await main.getByLabel('Neues Passwort', { exact: true }).fill(next)
      await main.getByLabel('Neues Passwort bestätigen').fill(confirmation)
      await click('Passwort ändern')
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
    await page.locator('html[lang=de][data-theme=light]').waitFor()
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})
