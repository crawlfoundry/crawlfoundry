// Without the consent of the administrator no program reads or buys data on a self-hosted
// installation. Whoever connects one reads it there, and the administrator allows it in place.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Locator, Page } from 'playwright'
import { Client } from 'pg'
import { exampleRates } from '../keyword-orders.ts'
import { fits, looks, program, still } from './agents.ts'
import { product } from './product.ts'

const local = 'http://127.0.0.1:43123/return'
const allow = 'Verbundene Programme dürfen gekaufte Daten lesen und einkaufen'
const confirm = 'Damit bestätigst du, dass dein Vertrag mit DataForSEO das erlaubt.'
const missing = 'Programme dürfen hier noch keine Daten kaufen oder gekaufte Daten lesen.'
const inView = (box: Locator) =>
  box.evaluate((element) => {
    const { top, bottom } = element.getBoundingClientRect()
    const frame = element.closest('dialog')!.getBoundingClientRect()
    return top >= frame.top && bottom <= frame.bottom
  })
const may = (page: Page, name: string) =>
  page
    .getByRole('group', { name: /^Was darf/ })
    .getByRole('button', { name, exact: true })
    .click()

await test('the administrator allows it where somebody connects a program', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const rates = exampleRates({ channel: 'selfhost' })
  const p = resources.use(await product({ keywordRates: rates }, undefined, undefined, { open: false }))
  const { site, context, page: app } = p
  const { owner, editor, org } = site.fixture
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  resources.defer(() => admin.end())
  const operator = (id: string) => admin.query('UPDATE app.installation SET operator_id=$1', [id])
  const consents = async () =>
    (
      await admin.query<{ wording: string; confirmed_by: string; revoked_by: string | null }>(
        `SELECT wording,confirmed_by,revoked_by FROM billing.supplier_agreement
         WHERE confirmed_by IS NOT NULL ORDER BY created_at,revoked_at NULLS LAST`,
      )
    ).rows
  const open = async (name = 'Claude Code') => {
    const { page } = await program(site.origin, name, local).open(context)
    await page.locator('.va-two').waitFor()
    return page
  }

  await suite.test('anyone else reads who can', async () => {
    await operator(editor.subject)
    const page = await open()
    const line = page.locator('.va-allow')
    await line
      .getByText(`${missing} Jana Wolf kann das in den Einstellungen unter „Betreiber“ freigeben.`)
      .waitFor()
    assert.equal(await line.getByRole('button').count(), 0)
    // It belongs to buying. Without it the line goes, its room stays.
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 })
      const room = await still(page, ['.va-two', '.va-sum', '.va-go'])
      await may(page, 'Nur lesen')
      assert.equal(await line.isVisible(), false)
      await room.check('nothing is bought at ' + String(width))
      await may(page, 'Lesen und schreiben')
      await line.waitFor()
      await room.check('something is bought at ' + String(width))
    }
    await looks(page, 'consent-other')
    // Somebody whose name this organization does not know stays unnamed.
    await admin.query('UPDATE app.membership SET active=false WHERE user_id=$1 AND organization_id=$2', [
      editor.subject,
      org,
    ])
    await page.close()
    const again = await open()
    await again
      .locator('.va-allow')
      .getByText(`${missing} Der Admin dieser Installation kann das freigeben.`)
      .waitFor()
    await again.close()
  })

  await suite.test('the administrator does it in place, by keyboard', async () => {
    await operator(owner.subject)
    const page = await open()
    const line = page.locator('.va-allow')
    await line.getByText(missing, { exact: true }).waitFor()
    await looks(page, 'consent-admin')
    const room = await still(page, ['.va-two', '.va-allow', '.va-sum', '.va-go'])
    await line.getByRole('button', { name: 'Freigeben' }).focus()
    await page.keyboard.press('Enter')
    const window = page.getByRole('dialog', { name: 'DataForSEO' })
    const box = window.getByRole('checkbox', { name: new RegExp('^' + allow) })
    await box.waitFor()
    // The keyboard stands on the box, and it starts empty.
    assert.ok(await box.evaluate((element) => element === document.activeElement))
    assert.ok(await inView(box), 'the box is in the visible part of the window')
    assert.equal(await box.isChecked(), false)
    await window.getByText(confirm, { exact: true }).waitFor()
    await window.getByLabel('API-Login').fill('betrieb@garten.example')
    await window.getByLabel('API-Passwort').fill('nur-fuer-den-test')
    await box.focus()
    const shape = await still(page, ['dialog[open]', '.prv-programs'])
    await page.keyboard.press('Space')
    assert.equal(await box.isChecked(), true)
    await shape.check('the box is ticked')
    await window.getByRole('button', { name: 'Speichern' }).focus()
    await page.keyboard.press('Enter')
    await window.getByText('Gespeichert. Die Änderung gilt sofort.').waitFor()
    await looks(page, 'consent-window', 'dialog[open]')
    await page.keyboard.press('Escape')
    // The page of the program is still there, unanswered and in its place.
    await line.getByText('Programme dürfen hier Daten kaufen und gekaufte Daten lesen.').waitFor()
    await room.check('the administrator allowed it')
    assert.match(page.url(), /\/oauth\/consent/)
    await looks(page, 'consent-done')
    assert.deepEqual(await consents(), [
      { wording: `${allow}. ${confirm}`, confirmed_by: owner.subject, revoked_by: null },
    ])
    await page.close()
  })

  await suite.test('it can be withdrawn and given without the access', async () => {
    await app.goto(site.origin + '/admin/providers')
    const main = app.getByRole('main')
    const row = main.getByRole('row').filter({ hasText: 'DataForSEO' })
    const window = app.getByRole('dialog', { name: 'DataForSEO' })
    const box = window.getByRole('checkbox', { name: new RegExp('^' + allow) })
    const save = window.getByRole('button', { name: 'Speichern' })
    await row.getByRole('button', { name: /^Bearbeiten/ }).click()
    assert.equal(await box.isChecked(), true)
    assert.ok(await save.isDisabled())
    const requests: string[] = []
    app.on('request', (request) => {
      if (request.method() === 'POST') requests.push(new URL(request.url()).pathname)
    })
    await box.press('Space')
    await save.click()
    await window.getByText('Gespeichert. Die Änderung gilt sofort.').waitFor()
    assert.equal((await consents())[0]?.revoked_by, owner.subject)
    await box.press('Space')
    await save.click()
    await window.getByText('Gespeichert. Die Änderung gilt sofort.').waitFor()
    assert.deepEqual(requests, Array(2).fill('/api/v1/operator/providers/programs'))
    assert.equal((await consents()).length, 2)
    // Another account is another contract, so the box is empty again.
    await window.getByLabel('API-Login').fill('neu@garten.example')
    assert.equal(await box.isChecked(), false)
    await window.getByLabel('API-Login').fill('betrieb@garten.example')
    assert.equal(await box.isChecked(), true)
    await app.keyboard.press('Escape')
    // The log of the installation names the person.
    await app.goto(site.origin + '/admin')
    await main.getByText('Daten für Programme gesperrt, von Robin Keller', { exact: true }).waitFor()
    await looks(app, 'consent-log')
  })

  await suite.test('the same for a key, in English', async () => {
    await app.goto(site.origin + '/admin/providers')
    await app.getByRole('button', { name: 'Sprache wechseln · EN' }).click()
    const window = app.getByRole('dialog', { name: 'DataForSEO' })
    const box = window.getByRole('checkbox', {
      name: /^Connected programs may read purchased data and buy more/,
    })
    const main = app.getByRole('main')
    await main
      .getByRole('row')
      .filter({ hasText: 'DataForSEO' })
      .getByRole('button', { name: /^Edit/ })
      .click()
    await window
      .getByText('This confirms that your contract with DataForSEO allows it.', { exact: true })
      .waitFor()
    await box.press('Space')
    await window.getByRole('button', { name: 'Save' }).click()
    await window.getByText('Saved. The change applies immediately.').waitFor()
    await looks(app, 'consent-window-en', 'dialog[open]')
    await app.keyboard.press('Escape')

    await app.goto(site.origin + '/o/studio-nord/settings/agents/connect/own')
    const key = app.getByRole('dialog', { name: 'Create key' })
    await key.getByRole('button', { name: 'Next' }).click()
    await key.getByRole('button', { name: 'Read and write' }).click()
    const line = key.locator('.va-allow')
    await line.getByText('Programs may not buy data or read purchased data here yet.').waitFor()
    await fits(app, 'a key without the consent')
    await looks(app, 'consent-key-en', 'dialog[open]')
    const room = await still(app, ['dialog[open]', '.va-allow', '.step-form > .actions'])
    await line.getByRole('button', { name: 'Allow' }).click()
    assert.ok(await box.evaluate((element) => element === document.activeElement))
    await box.press('Space')
    await window.getByRole('button', { name: 'Save' }).click()
    await window.getByText('Saved. The change applies immediately.').waitFor()
    await app.keyboard.press('Escape')
    await line.getByText('Programs may buy data and read purchased data here.').waitFor()
    await room.check('allowed beside the key')
    await looks(app, 'consent-key-done', 'dialog[open]')
    await line.getByRole('button', { name: 'Change' }).click()
    await box.waitFor()
    // Opened again, the window starts at the box just the same.
    assert.ok(await box.evaluate((element) => element === document.activeElement))
    assert.ok(await inView(box), 'the box is in the visible part of the window')
    await looks(app, 'consent-window-dark', 'dialog[open]')
    await app.keyboard.press('Escape')
    assert.equal(
      (await consents()).at(-1)?.wording,
      'Connected programs may read purchased data and buy more. This confirms that your contract with DataForSEO allows it.',
    )
  })
  p.clean()
})
