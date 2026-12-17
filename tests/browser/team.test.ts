import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium, type Page } from 'playwright'
import { local } from '../../tools/local.ts'
import { accessibility, verifyLayout } from './checks.ts'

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

await test('team scopes, single-use links, explicit renewal, revocation and ownership work across separate sessions', async () => {
  await using t = await local({ web: true, worker: false })
  const browser = await chromium.launch()
  const url = t.origin + '/#/org/team?org=' + t.fixture.org
  const errors: string[] = []
  async function visit(profile: 'owner' | 'editor' | 'reader') {
    const context = await browser.newContext({ viewport: { width: 1440, height: 940 } })
    const account = await context.request.post(t.origin + '/api/v1/demo', {
      headers: { origin: t.origin },
      data: { profile },
    })
    assert.equal(account.status(), 200)
    const page = await context.newPage()
    page.setDefaultTimeout(9000)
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
    await page.getByRole('heading', { name: 'Team', exact: true }).waitFor()
    return page
  }
  try {
    const page = await visit('owner')
    const main = page.getByRole('main')
    const dialog = page.getByRole('dialog')
    const click = (name: string) => main.getByRole('button', { name, exact: true }).click()
    const submit = (name: string) => dialog.getByRole('button', { name, exact: true }).click()
    const receipt = (value: string) => main.getByText(value, { exact: true }).waitFor()
    await receipt('Eli Bach')
    assert.equal(await main.getByText('Alex Jordan', { exact: true }).count(), 0)
    for (const width of [1440, 1024, 768, 375]) {
      await page.setViewportSize({ width, height: 855 })
      await verifyLayout(page, 'Team ' + width)
    }
    const details = main.getByRole('button', { name: 'Details für Eli Bach' })
    await details.press('Enter')
    assert.equal(await details.getAttribute('aria-expanded'), 'true')
    await main
      .getByRole('row')
      .filter({ hasText: 'reader@demo.example' })
      .getByText('garten.example', { exact: true })
      .waitFor()
    await verifyLayout(page, 'Team member details')
    await accessibility(page)
    await details.press('Space')
    assert.equal(await details.getAttribute('aria-expanded'), 'false')
    assert.equal(await main.getByText('reader@demo.example', { exact: true }).count(), 0)
    const mail = 'team@agency.example'
    await click('Mitglied einladen')
    await dialog.getByLabel('E-Mail-Adresse').fill(mail)
    const create = dialog.getByRole('button', { name: 'Einladungslink erstellen' })
    assert.ok(await create.isDisabled())
    await dialog.getByRole('checkbox', { name: 'garten.example' }).check()
    const billing = dialog.getByRole('checkbox', { name: 'Rechnungen und Aufladen' })
    await billing.check()
    await dialog.getByRole('combobox', { name: 'Zugriffsstufe' }).selectOption('customer')
    assert.equal(await billing.count(), 0)
    await verifyLayout(page, 'Client invitation mobile')
    await accessibility(page)
    await create.click()
    const first = await copyOnce(page)
    await page.reload()
    await receipt(mail)
    assert.ok(!(await page.locator('body').innerText()).includes(first))
    await click('Link erneuern für ' + mail)
    await submit('Abbrechen')
    await click('Link erneuern für ' + mail)
    await submit('Link erneuern')
    const replacement = await copyOnce(page)
    assert.ok(first !== replacement)

    await click('Zugriff für Eli Bach ändern')
    await dialog.getByRole('combobox', { name: 'Zugriffsstufe' }).selectOption('manage')
    await submit('Speichern')
    await receipt('Zugriff geändert.')
    const manager = await visit('reader')
    const mine = manager.getByRole('main')
    await mine.getByText('Eli Bach', { exact: true }).waitFor()
    assert.equal(await mine.getByText(mail, { exact: true }).count(), 0)
    assert.equal(await mine.getByText('Jana Wolf', { exact: true }).count(), 0)
    await mine.getByRole('button', { name: 'Mitglied einladen' }).click()
    const limited = manager.getByRole('dialog')
    assert.equal(await limited.getByRole('combobox', { name: 'Rolle' }).count(), 0)
    assert.equal(
      await limited.locator('option[value="manage"],option[value="all"],option[value="none"]').count(),
      0,
    )
    assert.equal(await limited.getByRole('checkbox').count(), 1)
    await limited.getByRole('checkbox', { name: 'garten.example' }).check()
    // A delegate cannot use invitation conflicts to read another issuer's invitation or its rights.
    await limited.getByLabel('E-Mail-Adresse').fill(mail)
    await limited.getByRole('button', { name: 'Einladungslink erstellen' }).click()
    assert.equal(
      await limited.getByRole('alert').innerText(),
      'Die Einladung konnte nicht erstellt werden. Prüfe die Eingaben und lade die Teamseite neu.',
    )
    assert.equal(await limited.locator('code').count(), 0)
    await limited.getByLabel('E-Mail-Adresse').fill('coeditor@agency.example')
    await limited.getByRole('button', { name: 'Einladungslink erstellen' }).click()
    await copyOnce(manager)
    await mine.getByText('coeditor@agency.example', { exact: true }).waitFor()
    await manager.context().close()

    await page.reload()
    await receipt('coeditor@agency.example')
    await click('Einladung für ' + mail + ' widerrufen')
    await submit('Einladung widerrufen')
    await receipt('Einladung widerrufen.')
    assert.equal(await main.getByText(mail, { exact: true }).count(), 0)
    await click('Zugriff für Eli Bach ändern')
    await submit('Mitglied entfernen')
    await submit('Abbrechen')
    await click('Zugriff für Eli Bach ändern')
    await submit('Mitglied entfernen')
    await submit('Mitglied entfernen')
    await receipt('Mitglied entfernt.')
    assert.equal(await main.getByText('coeditor@agency.example', { exact: true }).count(), 0)

    await click('Zugriff für Jana Wolf ändern')
    assert.equal(await dialog.getByRole('button', { name: 'Inhaberschaft übertragen' }).count(), 0)
    await dialog.getByRole('combobox', { name: 'Rolle' }).selectOption('admin')
    await submit('Speichern')
    await receipt('Zugriff geändert.')
    await click('Zugriff für Jana Wolf ändern')
    await submit('Inhaberschaft übertragen')
    const transfer = dialog.getByRole('button', { name: 'Inhaberschaft übertragen' })
    assert.ok(await transfer.isDisabled())
    await dialog.getByRole('textbox').fill('editor@demo.example')
    await transfer.click()
    await main.getByRole('button', { name: 'Organisation verlassen' }).waitFor()
    const successor = await visit('editor')
    await successor.getByRole('row', { name: /Jana Wolf.*Inhaber/ }).waitFor()
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.getByRole('button', { name: 'Sprache wechseln · EN', exact: true }).first().click()
    await page.getByRole('button', { name: 'Dark theme', exact: true }).first().click()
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
    await successor.getByText('Du bist noch allein', { exact: true }).waitFor()
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})
