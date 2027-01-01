// The system page: how safe the data is, what runs and what the operator can do about it.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { issueCode } from '@crawlfoundry/database/operator'
import { Client } from 'pg'
import { blankInstallation } from '../../tools/local.ts'
import { secret } from '../../tools/postgres.ts'
import { modelProbe } from '../visibility-model.ts'
import { launch } from './browser.ts'
import { accessibility, stepsFit, verifyLayout, windowEverywhere } from './checks.ts'
import { guided } from './guide.ts'
import { product } from './product.ts'

const minute = 60_000
const hour = 60 * minute

async function systemPage() {
  const handles = new AsyncDisposableStack()
  const app = handles.use(
    await product({ externalSend: modelProbe }, undefined, undefined, { open: false }),
  )
  const { site, page } = app
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  handles.defer(() => pg.end())
  await pg.query('UPDATE app.installation SET operator_id=$1', [site.fixture.owner.subject])
  const main = page.getByRole('main')
  const panel = (name: string) =>
    main.locator('section.panel').filter({ has: page.getByRole('heading', { name, exact: true }) })
  return {
    ...app,
    pg,
    main,
    panel,
    row: (name: string) =>
      main.getByRole('listitem').filter({ has: page.getByText(name, { exact: true }) }),
    refresh: () => main.getByRole('button', { name: 'Neu prüfen', exact: true }).click(),
    // What the backup service would have reported.
    backup: (change: Record<string, unknown>, reason: string | null = null) =>
      pg.query('UPDATE app.installation SET backup_state=$1,backup_reason=$2', [
        {
          mode: 'on',
          at: Date.now() - 5 * minute,
          verified: Date.now() - 4 * minute,
          next: Date.now() + 9 * hour,
          count: 7,
          bytes: 1_240_000_000,
          ...change,
        },
        reason,
      ]),
    // Services report every few seconds. These stay for the whole test.
    service: (name: string, ready: boolean, seen = Date.now() + hour) =>
      pg.query(
        `INSERT INTO app.service_check(name,seen,ready) VALUES($1,$2,$3)
         ON CONFLICT(name) DO UPDATE SET seen=excluded.seen,ready=excluded.ready`,
        [name, seen, ready],
      ),
    // The page in both looks and every width.
    looks: async (name: string) => {
      for (const theme of ['light', 'dark']) {
        await page.evaluate((look) => {
          document.documentElement.dataset.theme = look
        }, theme)
        for (const width of [1440, 1024, 768, 390]) {
          await page.setViewportSize({ width, height: 900 })
          await verifyLayout(page, [name, theme, width].join(' '))
          if (width !== 1440 && width !== 390) continue
          await accessibility(page)
          await page.screenshot({
            path: `.agent-work/staging/browser/${name}-${theme}-${width}.png`,
            fullPage: true,
          })
        }
      }
      await page.evaluate(() => {
        document.documentElement.dataset.theme = 'light'
      })
      await page.setViewportSize({ width: 1440, height: 940 })
    },
    [Symbol.asyncDispose]: () => handles.disposeAsync(),
  }
}

await test('backups: one look, one button, and every failure with its next step', async () => {
  await using app = await systemPage()
  const { site, page, pg, main, dialog, panel, refresh, backup, service, looks } = app
  for (const name of ['worker', 'browser', 'site_crawl', 'backup']) await service(name, true)
  await backup({})
  await page.goto(site.origin + '/admin/system')
  const box = panel('Datensicherung')
  const says = (text: string) => box.getByText(text, { exact: true }).waitFor()
  const figure = (name: string) =>
    box
      .locator('.sy-figures > div')
      .filter({ has: page.getByText(name, { exact: true }) })
      .locator('dd')
  await says('Alles gesichert')
  const near = /^(vorgestern|gestern|heute|morgen), \d\d:\d\d$/
  for (const name of ['Zuletzt gesichert', 'Zuletzt geprüft', 'Nächste Sicherung'])
    assert.match(await figure(name).innerText(), new RegExp(near, 'i'), name)
  assert.match(await figure('Gespeicherte Stände').innerText(), /^7 mit 1,2\sGB$/)
  // Commands wait in a window. The page itself stays free of them.
  assert.equal(await main.locator('code').count(), 0)
  await looks('system-fine')

  // Asking for a backup keeps the page and its place, from the request to the result.
  const button = box.getByRole('button', { name: 'Jetzt sichern', exact: true })
  const place = await button.boundingBox()
  await box.evaluate((node) => node.setAttribute('data-kept', ''))
  await button.click()
  await says('Sicherung vorgemerkt')
  assert.ok(await button.isDisabled())
  const { rows } = await pg.query<{ asked: boolean }>(
    "SELECT backup_state ? 'requested' AS asked FROM app.installation",
  )
  assert.equal(rows[0]?.asked, true)
  await backup({ running: true })
  await says('Sicherung läuft')
  assert.ok(await button.isDisabled())
  assert.deepEqual(await button.boundingBox(), place, 'the button stays where it is')
  await backup({ at: Date.now(), verified: Date.now(), count: 8 })
  await says('Alles gesichert')
  await button.and(page.locator(':enabled')).waitFor()
  assert.match(await figure('Gespeicherte Stände').innerText(), /^8 mit/)
  assert.equal(await main.locator('[data-kept]').count(), 1)

  // A failure names the cause and the way out, and still shows how old the last backup is.
  const old = { at: Date.now() - 73 * hour, verified: Date.now() - 73 * hour }
  await backup({ ...old, next: Date.now() + 15 * minute }, 'space')
  await refresh()
  await says('Für die Sicherung fehlt Speicherplatz')
  await says('Gib auf dem Server Platz frei und sichere dann erneut.')
  assert.match(await figure('Zuletzt gesichert').innerText(), /^Vor \d Tagen$/i)
  assert.ok(await button.isEnabled())
  await looks('system-failed')
  await backup(old, 'pending')
  await refresh()
  await says('Offene Aufträge verhindern die Sicherung')
  assert.equal(await box.getByRole('link', { name: 'Aufträge ansehen' }).getAttribute('href'), '/jobs')
  for (const [reason, title, guide] of [
    ['connect', 'Ungeklärte Connect-Verkäufe verhindern die Sicherung', 'de/connect.md#offene-verkäufe'],
    [
      'too_large',
      'Die Daten sind zu groß für die tägliche Sicherung',
      'de/installation.md#sichern-und-aktualisieren',
    ],
  ] as const) {
    await backup(old, reason)
    await refresh()
    await says(title)
    const link = await box.getByRole('link', { name: 'Anleitung' }).getAttribute('href')
    assert.ok(link?.endsWith('/docs/public/' + guide), link ?? reason)
  }
  await backup({ warning: 'future', futureFile: 'cf0123456789abcdef-auto-1900000000000.cfb' })
  await refresh()
  await says('Eine Sicherung trägt ein Datum in der Zukunft')
  await box.getByText(/cf0123456789abcdef-auto-1900000000000\.cfb$/).waitFor()

  // A silent service comes back with one command, for both kinds of installation.
  await backup(old)
  await service('backup', true, Date.now() - hour)
  await refresh()
  await says('Der Sicherungsdienst antwortet nicht')
  assert.equal(await figure('Nächste Sicherung').innerText(), '–')
  await box.getByRole('button', { name: /^So geht’s/ }).click()
  await dialog.getByText('node dist/cf.mjs start', { exact: true }).waitFor()
  await dialog.getByRole('button', { name: 'Docker-Image' }).click()
  await dialog
    .getByText(
      /^docker run --rm -v \/var\/run\/docker\.sock:\S+ ghcr\.io\/crawlfoundry\/crawlfoundry:\S+ start$/,
    )
    .waitFor()
  await windowEverywhere(page, 'system-start')
  await accessibility(page)
  await dialog.getByRole('button', { name: 'Fertig' }).click()

  // A refused request says so in place and leaves the way to try again.
  await service('backup', true)
  await backup({})
  await refresh()
  await says('Alles gesichert')
  await page.route('**/api/v1/operator/backup', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ status: 503, body: 'Unavailable' })
      : route.continue(),
  )
  await button.click()
  await says('Die Sicherung ließ sich nicht vormerken')
  await page.unroute('**/api/v1/operator/backup')
  await button.click()
  await says('Sicherung vorgemerkt')
  app.clean()
})

await test('a second location is set up with one command and reports its own state', async () => {
  await using app = await systemPage()
  const { site, page, main, dialog, panel, row, refresh, backup, service, looks } = app
  for (const name of ['worker', 'browser', 'site_crawl', 'backup']) await service(name, true)
  await backup({})
  await page.goto(site.origin + '/admin/system')
  const second = row('Zweiter Ort')
  await second.getByRole('button', { name: 'Einrichten: Zweiter Ort' }).click()
  const folder = dialog.getByLabel('Ordner auf dem Server')
  const next = dialog.getByRole('button', { name: 'Weiter' })
  await folder.fill('sicherung')
  assert.ok(await next.isDisabled(), 'only a full path works on the server')
  await folder.fill('/mnt/zweite platte')
  // A click beside the window keeps what was entered.
  await page.mouse.click(5, 5)
  assert.equal(await folder.inputValue(), '/mnt/zweite platte')
  await stepsFit(page, 'system-ort')
  await dialog
    .getByText("node dist/cf.mjs backup-auto --directory '/mnt/zweite platte'", { exact: true })
    .waitFor()
  await dialog.getByRole('button', { name: 'Docker-Image' }).click()
  await dialog
    .getByText(/ -v '\/mnt\/zweite platte:\/copies' .* backup-auto --directory \/copies$/)
    .waitFor()
  await windowEverywhere(page, 'system-ort-image')
  await accessibility(page)
  await dialog.getByRole('button', { name: 'Fertig' }).click()
  await dialog.waitFor({ state: 'detached' })

  await backup({ second: true })
  await refresh()
  await second.getByText('Die Kopie folgt nach der nächsten Sicherung.').waitFor()
  await backup({ second: true, copied: Date.now() - minute })
  await refresh()
  await second.getByText('Kopiert', { exact: true }).waitFor()
  await second.getByRole('button', { name: 'Ändern: Zweiter Ort' }).waitFor()
  await backup({
    second: true,
    copied: Date.now() - 50 * hour,
    copyFailed: true,
    copyNext: Date.now() + 15 * minute,
  })
  await refresh()
  await second.getByText('Fehlgeschlagen', { exact: true }).waitFor()
  await second
    .getByText(/^Prüfe, ob das Laufwerk angeschlossen ist.* Nächster Versuch: \S+, \d\d:\d\d$/)
    .waitFor()
  // The backup itself is fine, so only the copy waits for the operator.
  await panel('Datensicherung').getByText('Alles gesichert', { exact: true }).waitFor()
  await looks('system-copy')
  await page.goto(site.origin + '/admin')
  const todo = main.getByRole('region', { name: 'Zu tun' })
  await todo.getByRole('button', { name: /^Die Kopie am zweiten Ort ist fehlgeschlagen/ }).waitFor()
  assert.equal(await todo.locator('.ob-row').count(), 1)

  // Switched off: the page says so once and shows the command that brings it back.
  await backup({ mode: 'off' })
  await page.goto(site.origin + '/admin/system')
  const box = panel('Datensicherung')
  await box.getByText('Automatische Sicherungen sind ausgeschaltet', { exact: true }).waitFor()
  assert.equal(await box.getByRole('button', { name: 'Jetzt sichern' }).count(), 0)
  await box.getByRole('button', { name: /^So geht’s/ }).click()
  await dialog.getByText('node dist/cf.mjs backup-auto', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await looks('system-off')
  app.clean()
})

await test('services: running or not, why, and the switch for suggestions', async () => {
  await using app = await systemPage()
  const { site, page, pg, main, dialog, row, refresh, backup, service, looks } = app
  await backup({})
  await service('backup', true)
  await page.goto(site.origin + '/admin/system')
  const state = (name: string, text: string) => row(name).getByText(text, { exact: true }).waitFor()
  // Without the worker nobody knows about the rest.
  await state('Aufträge', 'Läuft nicht')
  await state('Crawls', 'Nicht abrufbar')
  await row('Aufträge').getByRole('button', { name: 'So geht’s: Aufträge' }).click()
  await dialog.getByText('node dist/cf.mjs start', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await looks('system-services-down')

  await service('worker', true)
  await service('browser', true)
  await refresh()
  await state('Aufträge', 'Läuft')
  await state('Crawls', 'Ausgeschaltet')
  await row('Crawls').getByRole('button', { name: 'So geht’s: Crawls' }).click()
  await dialog.getByText('node dist/cf.mjs crawler --enable', { exact: true }).waitFor()
  await windowEverywhere(page, 'system-crawls')
  await page.keyboard.press('Escape')

  // A preview of files rests the crawls. Leaving it takes two commands.
  const { rows } = await pg.query<{ id: string; origin: string | null }>(
    'SELECT id,origin FROM app.workspace WHERE id=$1',
    [site.fixture.a],
  )
  await pg.query("UPDATE app.workspace SET origin='http://'||domain WHERE id=$1", [site.fixture.a])
  await service('http', true)
  await refresh()
  await state('Seitenvorschau', 'Läuft')
  await state('Crawls', 'Pausiert')
  await row('Crawls').getByRole('button', { name: 'So geht’s: Crawls' }).click()
  for (const command of ['site --disable', 'crawler --enable'])
    await dialog.getByText('node dist/cf.mjs ' + command, { exact: true }).waitFor()
  await windowEverywhere(page, 'system-preview')
  await page.keyboard.press('Escape')
  await service('http', false)
  await refresh()
  await state('Seitenvorschau', 'Läuft nicht')
  // Crawls only run without a preview, so its former address is no disturbance.
  await service('site_crawl', true)
  await refresh()
  await state('Crawls', 'Läuft')
  await state('Seitenvorschau', 'Nicht eingerichtet')
  await pg.query('UPDATE app.workspace SET origin=$2 WHERE id=$1', [
    site.fixture.a,
    rows[0]?.origin ?? null,
  ])

  // Suggestions start with a source, chosen in place.
  await row('Suchvorschläge').getByRole('button', { name: 'Einrichten: Suchvorschläge' }).click()
  const guide = guided(page, 'autocomplete')
  await guide.title('Woher kommen Vorschläge?')
  assert.ok(await guide.window.getByRole('radio', { name: /Direkt bei Google/ }).isChecked())
  await guide.press('Einschalten')
  await guide.title('Vorschläge sind eingerichtet')
  await guide.press('Fertig')
  await dialog.waitFor({ state: 'hidden' })
  const toggle = row('Suchvorschläge').getByRole('switch', { name: 'Suchvorschläge' })
  await state('Suchvorschläge', 'Eingeschaltet')
  await main.evaluate((node) => node.setAttribute('data-kept', ''))
  const place = await toggle.boundingBox()
  await toggle.click()
  await state('Suchvorschläge', 'Ausgeschaltet')
  assert.equal(await toggle.getAttribute('aria-checked'), 'false')
  assert.deepEqual(await toggle.boundingBox(), place, 'the switch stays where it is')
  assert.ok(await toggle.evaluate((node) => node === document.activeElement))
  assert.equal(await page.locator('main[data-kept]').count(), 1, 'the page stays')
  // The server keeps it, not only the page.
  const stored = page.waitForResponse(
    (response) =>
      response.url().endsWith('/providers/suggestions') && response.request().method() === 'GET',
  )
  await refresh()
  assert.deepEqual(await (await stored).json(), { enabled: false, configured: true })
  // A refused change falls back and says why.
  await page.route('**/api/v1/operator/providers/suggestions', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ status: 503, body: 'Unavailable' })
      : route.continue(),
  )
  await toggle.click()
  await row('Suchvorschläge').getByRole('alert').waitFor()
  assert.equal(await toggle.getAttribute('aria-checked'), 'false')
  await page.unroute('**/api/v1/operator/providers/suggestions')
  await toggle.click()
  await state('Suchvorschläge', 'Eingeschaltet')
  await looks('system-services')
  // The module carries its own name, not the one of the skip link.
  await main.getByText('Verfügbare Module', { exact: true }).click()
  await main.getByRole('button', { name: 'Deaktivieren: Content', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Zum Inhalt', exact: true }).waitFor({ state: 'attached' })
  app.clean()
})

await test('crawls that are off need one command and no contact address', async () => {
  await using t = await blankInstallation({ web: true })
  const browser = await launch()
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 940 }, locale: 'de-DE' })
    const page = await context.newPage()
    await page.goto(t.origin)
    await page.getByLabel('Einmalcode', { exact: true }).fill(await issueCode(t.urls.migrate, t.epoch))
    await page.getByRole('button', { name: 'Weiter', exact: true }).click()
    await page.getByRole('heading', { name: 'Wer bist du?' }).waitFor()
    await page.getByLabel('Name', { exact: true }).fill('Lin Linden')
    await page.getByLabel('E-Mail', { exact: true }).fill('linden@owner.example')
    await page.getByLabel('Passwort', { exact: true }).fill(secret())
    await page.getByRole('button', { name: 'Konto anlegen', exact: true }).click()
    await page.getByRole('heading', { name: 'Wofür nutzt du Crawl Foundry?' }).waitFor()
    await page.goto(t.origin + '/setup/website')
    await page.getByRole('heading', { name: 'Welche Website zuerst?' }).waitFor()
    await page.getByLabel('Domain', { exact: true }).fill('crawlfoundry.com')
    await page.getByRole('button', { name: 'Prüfung starten', exact: true }).click()
    await page.getByRole('heading', { name: 'Deine Website ist angelegt' }).waitFor()
    await page.getByText('Prüfungen öffentlicher Websites sind noch nicht eingeschaltet').waitFor()
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 })
      await page.getByText('node dist/cf.mjs crawler --enable', { exact: true }).waitFor()
      assert.equal(await page.locator('code').count(), 1)
      assert.equal(await page.getByText(/--contact|Kontakt/).count(), 0)
      await verifyLayout(page, 'crawls off ' + width)
      await accessibility(page)
    }
    await page.screenshot({ path: '.agent-work/staging/browser/start-crawls-off.png' })
  } finally {
    await browser.close()
  }
})
