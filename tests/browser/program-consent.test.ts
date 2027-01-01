// Without the consent of the administrator no program reads or buys data on a self-hosted
// installation. Whoever connects one reads it there, and the administrator allows it in place.
import { modelProbe } from '../visibility-model.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { Client } from 'pg'
import { exampleRates } from '../keyword-orders.ts'
import { fits, looks, program, still } from './agents.ts'
import { guided } from './guide.ts'
import { product } from './product.ts'
import { switchLanguage } from './language.ts'

const local = 'http://127.0.0.1:43123/return'
const allow = 'Verbundene Programme dürfen gekaufte Daten lesen und einkaufen'
const confirm = 'Damit bestätigst du, dass dein Vertrag mit DataForSEO das erlaubt.'
const missing = 'Programme dürfen hier noch keine Daten kaufen oder gekaufte Daten lesen.'
const may = (page: Page, name: string) =>
  page
    .getByRole('group', { name: /^Was darf/ })
    .getByRole('button', { name, exact: true })
    .click()

await test('the administrator allows it where somebody connects a program', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const rates = exampleRates({ channel: 'selfhost' })
  const p = resources.use(
    await product({ keywordRates: rates, externalSend: modelProbe }, undefined, undefined, {
      open: false,
    }),
  )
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
    // Without an account the way starts there. The question about programs is one of its pages.
    const guide = guided(page, 'dataforseo')
    await guide.title('Zugang bei DataForSEO holen')
    await guide.next()
    await guide.paste('login', 'betrieb@garten.example')
    await guide.paste('key', 'nur-fuer-den-test')
    await guide.says('Passt.')
    await guide.next()
    await guide.title('Was darf Daten holen?')
    await guide.next()
    await guide.title('Dürfen Programme mitlesen?')
    const box = guide.window.getByRole('checkbox', { name: new RegExp('^' + allow) })
    assert.equal(await box.isChecked(), false)
    await guide.window.getByText(confirm, { exact: true }).waitFor()
    await box.focus()
    const shape = await still(page, ['dialog[open]', '.guide-consent'])
    await page.keyboard.press('Space')
    assert.equal(await box.isChecked(), true)
    await shape.check('the box is ticked')
    await looks(page, 'consent-window', 'dialog[open]')
    await guide.window.getByRole('button', { name: 'Weiter', exact: true }).focus()
    await page.keyboard.press('Enter')
    await guide.title('Wie viel höchstens?')
    await guide.press('Einschalten')
    await guide.title('DataForSEO liefert Daten')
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
    const guide = guided(app, 'dataforseo')
    const box = guide.window.getByRole('checkbox', { name: new RegExp('^' + allow) })
    const programs = async (tick: boolean) => {
      await guide.press('Programme: Ändern')
      assert.equal(await box.isChecked(), !tick)
      await box.press('Space')
      await guide.press('Fertig')
      await guide.window
        .getByText(tick ? 'Dürfen lesen und einkaufen' : 'Dürfen nicht mitlesen')
        .waitFor()
    }
    await p.click('Ansehen: DataForSEO')
    const requests: string[] = []
    app.on('request', (request) => {
      if (request.method() === 'POST') requests.push(new URL(request.url()).pathname)
    })
    await programs(false)
    assert.equal((await consents())[0]?.revoked_by, owner.subject)
    await programs(true)
    assert.deepEqual(requests, Array(2).fill('/api/v1/operator/providers/programs'))
    assert.equal((await consents()).length, 2)
    // Another account is another contract, so the answer is asked again.
    await guide.press('Zugang: Ändern')
    await guide.next()
    await guide.paste('login', 'neu@garten.example')
    await guide.paste('key', 'nur-fuer-den-test')
    await guide.says('Programme brauchen deine Erlaubnis noch einmal.')
    await guide.press('Fertig')
    await guide.window.getByText('Dürfen nicht mitlesen').waitFor()
    await app.keyboard.press('Escape')
    // The log of the installation names the person.
    await app.goto(site.origin + '/admin/system')
    await main.getByText('Daten für Programme gesperrt, von Robin Keller', { exact: true }).waitFor()
    await looks(app, 'consent-log')
  })

  await suite.test('the same for a key, in English', async () => {
    await app.goto(site.origin + '/admin/providers')
    await switchLanguage(app, 'EN')
    const guide = guided(app, 'dataforseo-en')
    const box = guide.window.getByRole('checkbox', {
      name: /^Connected programs may read purchased data and buy more/,
    })
    await app.getByRole('button', { name: 'View: DataForSEO' }).click()
    await guide.press('Programs: Change')
    await guide.window
      .getByText('This confirms that your contract with DataForSEO allows it.', { exact: true })
      .waitFor()
    assert.equal(await box.isChecked(), false)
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
    // The window opens right at the question.
    await guide.title('May programs read along?')
    await box.press('Space')
    await guide.press('Done')
    await guide.window.getByText('May read and buy').waitFor()
    await app.keyboard.press('Escape')
    await line.getByText('Programs may buy data and read purchased data here.').waitFor()
    await room.check('allowed beside the key')
    await looks(app, 'consent-key-done', 'dialog[open]')
    await line.getByRole('button', { name: 'Change' }).click()
    await guide.title('May programs read along?')
    assert.equal(await box.isChecked(), true)
    await looks(app, 'consent-window-dark', 'dialog[open]')
    await app.keyboard.press('Escape')
    assert.equal(
      (await consents()).at(-1)?.wording,
      'Connected programs may read purchased data and buy more. This confirms that your contract with DataForSEO allows it.',
    )
  })
  p.clean()
})
