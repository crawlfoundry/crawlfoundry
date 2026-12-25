// The admin area: its own frame with one way in and one way back, former addresses,
// and pages that show only what the server returns to the operator.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'

await test('the operator enters the admin area, sees the state and returns to the same page', async () => {
  await using app = await product()
  const { site, page, dialog, accept, click, clean } = app
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  try {
    const rail = page.locator('aside')
    const main = page.getByRole('main')
    const title = (name: string) => page.getByRole('heading', { name, level: 1, exact: true }).waitFor()
    const at = (path: string) => page.waitForURL((url) => url.pathname === path)

    // Everybody else finds no entry, no page and no data.
    await click('Konto · RK')
    assert.equal(await dialog.getByRole('link', { name: 'Admin-Bereich' }).count(), 0)
    await page.keyboard.press('Escape')
    const asked: string[] = []
    const watch = (request: { url: () => string }) => {
      if (request.url().includes('/api/v1/operator')) asked.push(request.url())
    }
    page.on('request', watch)
    for (const path of ['/admin', '/admin/providers', '/admin/system']) {
      await page.goto(site.origin + path)
      await page.getByText('Dieses Ziel ist nicht verfügbar', { exact: true }).waitFor()
      assert.equal(await page.locator('.admin-shell').count(), 0, path)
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
    await dialog.getByRole('link', { name: 'Admin-Bereich', exact: true }).click()
    await at('/admin')
    await title('Übersicht')
    assert.equal(await rail.getByText('Keyword-Recherche').count(), 0, 'the app navigation is gone')
    assert.deepEqual(
      (await rail.locator('.nav-features').getByRole('link').allInnerTexts()).map(
        (text) => text.split('\n')[0],
      ),
      ['Übersicht', 'Nutzer', 'Organisationen', 'Registrierung', 'Anbieter', 'Zahlungen', 'System'],
    )
    await rail.getByRole('link', { name: 'Zurück zur App' }).click()
    await at(start)

    // Former addresses lead to the new one without an extra step in the history.
    for (const [from, to] of [
      ['/#/betreiber', '/admin'],
      ['/operator', '/admin'],
      ['/operator/providers', '/admin/providers'],
      ['/admin/unknown', '/admin'],
      ['/#/einstellungen?site=' + site.fixture.a + '&s=operator', '/admin'],
    ] as const) {
      await page.goto(site.origin + '/o/studio-nord/team')
      await title('Team')
      await page.goto(site.origin + from)
      await at(to)
      await page.reload()
      await at(to)
      await main.getByRole('heading', { level: 1 }).waitFor()
      assert.equal(await rail.locator('[aria-current=page]').count(), 1, from + ' marks one entry')
      await page.goBack()
      await at('/o/studio-nord/team')
      await title('Team')
      await page.goForward()
      await at(to)
    }

    // The overview names the most urgent problem and never claims more than it read.
    await title('Übersicht')
    await main.getByText('Es gibt noch keine Sicherung', { exact: true }).waitFor()
    const now = Date.now() - 4000
    await pg.query('UPDATE app.installation SET backup_at=$1,verified_at=$2', [now - 1000, now])
    await click('Neu prüfen')
    await main.getByText('Es gibt noch keine Sicherung', { exact: true }).waitFor({ state: 'detached' })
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
      const status = (await response.json()) as Record<string, unknown>
      await route.fulfill({ response, json: { ...status, worker: true, browser: true } })
    })
    await click('Neu prüfen')
    await main.getByText('Alles läuft', { exact: true }).waitFor()

    // Providers and mail open in a dialog, a stored one moves to the top of the page.
    await rail.getByRole('link', { name: 'Anbieter', exact: true }).click()
    await at('/admin/providers')
    await title('Anbieter')
    await main
      .getByRole('listitem')
      .filter({ hasText: 'OpenRouter' })
      .getByRole('button', { name: 'Einrichten' })
      .click()
    await dialog.getByLabel('API-Schlüssel').fill('sk-or-v1-test-0123456789abcdef')
    await accept('Speichern')
    await dialog.getByText('Gespeichert. Die Änderung gilt sofort.').waitFor()
    await page.keyboard.press('Escape')
    const row = main.getByRole('row').filter({ hasText: 'OpenRouter' })
    await row.getByText('Noch nicht getestet').waitFor()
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
    await dialog.getByLabel('API-Login').fill('betrieb@garten.example')
    await dialog.getByLabel('API-Passwort').fill('nur-fuer-den-test')
    await accept('Speichern')
    await dialog.getByText(/^Gespeichert. Kaufen geht erst/).waitFor()
    await dialog.getByText(down).waitFor()
    assert.ok(
      await dialog.getByText(down).evaluate((node) => {
        const { bottom } = node.getBoundingClientRect()
        return bottom < (node.closest('dialog')?.getBoundingClientRect().bottom ?? 0)
      }),
      'the notice is in view after saving',
    )
    await dialog.getByText('node dist/cf.mjs start --home "$HOME/crawl/instance"').waitFor()
    await accessibility(page)
    await page.screenshot({ path: '.agent-work/staging/browser/admin-dialog-market.png' })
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
    await main
      .getByRole('listitem')
      .filter({ hasText: down })
      .getByRole('link', { name: 'Ansehen' })
      .click()
    await at('/admin/providers')
    market = 'ready'
    await main.getByRole('button', { name: 'Neu prüfen' }).click()
    await seo.getByText('Noch nicht getestet').waitFor()
    assert.equal(await main.getByText(down).count(), 0)
    await page.unroute('**/api/v1/operator/providers')
    await main.getByText(/weitere Anbieter$/).click()

    await main
      .getByRole('listitem')
      .filter({ hasText: 'E-Mail-Versand' })
      .getByRole('button', { name: 'Einrichten: E-Mail-Versand' })
      .click()
    await dialog.getByLabel('SMTP-Server').fill('smtp.garten.example')
    await dialog.getByLabel('Absenderadresse').fill('post@garten.example')
    await accept('Speichern')
    await dialog.getByText('Gespeichert', { exact: true }).waitFor()
    await accessibility(page)
    await page.keyboard.press('Escape')
    await main.getByText('smtp.garten.example', { exact: true }).waitFor()

    // System starts folded when all is well. A module changes after one confirmation.
    await rail.getByRole('link', { name: 'System', exact: true }).click()
    await at('/admin/system')
    await title('System')
    await main.getByText('Verfügbare Module', { exact: true }).click()
    await main.getByRole('button', { name: 'Deaktivieren: Backlinks' }).click()
    await accept('Deaktivieren')
    await main.getByRole('button', { name: 'Aktivieren: Backlinks' }).waitFor()

    for (const theme of ['light', 'dark']) {
      await page.setViewportSize({ width: 1440, height: 940 })
      if (theme === 'dark') await click('Dunkle Darstellung')
      for (const [name, path] of [
        ['overview', '/admin'],
        ['providers', '/admin/providers'],
        ['system', '/admin/system'],
      ] as const) {
        await page.goto(site.origin + path)
        await main.getByRole('heading', { level: 1 }).waitFor()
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
              await main.getByRole('button', { name: 'Bearbeiten: OpenRouter' }).isVisible(),
              'providers stay within reach at ' + width,
            )
        }
      }
    }
    // A small screen has one way back in the head and the same entries below.
    assert.equal(await page.getByRole('link', { name: 'Zurück zur App' }).count(), 1)
    await page.locator('nav.bottom').getByRole('link', { name: 'Anbieter' }).click()
    await at('/admin/providers')
    clean()
  } finally {
    await pg.end()
  }
})
