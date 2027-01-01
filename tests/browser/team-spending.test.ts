import assert from 'node:assert/strict'
import { test } from 'node:test'
import { local } from '../../tools/local.ts'
import { launch } from './browser.ts'
import { accessibility, verifyLayout } from './checks.ts'

await test('owners set what members may spend, invite with an amount and answer requests for more', async () => {
  await using t = await local({ web: true, worker: false })
  const browser = await launch()
  const errors: string[] = []
  async function visit(profile: 'owner' | 'editor', title: string) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 940 } })
    const account = await context.request.post(t.origin + '/api/v1/demo', {
      headers: { origin: t.origin },
      data: { profile },
    })
    assert.equal(account.status(), 200)
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(t.origin + '/#/org/team?org=' + t.fixture.org)
    await page.getByRole('heading', { name: title, exact: true }).waitFor()
    const main = page.getByRole('main')
    const dialog = page.getByRole('dialog')
    const amount = dialog.getByRole('textbox', { name: 'Betrag im Monat in Euro' })
    return {
      page,
      main,
      dialog,
      click: (name: string) => main.getByRole('button', { name, exact: true }).click(),
      submit: (name: string) => dialog.getByRole('button', { name, exact: true }).click(),
      receipt: (value: string) => main.getByText(value, { exact: true }).waitFor(),
      choice: dialog.getByRole('combobox', { name: 'Guthaben ausgeben' }),
      amount,
      async picture(name: string) {
        for (const width of [375, 1440]) {
          await page.setViewportSize({ width, height: width === 375 ? 812 : 940 })
          await verifyLayout(page, name + ' ' + width)
          if (await amount.count()) await amount.scrollIntoViewIfNeeded()
          await page.screenshot({ path: `.agent-work/staging/browser/${name}-${width}.png` })
        }
      },
    }
  }
  try {
    const owner = await visit('owner', 'Team und Guthaben')
    const jana = owner.main.getByRole('row', { name: /Jana Wolf/ })
    await jana.getByText('0,00 € · ohne Grenze').waitFor()
    await owner.click('Zugriff für Jana Wolf ändern')
    const save = owner.dialog.getByRole('button', { name: 'Speichern' })
    const next = owner.dialog.getByRole('button', { name: 'Weiter', exact: true })
    // The websites stand in the second step.
    await next.click()
    assert.ok(await save.isDisabled())
    await owner.submit('Zurück')
    await owner.choice.selectOption('limited')
    assert.ok(await next.isDisabled())
    await owner.amount.fill('0')
    await owner.dialog.getByText('Gib einen Betrag an, zum Beispiel 50 oder 12,50.').waitFor()
    assert.ok(await next.isDisabled())
    await owner.amount.fill('50')
    await owner.picture('team-spending-edit')
    await accessibility(owner.page)
    await next.click()
    await save.click()
    await owner.receipt('Zugriff geändert.')
    await jana.getByText('0,00 € von 50,00 €').waitFor()

    // Access and allowance change together, one after the other on the server.
    await owner.click('Zugriff für Jana Wolf ändern')
    await owner.choice.selectOption('none')
    await next.click()
    await owner.dialog.getByRole('combobox', { name: 'Websites' }).selectOption('site')
    await owner.dialog.getByRole('checkbox', { name: 'garten.example' }).check()
    await save.click()
    await owner.receipt('Zugriff geändert.')
    await owner.click('Zugriff für Jana Wolf ändern')
    assert.equal(await owner.choice.inputValue(), 'none')
    await next.click()
    assert.ok(await owner.dialog.getByRole('checkbox', { name: 'garten.example' }).isChecked())
    await owner.submit('Zurück')
    await owner.submit('Abbrechen')
    await owner.picture('team-spending-list')

    // Reading alone never spends, so the invitation has nothing to choose.
    await owner.click('Person einladen')
    await owner.dialog.getByLabel('E-Mail-Adresse').fill('neu@agency.example')
    assert.equal(await owner.choice.count(), 0)
    await owner.dialog.getByRole('combobox', { name: 'Zugriff' }).selectOption('edit')
    assert.equal(await owner.choice.inputValue(), 'none')
    await owner.choice.selectOption('limited')
    await owner.amount.fill('12,50')
    await owner.picture('team-spending-invite')
    await next.click()
    await owner.dialog.getByRole('checkbox', { name: 'garten.example' }).check()
    await owner.submit('Einladungslink erstellen')
    await owner.submit('Verstanden')
    await owner.receipt('Bis 12,50 € im Monat')

    const member = await visit('editor', 'Team')
    await member.click('Mehr anfragen')
    await member.dialog.getByText('Bisher darfst du nichts ausgeben.').waitFor()
    const send = member.dialog.getByRole('button', { name: 'Anfrage senden' })
    assert.ok(await send.isDisabled())
    await member.amount.fill('100')
    await member.dialog.getByRole('textbox', { name: 'Begründung (optional)' }).fill('Für die Rankings')
    await member.picture('team-spending-ask')
    // The table it opens from must not shape the window.
    assert.equal(await member.main.getByRole('dialog').count(), 0)
    await accessibility(member.page)
    await send.click()
    await member.dialog.getByText('Anfrage an Robin Keller gesendet.').waitFor()
    await member.submit('Verstanden')

    await owner.page.goto(owner.page.url())
    await owner.receipt('möchte bis zu 100,00 € im Monat ausgeben')
    await owner.picture('team-spending-request')
    await owner.click('Anfrage von Jana Wolf annehmen')
    assert.equal(await owner.amount.inputValue(), '100')
    await owner.amount.fill('80')
    await owner.picture('team-spending-approve')
    await accessibility(owner.page)
    await owner.submit('Annehmen')
    await owner.receipt('Anfrage angenommen.')
    await jana.getByText('0,00 € von 80,00 €').waitFor()
    assert.equal(await owner.main.getByText(/möchte bis zu/).count(), 0)

    // Asking for no more than already allowed is stopped before it is sent.
    await member.page.goto(member.page.url())
    await member.click('Mehr anfragen')
    await member.amount.fill('80')
    await member.dialog.getByText('Frage mehr als 80,00 € an.').waitFor()
    assert.ok(await send.isDisabled())
    await member.choice.selectOption('unlimited')
    await send.click()
    await member.submit('Verstanden')

    await owner.page.goto(owner.page.url())
    await owner.receipt('möchte ohne eigene Grenze ausgeben')
    await owner.click('Anfrage von Jana Wolf ablehnen')
    await owner.dialog.getByRole('textbox').fill('Bitte erst abstimmen')
    await owner.submit('Ablehnen')
    await owner.receipt('Anfrage abgelehnt.')
    await jana.getByText('0,00 € von 80,00 €').waitFor()
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})
