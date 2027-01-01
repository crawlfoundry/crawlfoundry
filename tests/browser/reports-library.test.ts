// Templates in the create dialog, files, mails for later, the trash and new recipients
// (docs/reports.md). The rules behind them are in tests/db/report-library.test.ts.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { Client } from 'pg'
import { problemBody } from '@crawlfoundry/contracts/errors'
import { ReportDeliveries } from '@crawlfoundry/contracts/shared-reports'
import { ConnectResult } from '@crawlfoundry/contracts/sources'
import { reportPage } from '../../apps/server/src/relay-page.ts'
import { hash, key, role } from '../db/connect-link-fixture.ts'
import { featureClient, ok } from '../features.ts'
import { analyticsFixture } from '../tracking.ts'
import {
  accessibility,
  stepsFit,
  verifyLayout,
  windowEverywhere,
  windowFits,
  windowSizes,
} from './checks.ts'
import { product } from './product.ts'

// Nothing leaves it: these tests run no worker.
const ownMailServer = (admin: Client) =>
  admin.query(
    `INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
     VALUES('smtp.example',465,'tls','post@seo.example',1,1)`,
  )

await test('a report starts from a template, becomes a file and comes back from the trash', async () => {
  const { providers } = analyticsFixture()
  await using p = await product(providers, undefined, undefined, { open: false })
  const { site, page } = p
  const { a, org, owner } = site.fixture
  const client = await featureClient(site, 'owner')
  ConnectResult.parse(
    await ok(
      await client.call('sources/connect', { request: randomUUID(), input: { provider: 'tracking' } }),
    ),
  )
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  try {
    await admin.query(
      `INSERT INTO app.report_recipient(workspace_id,organization_id,key,address,state,added_by,added_at)
       VALUES($1,$2,'neu@kunde.example','neu@kunde.example','waiting',$3,$4)`,
      [a, org, owner.subject, Date.now()],
    )
    await ownMailServer(admin)
  } finally {
    await admin.end()
  }
  const folder = '.agent-work/staging/browser'
  await mkdir(folder, { recursive: true })
  const shot = (name: string) => page.screenshot({ path: `${folder}/reports-library-${name}.png` })
  // Every window fits without a scrollbar.
  const seen = async (name: string) => {
    for (const [width, height] of windowSizes) {
      await page.setViewportSize({ width, height })
      await shot(name + '-' + width)
      await windowFits(page, name + ' ' + width)
    }
    await page.setViewportSize({ width: 1440, height: 900 })
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.route('**/report-builder/recipients', (route) => route.abort(), { times: 1 })
  await page.goto(site.origin + '/#/berichte?site=' + a)
  const dialog = page.getByRole('dialog')
  const button = (name: string) => dialog.getByRole('button', { name, exact: true })

  // A connection named an address. A person decides once, then the notice is gone.
  await page.getByRole('main').getByRole('button', { name: 'Erneut versuchen' }).click()
  await page.getByText('Ein neuer Empfänger wartet auf Bestätigung').waitFor()
  await shot('waiting')
  await page.getByRole('button', { name: 'Empfänger prüfen' }).click()
  await seen('recipients')
  await button('neu@kunde.example erlauben').click()
  await page.getByText('Ein neuer Empfänger wartet auf Bestätigung').waitFor({ state: 'detached' })

  // The sample website has no public address, so its look cannot be read. The form stays usable.
  await page.getByRole('button', { name: 'Branding', exact: true }).click()
  await dialog.getByLabel('Agenturname').fill('')
  assert.ok(await button('Weiter').isDisabled())
  await dialog.getByLabel('Agenturname').fill('Gartenagentur')
  await dialog.getByLabel('Absender-Name').fill('Garten & Partner')
  await seen('brand-1')
  await button('Weiter').click()
  await button('Aus der Website übernehmen').click()
  await dialog.getByText(/^Die Startseite von garten.example ließ sich nicht lesen/).waitFor()
  await seen('brand-2')
  await button('Speichern').click()
  await dialog.waitFor({ state: 'detached' })
  // Saved, and a website may take over what the organization set in one step.
  await page.getByRole('button', { name: 'Branding', exact: true }).click()
  await dialog.locator('input[value="Gartenagentur"]').waitFor()
  assert.equal(await dialog.getByLabel('Agenturname').inputValue(), 'Gartenagentur')
  await button('Diese Website').click()
  assert.equal(await dialog.getByLabel('Agenturname').count(), 0)
  await button('Speichern').waitFor()
  await seen('brand-taken')
  await button('Abbrechen').click()

  // The first template takes the settings of the open dialog.
  await page.getByRole('button', { name: 'Bericht erstellen', exact: true }).first().click()
  await button('Schlicht').or(button('Tabelle')).or(button('Karten')).first().waitFor()
  await dialog.getByRole('button', { name: 'Veränderungen', exact: true }).click()
  await dialog.getByRole('button', { name: 'Aktionen für die Vorlage' }).click()
  await page.getByRole('menuitem', { name: 'Als Vorlage speichern' }).click()
  await dialog.getByLabel('Name der Vorlage').fill('Monatsbericht')
  await seen('template-name')
  // Enter saves the name and stays in the step.
  await dialog.getByLabel('Name der Vorlage').press('Enter')
  const select = dialog.getByRole('combobox', { name: 'Vorlage' })
  await select.waitFor()
  await dialog.getByRole('option', { name: 'Monatsbericht' }).waitFor({ state: 'attached' })
  await shot('template')
  await button('Abbrechen').click()

  // Another report starts with it.
  await page.getByRole('button', { name: 'Bericht erstellen', exact: true }).first().click()
  await select.selectOption({ label: 'Monatsbericht' })
  const changes = dialog.getByRole('button', { name: 'Veränderungen', exact: true })
  assert.equal(await changes.getAttribute('aria-pressed'), 'true')
  await button('Weiter').click()
  await button('Weiter').click()
  await button('Nur Link').click()
  await dialog.getByRole('button', { name: 'Bericht erstellen', exact: true }).click()
  await button('Bericht öffnen').click()
  await page.getByRole('main').getByRole('article').waitFor()

  // The menu of the report: a file, a mail for later, the trash.
  const menu = async (name: string) => {
    await page.getByRole('button', { name: 'Weitere Aktionen für den Bericht' }).click()
    await page.getByRole('menuitem', { name, exact: true }).click()
  }
  const more = page.getByRole('button', { name: 'Weitere Aktionen für den Bericht' })
  // The new page comes to rest first.
  await more.evaluate(async (button) => {
    for (let calm = 0, at = 0; calm < 4; calm++) {
      const now = button.getBoundingClientRect().top
      if (now !== at) calm = 0
      at = now
      await new Promise((r) => setTimeout(r, 100))
    }
  })
  // Opened, but not painted before its place at the button is known.
  const first = await more.evaluate((button: HTMLButtonElement) => {
    button.click()
    const menu = button.nextElementSibling
    return menu && [menu.matches(':popover-open'), getComputedStyle(menu).visibility]
  })
  assert.deepEqual(first, [true, 'hidden'])
  await page.getByRole('menuitem', { name: 'HTML herunterladen' }).waitFor()
  const place = await more.evaluate((button) => {
    const menu = button.nextElementSibling?.getBoundingClientRect()
    const own = button.getBoundingClientRect()
    return menu && [Math.round(menu.top - own.bottom), Math.round(menu.right - own.right)]
  })
  assert.deepEqual(place, [4, 0])
  assert.equal(await page.locator('[role="menuitem"]:focus').count(), 1)
  // Without a renderer nobody is offered a PDF.
  assert.equal(await page.getByRole('menuitem', { name: 'PDF herunterladen' }).count(), 0)
  await shot('menu')
  await page.keyboard.press('Escape')
  const [download] = await Promise.all([page.waitForEvent('download'), menu('HTML herunterladen')])
  assert.match(download.suggestedFilename(), /\.html$/)
  assert.match(await readFile(await download.path(), 'utf8'), /^<!doctype html><html lang="de">/)

  await page.route(
    '**/report-builder/deliveries/*',
    async (route) => {
      const response = await route.fetch()
      const history = ReportDeliveries.parse(await response.json())
      const mail: ReportDeliveries['items'][number] = {
        id: randomUUID(),
        state: 'sent',
        at: Date.now(),
        note: null,
        linkId: null,
        failure: null,
        recipients: [
          { address: 'failed@kunde.example', state: 'failed' },
          { address: 'waiting@kunde.example', state: 'pending' },
        ],
      }
      await route.fulfill({ response, json: { ...history, items: [mail] } })
    },
    { times: 1 },
  )
  await menu('Per E-Mail senden')
  await dialog.getByText(/^Nicht gesendet am /).waitFor()
  assert.match(
    await dialog.innerText(),
    /failed@kunde.example \(Nicht zugestellt\).*waiting@kunde.example \(Im Versand\)/,
  )
  await dialog.getByRole('button', { name: 'Schließen' }).last().click()
  await dialog.waitFor({ state: 'detached' })
  await menu('Per E-Mail senden')
  await dialog.getByLabel('E-Mail-Adresse').fill('neu@kunde.example')
  await dialog.getByLabel('E-Mail-Adresse').press('Enter')
  await button('Später').click()
  const time = dialog.getByLabel('Datum und Uhrzeit')
  const plannedTime = await time.inputValue()
  const zone = await page.context().newCDPSession(page)
  await zone.send('Emulation.setTimezoneOverride', { timezoneId: 'Europe/Berlin' })
  await time.fill('2037-03-29T02:30')
  await dialog.getByText(/Diese Uhrzeit entfällt/).waitFor()
  assert.ok(await button('Versand planen').isDisabled())
  await zone.send('Emulation.setTimezoneOverride', { timezoneId: '' })
  await zone.detach()
  await time.fill(plannedTime)
  // Only the response is lost. Retrying must find the committed mail.
  await page.route(
    '**/report-builder/deliveries/*',
    async (route) => {
      assert.equal(route.request().method(), 'POST')
      assert.ok((await route.fetch()).ok())
      await route.abort()
    },
    { times: 1 },
  )
  const failed = page.waitForEvent('requestfailed', {
    predicate: (r) => r.method() === 'POST' && r.url().includes('/report-builder/deliveries/'),
  })
  await button('Versand planen').click()
  await failed
  await button('Versand planen').click()
  await dialog.getByText('Der Versand ist geplant.').waitFor()
  await dialog.getByText(/^Geplant für /).waitFor()
  await seen('send')
  await button('Versand abbrechen').click()
  await dialog.getByText('Abgebrochen').waitFor()
  // More mails turn over in pages instead of scrolling.
  for (let count = 2; count <= 4; count++) {
    await dialog.getByLabel('E-Mail-Adresse').fill('neu@kunde.example')
    await dialog.getByLabel('E-Mail-Adresse').press('Enter')
    await button('Versand planen').click()
    await dialog.getByLabel('neu@kunde.example entfernen').waitFor({ state: 'detached' })
    if (count > 2) await dialog.getByText('1 von 2', { exact: true }).waitFor()
  }
  const mails = dialog
    .getByRole('list', { name: 'Bisherige und geplante E-Mails' })
    .getByRole('listitem')
  assert.equal(await mails.count(), 2)
  await seen('send-many')
  await button('Nächste Seite').click()
  await dialog.getByText('2 von 2', { exact: true }).waitFor()
  // Three and four entries both have two pages. Clearing the recipient field
  // confirms the POST, but the refreshed list can still be in flight.
  await mails.nth(1).waitFor()
  assert.equal(await mails.count(), 2)
  await dialog.getByRole('button', { name: 'Schließen' }).last().click()

  // The other windows of a report fit too.
  for (const [open, name] of [
    ['Für Kunden freigeben', 'release'],
    ['Öffentliche Links', 'links'],
    ['Versand an Kunden', 'plan'],
  ] as const) {
    const schedules = Promise.withResolvers<void>()
    if (name === 'plan') {
      // The page may read the same list, so every request waits.
      await page.route('**/workspaces/*/automation/schedules', async (route) => {
        await schedules.promise
        await route.fallback()
      })
      await page.route('**/report-delivery/plan/*', (route) => route.abort(), { times: 1 })
      await page.reload()
    }
    await page.getByRole('main').getByRole('button', { name: open, exact: true }).click()
    if (name === 'plan') {
      const retry = button('Erneut versuchen')
      await retry.waitFor()
      assert.equal(await button('Weiter zum Zeitplan').count(), 0)
      await retry.click()
      await button('Weiter zum Zeitplan').waitFor()
    }
    await seen(name)
    if (name === 'plan') {
      // The schedule belongs to every area and has its own window.
      try {
        await button('Weiter zum Zeitplan').click()
        await dialog.getByRole('heading', { name: 'Zeitplan', exact: true }).waitFor()
        assert.equal(await dialog.locator('.auto-numbers').count(), 0)
      } finally {
        schedules.resolve()
      }
      await dialog.getByRole('heading', { name: /^Automatisierung · Berichte/ }).waitFor()
      await dialog.locator('.auto-numbers', { hasText: /\d/ }).waitFor()
      // Nothing to pay and little to set: one step without a trail.
      assert.equal(await dialog.locator('.source-steps').count(), 0)
      await stepsFit(page, 'zeitplan-berichte')
    }
    await dialog.getByRole('button', { name: 'Schließen' }).first().click()
    await dialog.waitFor({ state: 'detached' })
  }
  await menu('Als Vorlage speichern')
  await seen('template-of-report')
  await dialog.getByRole('button', { name: 'Schließen' }).first().click()
  await dialog.waitFor({ state: 'detached' })

  await menu('In den Papierkorb')
  await seen('trash')
  await button('In den Papierkorb').click()
  await page.getByRole('main').getByRole('link', { name: 'Papierkorb', exact: true }).click()
  const row = page
    .getByRole('main')
    .getByRole('listitem')
    .filter({ hasText: /SEO|Bericht/ })
  await row.getByRole('button', { name: /zurückholen$/ }).click()
  await page.getByText('Der Papierkorb ist leer').waitFor()
  await page.goBack()
  await page
    .getByRole('table')
    .getByRole('button', { name: /SEO|Bericht/ })
    .first()
    .waitFor()
})

// The rules behind it are in tests/db/connect-relay-mail.ts and connect-installation.test.ts.
await test('through Connect the window says who gets a report at once and who is asked first', async () => {
  const { providers } = analyticsFixture()
  await using p = await product(providers, undefined, undefined, { open: false })
  const { site, page } = p
  const preview = await page.context().newPage()
  const path = site.origin + '/v1/mail/reports'
  const posts: string[] = []
  await preview.route(path, async (route) => {
    if (route.request().method() === 'GET')
      return route.fulfill({ contentType: 'text/html', body: String(await reportPage('de', 'test')) })
    posts.push(route.request().postData() ?? '')
    if (posts.length === 1) return route.fulfill({ status: 429, json: { error: 'slow_down' } })
    return route.fulfill({ json: { domain: '<img src=x>', host: '<b>studio</b>' } })
  })
  await preview.goto(path + '#example')
  await preview.getByText(/in ein paar Minuten erneut/).waitFor()
  assert.equal(await preview.getByRole('button').count(), 0)
  assert.doesNotMatch(await preview.locator('body').innerText(), /undefined/)
  assert.equal(preview.url(), path)
  await preview.goto('about:blank')
  await preview.goto(path + '#stop-example')
  await preview.getByRole('button', { name: 'Berichte abbestellen' }).waitFor()
  assert.equal(await preview.getByRole('button').count(), 1)
  assert.equal(await preview.locator('[data-domain]:visible').innerText(), '<img src=x>')
  assert.equal(await preview.locator('[data-host]:visible').innerText(), '<b>studio</b>')
  assert.deepEqual(posts, ['proof=example&answer=preview', 'proof=stop-example&answer=preview'])
  await preview.close()

  const { a, owner } = site.fixture
  const client = await featureClient(site, 'owner')
  ConnectResult.parse(
    await ok(
      await client.call('sources/connect', { request: randomUUID(), input: { provider: 'tracking' } }),
    ),
  )
  // Every window fits in both looks without a scrollbar.
  const seen = async (name: string) => {
    await windowEverywhere(page, 'versand-' + name)
    await verifyLayout(page, name)
    await accessibility(page, 'dialog[open]')
  }
  const dialog = page.getByRole('dialog')
  const button = (name: string) => dialog.getByRole('button', { name, exact: true })
  const row = (address: string) =>
    dialog.getByRole('list', { name: 'Empfänger' }).getByRole('listitem').filter({ hasText: address })
  const add = async (...addresses: string[]) => {
    for (const address of addresses) {
      await dialog.getByLabel('E-Mail-Adresse').fill(address)
      await dialog.getByLabel('E-Mail-Adresse').press('Enter')
    }
  }
  const size = async () => {
    const box = await dialog.boundingBox()
    return [Math.round(box?.width ?? 0), Math.round(box?.height ?? 0)]
  }
  await using stack = new AsyncDisposableStack()
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  try {
    await admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(site.origin + '/#/berichte?site=' + a)

    // Nothing sends yet. The way on is right here, and the link still works.
    const formats = page.waitForResponse('**/report-builder/files')
    await page.route('**/report-builder/files', async (route) => {
      const response = await route.fetch()
      await route.fulfill({ response, json: { formats: ['pdf'] } })
    })
    await page.getByRole('button', { name: 'Bericht erstellen', exact: true }).first().click()
    await button('Weiter').click()
    await button('Weiter').click()
    await dialog.getByText('Noch kein E-Mail-Versand').waitFor()
    assert.deepEqual(await (await formats).json(), { formats: ['pdf'] })
    assert.equal(await dialog.getByLabel('E-Mail-Adresse').count(), 0)
    await seen('ohne')
    await button('Eigener Mailserver').click()
    await dialog
      .last()
      .getByRole('heading', { name: /E-Mail|Mailserver/ })
      .first()
      .waitFor()
    await seen('mailserver')
    await dialog.last().getByRole('button', { name: 'Schließen' }).first().click()

    // Linked in another tab. The window goes on by itself.
    const relay = randomUUID()
    const { rows: installed } = await admin.query<{ epoch: string }>(
      'SELECT epoch FROM app.installation',
    )
    const call = await role(stack, site.urls.app, installed[0]!.epoch)
    await call(owner, 'billing.connect_local_store($1,$2)', [
      {
        id: relay,
        installation: randomUUID(),
        ...key('reports'),
        monthlyLimit: 1000,
        payer: 'Studio Nord',
        origin: 'https://relay.example',
      },
      's'.repeat(80),
    ])
    await admin.query(
      'UPDATE billing.connect_local SET status=$2,status_at=billing.now_ms() WHERE grant_id=$1',
      [
        relay,
        {
          state: 'active',
          mailTemplates: ['code', 'known'],
          mailReports: ['confirm', 'report'],
          mailOrigin: hash(site.origin),
        },
      ],
    )
    await dialog.getByLabel('E-Mail-Adresse').waitFor()
    // No field for what Connect does not send.
    assert.equal(await dialog.getByRole('checkbox', { name: 'PDF anhängen' }).count(), 0)
    assert.equal(await dialog.getByRole('textbox', { name: /Notiz/ }).count(), 0)
    await dialog.getByText(/Notiz und PDF gehen mit eigenem Mailserver/).waitFor()
    await add('ja@kunde.example', 'offen@kunde.example')
    await row('ja@kunde.example').getByText('Wird zuerst einmal gefragt').waitFor()
    await seen('erstellen')
    await button('Erstellen und senden').click()
    await row('ja@kunde.example')
      .getByText(/^Frage ist unterwegs/)
      .waitFor()
    await seen('erstellt')
    await button('Bericht öffnen').click()
    await page.getByRole('main').getByRole('article').waitFor()

    // What the relay answered in the meantime.
    const answer = (address: string, values: string) =>
      admin.query('UPDATE app.report_delivery_recipient SET ' + values + ' WHERE address=$1', [address])
    await answer(
      'ja@kunde.example',
      "consent='confirmed',report_sent_at=billing.now_ms(),report_due=NULL",
    )
    const localDate = (at: number) =>
      page.evaluate(
        (time) =>
          new Intl.DateTimeFormat('de', {
            dateStyle: 'medium',
            timeStyle: 'short',
          }).format(time),
        at,
      )
    const asked = Date.UTC(2025, 0, 3, 23, 45)
    const askedLabel = await localDate(asked)
    await answer('offen@kunde.example', "consent='asked',question_at=" + asked)
    const open = async () => {
      await page.getByRole('button', { name: 'Weitere Aktionen für den Bericht' }).click()
      await page.getByRole('menuitem', { name: 'Per E-Mail senden', exact: true }).click()
      await dialog.getByLabel('E-Mail-Adresse').waitFor()
    }
    const close = async () => {
      await dialog.getByRole('button', { name: 'Schließen' }).first().click()
      await dialog.waitFor({ state: 'detached' })
    }
    // Typed addresses are not lost without a question.
    const discard = async () => {
      await dialog.getByRole('button', { name: 'Schließen' }).first().click()
      await button('Verwerfen').click()
      await dialog.waitFor({ state: 'detached' })
    }
    await page.reload()
    await open()
    await add('ja@kunde.example')
    await row('ja@kunde.example').getByText('Bekommt den Bericht sofort').waitFor()
    await button('An 1 senden').waitFor()
    const before = await size()
    await add('offen@kunde.example', 'neu@kunde.example', 'nein@kunde.example', 'zu@kunde.example')
    // The fourth address turned the page. Nothing scrolls and nothing jumps.
    await dialog.getByText('2 von 2', { exact: true }).waitFor()
    assert.deepEqual(await size(), before)
    await button('Vorherige Seite').click()
    await row('offen@kunde.example')
      .getByText('Gefragt am ' + askedLabel + ' · Antwort offen', { exact: true })
      .waitFor()
    await row('neu@kunde.example').getByText('Wird zuerst einmal gefragt').waitFor()
    await seen('empfaenger')
    await button('Später').click()
    await button('Versand planen').waitFor()
    assert.deepEqual(await size(), before)
    await seen('spaeter')
    const zone = await page.context().newCDPSession(page)
    await zone.send('Emulation.setTimezoneOverride', { timezoneId: 'Europe/Berlin' })
    const time = dialog.getByLabel('Datum und Uhrzeit')
    await time.fill('2037-03-29T02:30')
    await dialog.getByText(/Diese Uhrzeit entfällt/).waitFor()
    assert.ok(await button('Versand planen').isDisabled())
    await time.fill('2037-03-29T03:30')
    assert.ok(await button('Versand planen').isEnabled())
    await zone.send('Emulation.setTimezoneOverride', { timezoneId: '' })
    await zone.detach()
    await button('Jetzt').click()

    // A name that fits into no mail is named here, not after the fact.
    const mails = '**/report-builder/deliveries/*'
    const release = await page.evaluate(() =>
      fetch('/api/v1/capabilities').then((answer) => answer.headers.get('X-Crawl-Release') ?? ''),
    )
    // The list of all mails is read there too.
    await page.route(mails, (route) =>
      route.request().method() === 'GET'
        ? route.fallback()
        : route.fulfill({
            status: 400,
            headers: { 'X-Crawl-Release': release },
            json: problemBody('invalid_request', randomUUID(), {
              fields: [{ path: 'domain', issue: 'invalid' }],
            }),
          }),
    )
    await button('Senden und fragen').click()
    await dialog.getByText(/^Für diese Domain verschickt Connect keine Berichte/).waitFor()
    assert.deepEqual(await size(), before)
    await seen('fehler')
    await page.unroute(mails)
    await button('Senden und fragen').click()
    await dialog.getByText(/^Abgeschickt am /).waitFor()
    await row('ja@kunde.example').getByText('Bericht ist unterwegs').waitFor()
    await row('offen@kunde.example')
      .getByText('Gefragt am ' + askedLabel + '. Nach dem Ja kommt der Bericht von allein.', {
        exact: true,
      })
      .waitFor()
    await row('neu@kunde.example')
      .getByText(/^Frage ist unterwegs/)
      .waitFor()
    await seen('verschickt')
    // Without a clipboard the link stands in the window.
    const sent = await size()
    await button('Link kopieren').click()
    await dialog.locator('input[value*="/r/"]').waitFor()
    assert.deepEqual(await size(), sent)
    await seen('link')
    await button('Fertig').click()
    await dialog.waitFor({ state: 'detached' })

    // Each failure stands at its address with the reason and the next step.
    const failed = [
      ['ja@kunde.example', 'confirmed', 'access', /^Connect wurde getrennt/],
      ['offen@kunde.example', 'asked', 'unavailable', /^Keine Antwort in 14 Tagen/],
      ['neu@kunde.example', 'new', 'unavailable', /^Der Versand klappte 14 Tage lang nicht/],
      ['nein@kunde.example', 'declined', 'recipients', /^Möchte keine E-Mails/],
      ['zu@kunde.example', 'blocked', 'recipients', /^Hat E-Mails gesperrt/],
    ] as const
    for (const [address, consent, failure] of failed)
      await answer(
        address,
        `consent='${consent}',report_failure='${failure}',report_sent_at=NULL,report_due=NULL`,
      )
    await page.reload()
    await open()
    await button('Bisher verschickt').click()
    for (const [address, , , text] of failed) await row(address).getByText(text).waitFor()
    await seen('fehlgeschlagen')
    for (const [failure, text] of [
      ['report', /^Für diese Domain verschickt Connect/],
      ['not_shared', /^Die Freigabe wurde zurückgenommen/],
      ['recipients', /^Ein neuerer Bericht ersetzt diesen/],
      ['unresolved', /^Ob der Bericht ankam, blieb ungeklärt/],
      ['server_changed', /^Du nutzt jetzt deinen eigenen Mailserver/],
    ] as const) {
      await answer('ja@kunde.example', `report_failure='${failure}'`)
      await close()
      await page.reload()
      await open()
      await button('Bisher verschickt').click()
      await row('ja@kunde.example').getByText(text).waitFor()
    }
    await close()

    // Nothing of this is a failure: moved to a later time, not certain yet, still unanswered.
    await admin.query('UPDATE app.report_delivery SET created_at=created_at-3600000')
    const waits = [
      ['ja@kunde.example', "consent='confirmed',report_hash=repeat('a',64)", /^Zustellung noch unklar/],
      [
        'offen@kunde.example',
        "consent='asked',report_wait='confirmation'",
        /^Gefragt am .*\. Nach dem Ja/,
      ],
      [
        'neu@kunde.example',
        "consent='new',report_wait='limit'",
        /^Die Tagesgrenze ist erreicht\. Nächster Versuch am /,
      ],
      [
        'nein@kunde.example',
        "consent='confirmed',report_wait='recipient_limit'",
        /^Diese Adresse hat schon viele E-Mails erhalten\. Nächster Versuch am /,
      ],
      [
        'zu@kunde.example',
        "consent='confirmed',report_sent_at=billing.now_ms()",
        /^Bericht verschickt am /,
      ],
    ] as const
    const next = Date.UTC(2099, 6, 3, 23, 15)
    for (const [address, values] of waits)
      await answer(
        address,
        'report_failure=NULL,' +
          (values.includes('sent_at')
            ? 'report_due=NULL,'
            : 'report_sent_at=NULL,report_due=' + next + ',') +
          values,
      )
    await page.reload()
    await open()
    await button('Bisher verschickt').click()
    for (const [address, , text] of waits) await row(address).getByText(text).waitFor()
    const nextLabel = await localDate(next)
    await row('neu@kunde.example')
      .getByText('Nächster Versuch am ' + nextLabel)
      .waitFor()
    await row('ja@kunde.example')
      .getByText('Nächste Prüfung am ' + nextLabel)
      .waitFor()
    assert.equal(await dialog.locator('.state-text.red').count(), 0)
    await seen('unterwegs')
    await button('Zurück').click()
    // The report may be there already, so it does not leave twice.
    await add('ja@kunde.example')
    await row('ja@kunde.example').getByText('Unklar', { exact: true }).waitFor()
    assert.ok(await dialog.locator('[type=submit]').isDisabled())
    await seen('unklar')
    await discard()
    await answer('nein@kunde.example', "consent='declined',report_failure='recipients'")
    await answer('zu@kunde.example', "consent='blocked',report_failure='recipients',report_sent_at=NULL")
    await page.reload()
    await open()
    // Nobody is left who could get it.
    await add('nein@kunde.example', 'zu@kunde.example')
    await row('nein@kunde.example').getByText('Abgelehnt', { exact: true }).waitFor()
    await row('zu@kunde.example').getByText('Gesperrt', { exact: true }).waitFor()
    assert.ok(await dialog.locator('[type=submit]').isDisabled())
    await seen('niemand')
    await discard()

    // The schedule names the same states and keeps no note Connect would refuse.
    await admin.query(
      "UPDATE app.report_delivery_recipient SET consent='confirmed',report_failure=NULL,report_hash=NULL WHERE address='ja@kunde.example'",
    )
    await page.getByRole('main').getByRole('button', { name: 'Versand an Kunden', exact: true }).click()
    await dialog.getByLabel('E-Mail-Adresse').waitFor()
    await add('ja@kunde.example', 'offen@kunde.example', 'nein@kunde.example')
    await row('ja@kunde.example').getByText('Bekommt jede neue Ausgabe').waitFor()
    assert.equal(await dialog.getByRole('textbox', { name: /Notiz/ }).count(), 0)
    await seen('zeitplan')
    await button('Empfänger speichern').click()
    await dialog.getByRole('heading', { name: /^Automatisierung · Berichte/ }).waitFor()
    await close()
    const { rows } = await admin.query('SELECT note,pdf,recipients FROM app.report_plan')
    assert.deepEqual(rows, [
      {
        note: null,
        pdf: false,
        recipients: ['ja@kunde.example', 'offen@kunde.example', 'nein@kunde.example'],
      },
    ])

    // Without any way the schedule keeps its recipients and names the way on.
    await admin.query('UPDATE billing.connect_local SET status=status||\'{"state":"paused"}\'')
    await page.reload()
    await page.getByRole('main').getByRole('button', { name: 'Versand an Kunden', exact: true }).click()
    await dialog.getByText('Noch kein E-Mail-Versand').waitFor()
    await dialog.getByText('ja@kunde.example').waitFor()
    await seen('zeitplan-ohne')
    await close()
    // An own mail server takes over. What waited for Connect says so.
    await admin.query(
      "UPDATE app.report_delivery_recipient SET consent='confirmed',report_failure='server_changed',report_hash=NULL",
    )
    await ownMailServer(admin)
    await page.reload()
    await open()
    await dialog
      .getByText(/kunde\.example: Du nutzt jetzt deinen eigenen Mailserver/)
      .first()
      .waitFor()
    await seen('gewechselt')
    await close()
    await admin.query('DELETE FROM app.mail_setting')

    // Someone else runs the installation.
    await admin.query(`INSERT INTO auth."user"(id,name,email,"emailVerified","createdAt","updatedAt")
      VALUES('successor','Successor','successor@example.test',true,now(),now())`)
    await admin.query("UPDATE app.installation SET operator_id='successor'")
    await page.reload()
    await page.getByRole('button', { name: 'Weitere Aktionen für den Bericht' }).click()
    await page.getByRole('menuitem', { name: 'Per E-Mail senden', exact: true }).click()
    await dialog.getByText(/^Der Betreiber dieser Installation richtet ihn ein/).waitFor()
    await seen('ohne-recht')
    await close()
    // Existing Connect consents cannot override the current route for a non-operator.
    await admin.query("UPDATE billing.connect_local SET status=jsonb_set(status,'{state}','\"active\"')")
    await ownMailServer(admin)
    await page.reload()
    await open()
    await dialog.getByRole('textbox', { name: /Notiz/ }).waitFor()
    await close()
  } finally {
    await admin.end()
  }
})
