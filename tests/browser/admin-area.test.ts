// The operator's pages: the first group of the settings with one way in, former addresses,
// and pages that show only what the server returns to the operator.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { accessibility, verifyLayout } from './checks.ts'
import { fakeSmtp } from '../smtp.ts'
import { modelProbe } from '../visibility-model.ts'
import { guided } from './guide.ts'
import { product } from './product.ts'
import { switchTheme } from './language.ts'

await test('the operator finds the installation at the top of the settings and sees its state', async () => {
  await using smtp = await fakeSmtp()
  await using app = await product({ externalSend: modelProbe }, undefined, undefined, {
    mail: { resolve: () => Promise.resolve('127.0.0.1'), plaintext: true },
  })
  const { site, page, dialog, accept, click, clean } = app
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  try {
    const rail = page
      .locator('.settings-nav')
      .getByRole('group', { name: 'Betreiber Ganze Installation' })
    const main = page.getByRole('main')
    const title = (name: string) => page.getByRole('heading', { name, level: 1, exact: true }).waitFor()
    // The page is the title at the end of the path and the marked entry beside it.
    const opened = async (name: string) => {
      await title(name)
      await rail.locator('[aria-current=page]').filter({ hasText: name }).waitFor()
    }
    const at = (path: string) => page.waitForURL((url) => url.pathname === path)

    // Everybody else finds no entry, no page and no data.
    await click('Konto · RK')
    await page.getByRole('menuitem', { name: 'Mein Konto' }).waitFor()
    assert.equal(await page.getByRole('menuitem', { name: 'Betreiber', exact: true }).count(), 0)
    await page.keyboard.press('Escape')
    await page.goto(site.origin + '/account')
    await main.getByRole('navigation', { name: 'Bereiche der Einstellungen' }).waitFor()
    assert.equal(await rail.count(), 0)
    const asked: string[] = []
    const watch = (request: { url: () => string }) => {
      if (request.url().includes('/api/v1/operator')) asked.push(request.url())
    }
    page.on('request', watch)
    for (const path of ['/admin', '/admin/providers', '/admin/system']) {
      await page.goto(site.origin + path)
      await page.getByText('Dieses Ziel ist nicht verfügbar', { exact: true }).waitFor()
      assert.equal(await page.locator('.site-settings-main.operator-blue').count(), 0, path)
    }
    assert.deepEqual(asked, [], 'the page asks for nothing it may not read')
    page.off('request', watch)
    for (const path of ['operator', 'operator/providers', 'operator/mail']) {
      const status = (await page.request.get(site.origin + '/api/v1/' + path)).status()
      assert.ok(status === 403 || status === 404, path + ' answers ' + status)
    }

    await pg.query('UPDATE app.installation SET operator_id=$1', [site.fixture.owner.subject])
    const start = '/o/studio-nord/w/garten-example/keywords'
    await page.goto(site.origin + start)
    await page.locator('.top .avatar').click()
    await page.getByRole('menuitem', { name: 'Betreiber', exact: true }).click()
    await at('/admin')
    await opened('Übersicht')
    // The app stays around it, with the settings marked and the way back to everything.
    const shell = page.locator('aside')
    assert.equal(await shell.locator('.btn.row.active').innerText(), 'Einstellungen')
    await shell.getByRole('link', { name: 'Keyword-Recherche' }).waitFor()
    const trail = page.locator('.trail')
    assert.equal((await trail.innerText()).replace(/\s+/g, ' '), 'Dashboard Betreiber Übersicht')
    assert.deepEqual(
      (await rail.getByRole('link').allInnerTexts()).map((text) => text.split('\n')[0]),
      [
        'Übersicht',
        'Umsatz und Einkauf',
        'Läufe und Fehler',
        'Nutzer',
        'Organisationen',
        'Registrierung',
        'Anbieter',
        'Crawl Foundry Connect',
        'Verkauf und Grenzen',
        'Zahlungen',
        'System',
      ],
    )
    await page.goBack()
    await at(start)
    // Every page of the settings names it first, with what waits there. No group folds away.
    await page.goto(site.origin + '/account')
    const groups = main.locator('.settings-group')
    await rail.getByLabel('2 offen').waitFor()
    assert.match((await groups.first().getAttribute('aria-label')) ?? '', /^Betreiber/)
    assert.equal(await main.locator('.settings-nav details').count(), 0)
    assert.equal(await main.locator('.settings-nav button:visible').count(), 0)
    await rail.getByRole('link', { name: /^Übersicht/ }).click()
    await at('/admin')
    await opened('Übersicht')

    // Former addresses lead to the new one without an extra step in the history.
    for (const [from, to] of [
      ['/#/betreiber', '/admin'],
      ['/operator', '/admin'],
      ['/operator/providers', '/admin/providers'],
      ['/betreiber', '/admin'],
      ['/betreiber/users', '/admin/users'],
      ['/admin/unknown', '/admin'],
      ['/#/einstellungen?site=' + site.fixture.a + '&s=operator', '/admin'],
    ] as const) {
      await page.goto(site.origin + '/o/studio-nord/team')
      await title('Team und Guthaben')
      await page.goto(site.origin + from)
      await at(to)
      await page.reload()
      await at(to)
      await page.getByRole('heading', { level: 1 }).waitFor()
      assert.equal(await rail.locator('[aria-current=page]').count(), 1, from + ' marks one entry')
      await page.goBack()
      await at('/o/studio-nord/team')
      await title('Team und Guthaben')
      await page.goForward()
      await at(to)
    }

    // The overview names the most urgent problem and never claims more than it read.
    await opened('Übersicht')
    const todo = main.getByRole('region', { name: 'Zu tun' })
    const missing = todo.getByRole('button', { name: /^Es gibt noch keine Sicherung/ })
    await missing.click()
    await todo.getByRole('complementary', { name: 'Es gibt noch keine Sicherung' }).waitFor()
    const now = Date.now() - 4000
    await pg.query('UPDATE app.installation SET backup_at=$1,verified_at=$2', [now - 1000, now])
    await click('Neu prüfen')
    await missing.waitFor({ state: 'detached' })
    await main
      .getByRole('link', { name: /Datensicherung/ })
      .getByText('Geprüft', { exact: true })
      .waitFor()
    await page.route('**/api/v1/operator', (route) =>
      route.fulfill({ status: 503, body: 'Unavailable' }),
    )
    await click('Neu prüfen')
    await main
      .getByRole('link', { name: /Datensicherung/ })
      .getByText('Nicht abrufbar', { exact: true })
      .waitFor()
    assert.equal(await main.getByText('Alles läuft', { exact: true }).count(), 0)
    await page.unroute('**/api/v1/operator')
    await click('Neu prüfen')
    await main
      .getByRole('link', { name: /Datensicherung/ })
      .getByText('Geprüft')
      .waitFor()

    // With every service confirmed the page says so.
    await page.route('**/api/v1/operator', async (route) => {
      const response = await route.fetch()
      const status = (await response.json()) as { diagnostics: object }
      const diagnostics = { ...status.diagnostics, crawl: true }
      await route.fulfill({ response, json: { ...status, worker: true, browser: true, diagnostics } })
    })
    await click('Neu prüfen')
    await main.getByText('Alles läuft', { exact: true }).waitFor()

    // Providers and mail open in a dialog, a stored one moves to the top of the page.
    await rail.getByRole('link', { name: 'Anbieter', exact: true }).click()
    await at('/admin/providers')
    await opened('Anbieter')
    await main
      .getByRole('listitem')
      .filter({ has: page.getByText('OpenRouter', { exact: true }) })
      .getByRole('button', { name: 'Einrichten' })
      .click()
    const router = guided(page, 'openrouter')
    await router.title('Schlüssel bei OpenRouter anlegen')
    await router.next()
    await router.paste('key', 'sk-or-v1-test-0123456789abcdef') // gitleaks:allow, made up
    await router.says('Passt.')
    await router.next()
    const month = dialog.getByLabel('Höchstens im Monat, in Euro')
    const warning = dialog.getByText(/^Der Höchstbetrag für eine Antwort übersteigt/)
    await month.fill('0,44')
    await warning.waitFor()
    await month.fill('0,45')
    await warning.waitFor({ state: 'detached' })
    await month.fill('20')
    await router.press('Einschalten')
    await router.title('OpenRouter antwortet')
    await router.press('Fertig')
    const row = main.getByRole('row').filter({ hasText: 'OpenRouter' })
    await row.getByText('Funktioniert').waitFor()
    await main.getByText(/weitere Anbieter$/).click()
    await main.getByRole('listitem').filter({ hasText: 'Perplexity' }).waitFor()

    // Without its service an account for SEO data buys nothing, and the page says so.
    let market = 'stopped'
    await page.route('**/api/v1/operator/providers', async (route) => {
      const response = await route.fetch()
      const body = (await response.json()) as { settings?: object }
      const json = body.settings
        ? { ...body, settings: { ...body.settings, market } }
        : { ...body, market }
      await route.fulfill({ response, json })
    })
    const down = 'SEO-Daten lassen sich gerade nicht kaufen'
    const seo = main.getByRole('row').filter({ hasText: 'DataForSEO' })
    await main
      .getByRole('listitem')
      .filter({ hasText: 'DataForSEO' })
      .getByRole('button', { name: 'Einrichten' })
      .click()
    const data = guided(page, 'dataforseo')
    await data.next()
    await data.paste('login', 'betrieb@garten.example')
    await data.paste('key', 'nur-fuer-den-test')
    await data.says('Passt.')
    for (const title of ['Was darf Daten holen?', 'Dürfen Programme mitlesen?', 'Wie viel höchstens?']) {
      await data.next()
      await data.title(title)
    }
    await data.press('Einschalten')
    await data.title('DataForSEO liefert noch nichts')
    // The end already says that the service is missing, with the command that starts it.
    await dialog.getByText(down).waitFor()
    await dialog.getByRole('button', { name: 'Startbefehl kopieren' }).waitFor()
    await data.looks('dienst')
    await page.keyboard.press('Escape')
    await seo.getByText('Dienst läuft nicht').waitFor()
    market = 'missing'
    await main.getByRole('button', { name: 'Neu prüfen' }).click()
    await main.getByText(/ersetzt die gesamte Auswahl/).waitFor()
    for (const width of [1440, 375]) {
      await page.setViewportSize({ width, height: 900 })
      await verifyLayout(page, 'admin providers without the market service ' + width)
      await accessibility(page)
      await page.screenshot({ path: `.agent-work/staging/browser/admin-market-${width}.png` })
    }
    await page.setViewportSize({ width: 1440, height: 940 })
    await rail.getByRole('link', { name: /^Übersicht/ }).click()
    // The most urgent entry stands open already.
    await todo
      .getByRole('complementary', { name: down })
      .getByRole('link', { name: 'Zum Anbieter' })
      .click()
    await at('/admin/providers')
    market = 'ready'
    await main.getByRole('button', { name: 'Neu prüfen' }).click()
    await seo.getByText('Funktioniert').waitFor()
    assert.equal(await main.getByText(down).count(), 0)
    await page.unroute('**/api/v1/operator/providers')
    await main.getByText(/weitere Anbieter$/).click()

    await main.getByRole('button', { name: 'Einrichten: Eigener Mailserver' }).click()
    // The window itself is tested in operator-guide.test.ts.
    const mail = guided(page, 'mail')
    await mail.title('Mailserver eintragen')
    await mail.field('port').fill(String(smtp.port))
    await mail.field('host').fill('smtp.garten.example')
    await mail.says('Der Server antwortet, verschlüsselt.')
    await mail.next()
    await mail.field('user').fill('post@garten.example')
    await mail.field('password').fill('nur-fuer-den-test')
    await mail.says('Angemeldet.')
    await mail.next()
    await mail.next()
    await mail.title('Testmail an dich')
    await mail.press('Später weiter')
    await main.getByText('post@garten.example verschickt alles.', { exact: true }).waitFor()

    // A module changes after one confirmation.
    await rail.getByRole('link', { name: 'System', exact: true }).click()
    await at('/admin/system')
    await opened('System')
    await main.getByText('Verfügbare Module', { exact: true }).click()
    await main.getByRole('button', { name: 'Deaktivieren: Backlinks' }).click()
    await accept('Deaktivieren')
    await main.getByRole('button', { name: 'Aktivieren: Backlinks' }).waitFor()

    for (const theme of ['light', 'dark']) {
      await page.setViewportSize({ width: 1440, height: 940 })
      if (theme === 'dark') await switchTheme(page, 'dark')
      for (const [name, path] of [
        ['overview', '/admin'],
        ['providers', '/admin/providers'],
        ['system', '/admin/system'],
      ] as const) {
        await page.goto(site.origin + path)
        await page.getByRole('heading', { level: 1 }).waitFor()
        await page.waitForFunction(() => !document.querySelector('main .loading'))
        for (const [width, height] of [
          [1440, 940],
          [1920, 1080],
          [1100, 900],
          [375, 812],
        ] as const) {
          await page.setViewportSize({ width, height })
          await verifyLayout(page, ['admin', name, theme, width].join(' '))
          await page.screenshot({
            path: `.agent-work/staging/browser/admin-${theme}-${name}-${width}.png`,
            fullPage: true,
          })
          if (width === 1440 || width === 375) await accessibility(page)
          if (name === 'providers')
            assert.ok(
              await main.getByRole('button', { name: 'Ansehen: OpenRouter' }).isVisible(),
              'providers stay within reach at ' + width,
            )
        }
      }
    }
    // A small screen names the open page in one line, which shows the whole list.
    await main.getByRole('button', { name: 'Betreiber · System' }).click()
    await rail.getByRole('link', { name: 'Anbieter', exact: true }).click()
    await at('/admin/providers')
    await main.getByRole('button', { name: 'Betreiber · Anbieter' }).waitFor()
    clean()
  } finally {
    await pg.end()
  }
})
