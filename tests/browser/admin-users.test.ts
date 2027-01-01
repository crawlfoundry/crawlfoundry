// People, organizations and credit on the operator's pages, and the page behind the
// mailed link. Everything runs against the real server and database.
import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'
import { switchTheme } from './language.ts'

await test('the operator finds a person, helps with credit and access, and removes an account', async () => {
  await using app = await product()
  const { site, page, dialog, accept, clean } = app
  const { owner, editor, reader } = site.fixture
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  try {
    const main = page.getByRole('main')
    const rail = page
      .locator('.settings-nav')
      .getByRole('group', { name: 'Betreiber Ganze Installation' })
    const title = (name: string) => main.getByRole('heading', { name, level: 2, exact: true }).waitFor()
    const at = (path: string) => page.waitForURL((url) => url.pathname === path)
    const line = (text: string | RegExp) => main.getByRole('listitem').filter({ hasText: text })
    const names = new Map<string, { name: string; email: string }>()
    for (const row of (
      await pg.query<{ id: string; name: string; email: string }>(
        'SELECT id,name,email FROM auth."user"',
      )
    ).rows)
      names.set(row.id, row)
    const person = names.get(editor.subject)!
    const other = names.get(reader.subject)!
    const self = names.get(owner.subject)!

    // Without the right there is no page and no question to the server.
    const asked: string[] = []
    const watch = (request: { url: () => string }) => {
      if (request.url().includes('/api/v1/operator')) asked.push(request.url())
    }
    page.on('request', watch)
    for (const path of ['/admin/users', '/admin/users/~' + editor.subject, '/admin/organizations']) {
      await page.goto(site.origin + path)
      await page.getByText('Dieses Ziel ist nicht verfügbar', { exact: true }).waitFor()
    }
    assert.deepEqual(asked, [])
    page.off('request', watch)

    await pg.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
    await page.goto(site.origin + '/admin')
    await rail.getByRole('link', { name: 'Nutzer', exact: true }).click()
    await at('/admin/users')
    await title('Nutzer')
    await main.getByText('Personen: 4', { exact: true }).waitFor()
    // Nothing can be mailed yet, so nothing offers it.
    assert.equal(await main.getByRole('button', { name: 'Person einladen' }).count(), 0)

    // The server sorts, so the order holds across pages.
    const sorted = page.waitForRequest((r) => r.url().endsWith('/users/search'))
    await main.getByRole('button', { name: /^Name/ }).click()
    assert.deepEqual((await sorted).postDataJSON(), { sort: 'name', descending: true, page: 1 })
    await main.getByRole('row').nth(1).getByText(self.name, { exact: true }).waitFor()

    const search = main.getByLabel('Name, E-Mail oder Organisation')
    await search.fill('gibt es nicht')
    await main.getByText('Niemand passt zu dieser Suche', { exact: true }).waitFor()
    await search.fill(person.email)
    await main.getByText('Personen: 1', { exact: true }).waitFor()
    await main.getByRole('link', { name: new RegExp(person.email) }).click()
    await at('/admin/users/~' + editor.subject)
    await title(person.name)
    await page.reload()
    await title(person.name)
    await line(/^Passwort/)
      .getByText('Der E-Mail-Versand ist nicht eingerichtet.')
      .waitFor()
    assert.equal(await main.getByRole('button', { name: 'Hinweis schicken' }).count(), 0)

    // Credit belongs to the organization and is booked once per dialog.
    const balance = async () =>
      (
        await pg.query<{ free: string }>(
          'SELECT (balance-reserved)::text free FROM billing.wallet WHERE organization_id=$1',
          [site.fixture.org],
        )
      ).rows[0]!.free
    const before = Number(await balance())
    await main.getByRole('button', { name: 'Guthaben schenken: Studio Nord' }).click()
    const give = dialog.getByRole('button', { name: /^Schenken/ })
    await dialog.getByLabel('Betrag in Euro').fill('501')
    // A refusal has the colour of an error, both while typing and after sending.
    const refused = (text: RegExp) =>
      dialog.getByText(text).evaluate((el) => {
        const { color } = getComputedStyle(el)
        const bad = document.createElement('i')
        bad.style.color = 'var(--viz-bad-text)'
        el.append(bad)
        const same = getComputedStyle(bad).color === color
        bad.remove()
        return same
      })
    assert.ok(await refused(/^Mehr als 500/))
    await dialog.getByLabel('Grund').fill('Ticket 121')
    assert.ok(await give.isDisabled())
    await dialog.getByLabel('Betrag in Euro').fill('12,50')
    await dialog.getByRole('button', { name: 'Schenken · 12,50 €' }).waitFor()
    await accessibility(page)
    await page.screenshot({ path: '.agent-work/staging/browser/admin-dialog-credit.png' })
    // The answer is lost after the booking. The same request again changes nothing.
    let lost = 0
    await page.route('**/credit', async (route) => {
      await route.fetch()
      lost++
      await route.abort('connectionreset')
    })
    await give.click()
    assert.ok(await refused(/^Es kam keine Antwort/))
    assert.equal(lost, 1)
    assert.equal(Number(await balance()), before + 1250)
    await page.unroute('**/credit')
    await give.click()
    await dialog.waitFor({ state: 'detached' })
    assert.equal(Number(await balance()), before + 1250, 'booked once')

    // Block and unblock with a reason that stays readable.
    await main.getByRole('button', { name: 'Sperren', exact: true }).click()
    assert.ok(await dialog.getByRole('button', { name: 'Sperren', exact: true }).isDisabled())
    await dialog.getByLabel('Grund').fill('Missbrauch gemeldet')
    await accept('Sperren')
    await dialog.waitFor({ state: 'detached' })
    await line(/^Gesperrt/)
      .getByText('Missbrauch gemeldet')
      .waitFor()
    await line(/^Konto gesperrt/)
      .getByText('Missbrauch gemeldet')
      .waitFor()
    await main.getByRole('button', { name: 'Sperre aufheben' }).click()
    await dialog.getByLabel('Grund').fill('Geklärt')
    await accept('Sperre aufheben')
    await line(/^Erlaubt/).waitFor()

    // A change made elsewhere is not overwritten.
    await main.getByRole('button', { name: 'Sperren', exact: true }).click()
    await dialog.getByLabel('Grund').fill('Zu spät')
    await pg.query('UPDATE app.account_state SET revision=revision+1 WHERE user_id=$1', [editor.subject])
    await accept('Sperren')
    await dialog.getByText(/^Das Konto hat sich inzwischen geändert/).waitFor()
    await page.keyboard.press('Escape')

    // The operator sends a reminder without a link or a code.
    await pg.query(`INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
      VALUES('smtp.example',465,'tls','post@seo.example',1,1)`)
    await page.goto(page.url())
    await main.getByRole('button', { name: 'Hinweis schicken' }).click()
    const answer = page.waitForResponse((r) => r.url().endsWith('/change'))
    await accept('Hinweis schicken')
    await dialog.getByText('Der Hinweis ist an ' + person.email + ' unterwegs.').waitFor()
    const mail = await pg.query<{ text_body: string }>('SELECT text_body FROM app.mail_outbox')
    assert.doesNotMatch(mail.rows[0]!.text_body, /#|\d{6}/)
    assert.equal((await pg.query('SELECT FROM app.password_reset')).rowCount, 0)
    // Keep checking links already issued before the upgrade.
    const token = randomBytes(32).toString('base64url')
    await pg.query(
      `INSERT INTO app.password_reset(user_id,token_hash,epoch,created_at,expires_at)
       VALUES($1,encode(sha256($2::bytea),'hex'),$3,1,9999999999999)`,
      [editor.subject, token, site.epoch],
    )
    assert.ok(!(await (await answer).text()).includes(token))
    await accept('Verstanden')

    const guest = await app.context.browser()!.newContext({ serviceWorkers: 'block' })
    const visitor = await guest.newPage()
    await visitor.goto(site.origin + '/reset#' + token)
    await visitor.getByRole('heading', { name: 'Neues Passwort' }).waitFor()
    assert.equal(new URL(visitor.url()).hash, '', 'the key leaves the address')
    await visitor.getByLabel(/^Passwort mit mindestens/).fill('kurz')
    assert.ok(await visitor.getByRole('button', { name: 'Passwort speichern' }).isDisabled())
    await visitor.getByLabel(/^Passwort mit mindestens/).fill('ein-neues-langes-passwort')
    await accessibility(visitor)
    await visitor.screenshot({ path: '.agent-work/staging/browser/admin-dialog-reset.png' })
    await visitor.getByRole('button', { name: 'Passwort speichern' }).click()
    await visitor.getByText('Dein neues Passwort gilt', { exact: true }).waitFor()
    await visitor.getByRole('button', { name: 'Zur Anmeldung' }).click()
    await visitor.waitForURL((url) => url.pathname === '/')
    await visitor.goto(site.origin + '/reset#' + token)
    await visitor.getByLabel(/^Passwort mit mindestens/).fill('noch-ein-langes-passwort')
    await visitor.getByRole('button', { name: 'Passwort speichern' }).click()
    await visitor.getByText('Dieser Link gilt nicht mehr', { exact: true }).waitFor()
    await guest.close()

    // The own account and the owner of an organization cannot be removed.
    await page.goto(site.origin + '/admin/users/~' + owner.subject)
    await title(self.name)
    await main.getByText('Das ist dein eigenes Konto', { exact: true }).first().waitFor()
    for (const name of ['Sperren', 'Konto löschen'])
      assert.equal(await main.getByRole('button', { name, exact: true }).count(), 0, name)

    // Find an organization. Invite somebody to it with a limit.
    await rail.getByRole('link', { name: 'Organisationen', exact: true }).click()
    await at('/admin/organizations')
    await title('Organisationen')
    await main.getByLabel('Organisation suchen').fill('nord')
    await main.getByText('Organisationen: 1', { exact: true }).waitFor()
    assert.equal(await main.getByRole('row').count(), 2)
    await main.getByRole('link', { name: self.name, exact: true }).click()
    await at('/admin/users/~' + owner.subject)
    await rail.getByRole('link', { name: 'Nutzer', exact: true }).click()
    const invite = async () => {
      await main.getByRole('button', { name: 'Person einladen', exact: true }).click()
      await dialog.getByRole('button', { name: 'Wählen: Studio Nord' }).click()
    }
    await invite()
    await dialog.getByLabel('E-Mail-Adresse').fill('neu@seo.example')
    await dialog.getByRole('combobox', { name: 'Guthaben ausgeben' }).selectOption('limited')
    assert.ok(await dialog.getByRole('button', { name: 'Einladung schicken' }).isDisabled())
    await dialog.getByLabel('Betrag im Monat in Euro').fill('20')
    await accessibility(page)
    await page.screenshot({ path: '.agent-work/staging/browser/admin-dialog-invite.png' })
    await accept('Einladung schicken')
    await dialog.getByText('Die Einladung wird an neu@seo.example verschickt.').waitFor()
    await accept('Verstanden')
    const invited = await pg.query<{ spend_cents: number; permission: { level: string } }>(
      'SELECT spend_cents,permission FROM app.invitation WHERE email=$1',
      ['neu@seo.example'],
    )
    assert.equal(invited.rows[0]!.spend_cents, 2000)
    assert.equal(invited.rows[0]!.permission.level, 'edit')
    // A second invitation is refused.
    await invite()
    await dialog.getByLabel('E-Mail-Adresse').fill('neu@seo.example')
    await accept('Einladung schicken')
    await dialog.getByText('Diese Person ist schon Mitglied oder eingeladen.').waitFor()
    await page.keyboard.press('Escape')

    // Every page in both themes and on a small screen.
    for (const theme of ['light', 'dark']) {
      await page.setViewportSize({ width: 1440, height: 940 })
      if (theme === 'dark') await switchTheme(page, 'dark')
      for (const [name, path] of [
        ['users', '/admin/users'],
        ['user', '/admin/users/~' + editor.subject],
        ['organizations', '/admin/organizations'],
      ] as const) {
        await page.goto(site.origin + path)
        await main.getByRole('table').first().waitFor()
        for (const width of [1440, 1920, 1100, 375]) {
          await page.setViewportSize({ width, height: width === 375 ? 812 : 940 })
          await verifyLayout(page, ['admin', name, theme, width].join(' '))
          await page.screenshot({
            path: `.agent-work/staging/browser/admin-${theme}-${name}-${width}.png`,
            fullPage: true,
          })
          if (width === 1440 || width === 375) await accessibility(page)
        }
      }
    }
    await page.setViewportSize({ width: 1440, height: 940 })

    // Deleting asks for the address and leads back to the list.
    await page.goto(site.origin + '/admin/users/~' + reader.subject)
    await title(other.name)
    await main.getByRole('button', { name: 'Konto löschen' }).click()
    await dialog.getByLabel('Grund').fill('Auf Wunsch')
    await dialog.getByLabel(/^Zur Bestätigung/).fill('falsch@seo.example')
    assert.ok(await dialog.getByRole('button', { name: 'Löschen', exact: true }).isDisabled())
    await dialog.getByLabel(/^Zur Bestätigung/).fill(other.email)
    await page.screenshot({ path: '.agent-work/staging/browser/admin-dialog-delete.png' })
    await accept('Löschen')
    await at('/admin/users')
    await main.getByText('Personen: 3', { exact: true }).waitFor()
    await page.goto(site.origin + '/admin/users/~' + reader.subject)
    await main.getByText('Dieses Konto gibt es nicht mehr', { exact: true }).waitFor()
    clean()
  } finally {
    await pg.end()
  }
})
