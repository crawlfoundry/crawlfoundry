import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Issued, Settings } from '@crawlfoundry/contracts/settings'
import { local } from '../../tools/local.ts'
import { launch } from './browser.ts'
import { verifyLayout, accessibility } from './checks.ts'
import { readHeaders } from '../client.ts'
import { featureClient, ok } from '../features.ts'
import { switchLanguage, switchTheme } from './language.ts'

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
    const row = (tab: typeof page, label: string) => tab.getByRole('form', { name: label, exact: true })
    const name = row(page, 'Name').getByLabel('Name')
    await button('Name ändern').waitFor()
    await verifyLayout(page, 'Settings general')
    await accessibility(page)
    await page.screenshot({ path: '.agent-work/staging/browser/website.png', fullPage: true })
    const first = page.url()
    const tab = await context.newPage()
    tab.setDefaultTimeout(20_000)
    tab.on('pageerror', (error) => errors.push(error.message))
    await tab.goto(first)
    const parallel = row(tab, 'Name')
    await tab.getByRole('button', { name: 'Name ändern' }).click()
    await parallel.getByLabel('Name').fill('Parallel')
    await click('Name ändern')
    await name.fill('Garten Nord')
    await name.press('Enter')
    await page.getByText('Gespeichert', { exact: true }).waitFor()
    // Closing a line gives the keyboard back to its pencil.
    await page.waitForFunction(
      () => document.activeElement?.getAttribute('aria-label') === 'Name ändern',
    )
    // Another detail of the same website is no conflict, the same one is.
    const market = row(tab, 'Markt')
    await tab.getByRole('button', { name: 'Markt ändern' }).click()
    await market.getByRole('combobox', { name: 'Land' }).selectOption('AT')
    await market.getByRole('button', { name: 'Speichern' }).click()
    await market.waitFor({ state: 'detached' })
    await parallel.getByRole('button', { name: 'Speichern' }).click()
    await parallel.getByText(/Eine andere Person oder ein anderer Tab/).waitFor()
    assert.equal(await parallel.getByLabel('Name').inputValue(), 'Parallel')
    await parallel.getByRole('button', { name: 'Aktuelle Werte laden' }).click()
    await tab.getByRole('group', { name: 'Name' }).getByText('Garten Nord', { exact: true }).waitFor()
    await tab.close()
    await page.reload()
    await page.getByRole('group', { name: 'Markt' }).getByText('Österreich, Deutsch').waitFor()
    await click('Name ändern')
    assert.equal(await name.inputValue(), 'Garten Nord')
    await name.press('Escape')
    await name.waitFor({ state: 'detached' })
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
    // Keys of one website are older than those of an organization. The page still lists and revokes them.
    const owner = await featureClient(t, 'owner')
    const issued = Issued.parse(
      await ok(
        await owner.call('settings/readers', {
          requestId: randomUUID(),
          client: 'external-reader',
          domain: 'garten.example',
          kind: 'api',
          scope: 'audit:read',
          confirmed: true,
        }),
      ),
    )
    await page.reload()
    const endpoint = t.origin + '/api/v1/workspaces/' + t.fixture.a + '/context'
    const read = (grant = { token: issued.token, identity: { client: issued.client } }) =>
      context.request.get(endpoint, { headers: readHeaders(grant) })
    assert.equal((await read()).status(), 200)
    assert.equal((await read(t.fixture.apiKey)).status(), 200)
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
    await page.getByText('external-reader ist widerrufen', { exact: true }).waitFor()
    assert.equal((await read()).status(), 401)
    assert.equal((await read(t.fixture.apiKey)).status(), 200)
    await button('Website · Zugriff').click()
    await navigate('Profil')
    await switchLanguage(page, 'EN')
    await switchTheme(page, 'dark')
    await verifyLayout(page, 'Account EN mobile')
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})
