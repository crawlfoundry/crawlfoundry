import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Issued, Settings } from '@crawlfoundry/contracts/settings'
import { local } from '../../tools/local.ts'
import { launch } from './browser.ts'
import { verifyLayout, accessibility } from './checks.ts'
import { readHeaders } from '../client.ts'

await test('settings save individual sections, drive the audit dialog and revoke a single read key without persisting it in the browser', async () => {
  await using t = await local({ web: true, worker: false })
  const browser = await launch()
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 940 } })
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    const errors: string[] = []
    const requests: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('request', (req) => requests.push(req.url()))
    const button = (name: string) => page.getByRole('button', { name, exact: true }).first()
    const click = (name: string) => button(name).click()
    const navigate = (name: string) => page.getByRole('link', { name, exact: true }).click()
    await page.goto(t.origin)
    await click('Demo öffnen')
    await navigate('Einstellungen')
    const dialog = page.getByRole('dialog')
    const name = page.getByLabel('Name der Website')
    await button('Angaben ändern').waitFor()
    await verifyLayout(page, 'Settings general')
    await accessibility(page)
    await page.screenshot({ path: '.agent-work/staging/browser/website.png', fullPage: true })
    const first = page.url()
    const tab = await context.newPage()
    tab.setDefaultTimeout(20_000)
    tab.on('pageerror', (error) => errors.push(error.message))
    await tab.goto(first)
    await tab.getByRole('button', { name: 'Angaben ändern' }).click()
    await tab.getByLabel('Name der Website').fill('Parallel')
    await click('Angaben ändern')
    await name.fill('Garten Nord')
    await page.getByRole('combobox', { name: 'Markt', exact: true }).selectOption('AT')
    await click('Speichern')
    await page.getByText('Einstellungen gespeichert').waitFor()
    await tab.getByText(/Eine andere Person oder ein anderer Tab/).waitFor()
    assert.equal(await tab.getByLabel('Name der Website').inputValue(), 'Parallel')
    await tab.getByRole('button', { name: 'Aktuelle Werte laden' }).click()
    assert.equal(await tab.getByLabel('Name der Website').inputValue(), 'Garten Nord')
    await tab.close()
    await page.reload()
    await click('Angaben ändern')
    assert.equal(await name.inputValue(), 'Garten Nord')
    assert.equal(await page.getByRole('combobox', { name: 'Markt', exact: true }).inputValue(), 'AT')
    await click('Abbrechen')
    await navigate('Crawler')
    const pageLimit = 50
    await click('Seiten je Crawl: Ändern')
    await page.getByRole('combobox', { name: 'Seiten je Crawl' }).selectOption(String(pageLimit))
    // A recent settings response is shared between routes. Verify the saved
    // value and the subsequent dialog, independent of an extra navigation GET.
    const update = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/settings'),
    )
    await click('Speichern')
    const response = await update
    assert.equal(response.status(), 200)
    assert.equal(Settings.parse(await response.json()).pageLimit, pageLimit)
    await page.getByText('Einstellungen gespeichert').waitFor()
    await navigate('Site Audit')
    await click('Beispiel prüfen')
    await dialog.getByText(String(pageLimit), { exact: true }).waitFor()
    await dialog.getByRole('button', { name: 'Abbrechen' }).click()
    await navigate('Einstellungen')
    await navigate('Zugriff')
    await click('Leseschlüssel erstellen')
    await page.getByRole('combobox', { name: 'Schnittstelle' }).selectOption('api')
    await page.getByLabel('Client-Name').fill('external-reader')
    await dialog.getByText('garten.example', { exact: true }).waitFor()
    const received = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/readers'),
    )
    await dialog.getByRole('button', { name: 'Leseschlüssel erstellen' }).click()
    const issued = Issued.parse(await (await received).json())
    await dialog.getByText(/Dein einmalig sichtbarer Schlüssel/).waitFor()
    assert.ok(issued.token === (await dialog.locator('input').inputValue()))
    const endpoint = t.origin + '/api/v1/workspaces/' + t.fixture.a + '/context'
    const read = (grant = { token: issued.token, identity: { client: issued.client } }) =>
      context.request.get(endpoint, { headers: readHeaders(grant) })
    assert.equal((await read()).status(), 200)
    assert.equal((await read(t.fixture.apiKey)).status(), 200)
    await page.keyboard.press('Escape')
    const revoke = 'Widerrufen · external-reader'
    await button(revoke).waitFor()
    assert.ok(!requests.some((url) => url.includes(issued.token)))
    assert.ok(
      !(
        await page.evaluate(() =>
          JSON.stringify([
            localStorage,
            sessionStorage,
            document.body.innerText,
            ...Array.from(document.querySelectorAll('input'), (e) => e.value),
          ]),
        )
      ).includes(issued.token),
    )
    for (const width of [1440, 1024, 768, 375]) {
      await page.setViewportSize({ width, height: 900 })
      await verifyLayout(page, 'Access ' + width)
      if (width === 375)
        await page.screenshot({ path: '.agent-work/staging/browser/access-mobile.png', fullPage: true })
    }
    await accessibility(page)
    await click(revoke)
    await dialog.getByRole('button', { name: 'Widerrufen' }).click()
    await page.getByText('Zugriff widerrufen', { exact: true }).waitFor()
    assert.equal((await read()).status(), 401)
    assert.equal((await read(t.fixture.apiKey)).status(), 200)
    await button('Website · Zugriff').click()
    await navigate('Profil')
    await click('English')
    await click('Dark theme')
    await verifyLayout(page, 'Account EN mobile')
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})
