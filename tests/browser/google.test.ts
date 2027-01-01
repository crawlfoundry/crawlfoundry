import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { openDatabase } from '@crawlfoundry/database'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { getOperation, policy, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { WorkPackage } from '@crawlfoundry/contracts/evidence'
import { samples } from '@crawlfoundry/worker/sample'
import { accessibility } from './checks.ts'
import { googleFixture } from '../google.ts'
import { guided } from './guide.ts'
import { product } from './product.ts'

// Readable addresses carry the workspace slug in the path (ADR 0010). Only the
// rest of the address must stay free of search terms and domains.
const shown = (address: string) => {
  const url = new URL(address)
  return url.pathname.replace(/^\/o\/[^/]+\/w\/[^/]+/, '') + url.search + url.hash
}

await test('Google consent returns to the right site, requires explicit property selection, and renders actual data only', async () => {
  const { providers, calls, property, map, url, scope, state } = googleFixture()
  const requests: string[] = []
  await using p = await product(providers, (args) => {
    const grant = args.get('scope')
    requests.push(grant ?? '')
    // Analytics is left out of the first sign-in, which asks for both.
    return grant?.includes(scope.gsc) ? 'fixture-gsc' : 'fixture-ga4'
  })
  const { page, site, visible, screens, click, accept, dialog } = p
  const guide = guided(page, 'google')
  const website = site.origin + '/#/uebersicht?tab=google&site=' + site.fixture.a
  for (const [reason, message] of [
    ['invalid_client', 'Prüfe die Kennung und den Schlüssel.'],
    ['unknown-answer', 'Starte die Anmeldung bei Google erneut.'],
  ] as const) {
    await page.goto(
      site.origin + '/o/studio-nord/w/garten-example/overview/search?google=failed&reason=' + reason,
    )
    await guide.says(message)
    assert.equal(new URL(page.url()).searchParams.has('reason'), false)
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
  }
  await page.goto(website)
  await visible('Noch keine Suchdaten')
  await click('Mit Google verbinden')
  const choice = dialog.getByRole('combobox', { name: 'Property für Google Search Console' })
  await dialog.getByText('Im Testmodus von Google endet der Zugang nach sieben Tagen.').waitFor()
  await guide.press('Bei Google anmelden')
  await guide.says('Google Analytics 4 fehlt.')
  await guide.next()
  await choice.waitFor()
  assert.equal(await dialog.locator('input').count(), 0)
  assert.equal(new URL(page.url()).origin, site.origin)
  assert.match(new URL(page.url()).pathname, /^\/o\/studio-nord\/w\/garten-example\//)
  assert.ok(!page.url().includes('state=') && !page.url().includes('code='))
  // Both properties are named, the whole domain is preselected and nothing is
  // connected before the click.
  assert.deepEqual(await choice.locator('option').allInnerTexts(), [
    property.slice('sc-domain:'.length),
    'https://garten.example/',
    'Nicht verbinden',
  ])
  assert.equal(await choice.locator('option:checked').innerText(), 'garten.example')
  await screens('google-property')
  await accept('Verbinden')
  await guide.title('Google ist verbunden')
  await guide.press('Zahlen ansehen')
  await dialog.waitFor({ state: 'hidden' })
  await visible('rosen pflegen')
  await visible('Sitemaps')
  assert.equal(await page.getByText('Noch keine Suchdaten').count(), 0)
  assert.equal(await page.getByText('e-bike kaufen').count(), 0)
  assert.equal(page.url().includes('google='), false)
  assert.doesNotMatch(await page.locator('body').innerText(), /private-gsc|fixture-access/)
  await screens('google-report')
  const beforeMaps = calls.length
  await click('Sitemaps abrufen')
  await page
    .locator('.gi-maps')
    .getByText(/^Abgerufen am/)
    .waitFor()
  assert.ok(calls.length > beforeMaps)
  // Connection actions, the data date and the daily fetch live behind one icon.
  assert.equal(await page.getByRole('main').locator('.visitor-controls').count(), 0)
  const connection = page.getByRole('button', {
    name: /^Verbindung · Google Search Console · Datenstand/,
  })
  await connection.click()
  await dialog.getByRole('heading', { name: 'Verbindung', exact: true }).waitFor()
  await dialog.getByRole('button', { name: 'Verwalten', exact: true }).waitFor()
  // Connecting has switched the daily fetch on.
  await dialog.getByText('Nächster Termin').waitFor()
  await dialog.getByText('Eingeschaltet', { exact: true }).waitFor()
  await screens('google-daily-on')
  await page.keyboard.press('Escape')
  const callsBeforeCoverage = calls.length
  const coveragePage = site.origin + '/#/berichte?entry=messung&site=' + site.fixture.a
  await page.goto(coveragePage)
  await visible('1 von 2 Quellen mit Messwerten für die Auswahl')
  await page.getByText(/^Nächster Termin · /).waitFor()
  assert.equal(calls.length, callsBeforeCoverage)
  await page.goto(website)
  await click(map)
  await dialog.getByRole('heading', { name: 'Sitemap', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  const keep = page.getByRole('checkbox', { name: 'Im Prüfverlauf dieser Website speichern' })
  assert.equal(await keep.isChecked(), false)
  await keep.check()
  const addresses = page.getByLabel('Öffentliche URLs, eine pro Zeile')
  await addresses.fill(url)
  const retry = page.getByRole('button', { name: 'Erneut versuchen', exact: true })
  await page.route('**/google/inspect', (route) => route.abort(), { times: 1 })
  await click('Indexstatus abrufen')
  await retry.waitFor()
  await keep.uncheck()
  await retry.waitFor({ state: 'hidden' })
  await keep.check()
  await click('Indexstatus abrufen')
  // The verdict stays in the row, the full reading opens as a dialog.
  await visible('Gecrawlt und indexiert')
  await page.locator('.gi-check').getByRole('button', { name: url, exact: true }).click()
  await dialog.getByText('Letzter Crawl').waitFor()
  await screens('google-inspected')
  await page.keyboard.press('Escape')
  assert.equal(await page.getByRole('main').locator('details').count(), 0)
  const history = page.locator('.gi-history')
  await history.getByRole('button', { name: url, exact: true }).waitFor()
  const before = calls.length
  await addresses.fill('')
  await history.getByRole('button', { name: url, exact: true }).click()
  await dialog.getByText('Gültig').waitFor()
  await accept('Zur Prüfung übernehmen')
  assert.equal(await addresses.inputValue(), url)
  assert.equal(calls.length, before)
  await addresses.fill(url + '\n' + url + '/rot')
  state.inspectionVerdict = 'NEUTRAL'
  await keep.check()
  await click('Indexstatus abrufen')
  await history.getByText('2 von 2 URLs').waitFor()
  const after = calls.length
  await history.getByRole('combobox').selectOption('changed')
  await history.getByText('1 von 2 URLs').waitFor()
  await history.getByRole('button', { name: url, exact: true }).click()
  await dialog.getByText('Ausgeschlossen').waitFor()
  await dialog.getByText('Gültig').waitFor()
  await screens('google-index-comparison')
  await page.keyboard.press('Escape')
  const waiting = Promise.withResolvers<void>()
  const go = Promise.withResolvers<void>()
  await page.route(
    '**/google/history',
    async (route) => {
      waiting.resolve()
      await go.promise
      await route.abort()
    },
    { times: 1 },
  )
  await click('Verlauf exportieren')
  await waiting.promise
  try {
    assert.ok(await history.getByLabel('URL filtern').isDisabled())
    assert.ok(await history.getByRole('combobox').isDisabled())
  } finally {
    go.resolve()
  }
  await retry.waitFor()
  await history.getByRole('combobox').selectOption('all')
  await retry.waitFor({ state: 'hidden' })
  await history.getByLabel('URL filtern').fill('/rot')
  await page.route('**/google/history', (route) => route.abort(), { times: 1 })
  await click('Verlauf exportieren')
  await retry.waitFor()
  await history.getByLabel('URL filtern').fill('')
  await retry.waitFor({ state: 'hidden' })
  await history.getByRole('combobox').selectOption('changed')
  const file = page.waitForEvent('download')
  await click('Verlauf exportieren')
  const rows: Buffer[] = []
  for await (const chunk of await (await file).createReadStream()) rows.push(chunk as Buffer)
  const csv = Buffer.concat(rows).toString('utf8')
  assert.ok(csv.includes(url) && csv.includes('Gültig') && csv.includes('Ausgeschlossen'))
  assert.doesNotMatch(csv, /\/rot|private|fixture|Gecrawlt/)
  assert.equal(calls.length, after)
  await screens('google-index-saved')
  delete state.inspectionVerdict
  const { a, owner } = site.fixture
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  try {
    await authorizedHttps(site, admin, worker)
    const sample = samples(undefined, ({ path }) =>
      Promise.resolve({
        ok: true,
        path,
        html:
          path === '/'
            ? '<a href="/rosen">Rosen</a><a href="/rosen/rot">Rot</a><a href="/rosen/gelb">Gelb</a>'
            : '<h1>Rosen</h1>',
        status: 200,
        redirects: 0,
      }),
    )
    const { operationId } = await startAudit(site.db, owner, a, randomUUID(), {
      mode: 'http',
      pageLimit: 25,
    })
    await processAudit(worker, sample, operationId)
    const { auditId } = await getOperation(site.db, owner, a, operationId)
    assert.ok(auditId)
    await page.goto(site.origin + '/#/audit?ansicht=urls&site=' + a + '&report=' + auditId)
    await click('URLs für Google-Index wählen')
    await dialog.getByText('0 von 3 gewählt').waitFor()
    const pick = (path: string) => dialog.getByRole('checkbox', { name: path, exact: true })
    await pick('/rosen').check()
    await pick('/rosen/rot').check()
    await pick('/rosen/gelb').check()
    assert.ok(await pick('/').isDisabled())
    await pick('/rosen/gelb').uncheck()
    await dialog.getByText('2 von 3 gewählt').waitFor()
    await screens('google-index-picker')
    await accept('Zur Prüfung übernehmen')
    // The Google index of the audit opens its check with the chosen addresses and asks nothing yet.
    const handed = dialog.getByLabel(/^Adressen, eine je Zeile/)
    await handed.waitFor()
    assert.equal(await handed.inputValue(), url + '\n' + url + '/rot')
    assert.doesNotMatch(shown(page.url()), /rosen|garten|term=/)
    assert.equal(calls.length, after)
    await page.goBack()
    await click('Beleg ansehen · /rosen')
    await page.locator('.gi-reading').getByText('Ausgeschlossen', { exact: true }).waitFor()
    await page.locator('.gi-reading').getByText('Gültig', { exact: true }).waitFor()
    await screens('google-index-audit-url')
    await click('In Google-Index öffnen')
    await handed.waitFor()
    assert.equal(await handed.inputValue(), url)
    assert.doesNotMatch(shown(page.url()), /rosen|garten|term=/)
    assert.equal(calls.length, after)
    await accessibility(page)
    await page.goto(website)
    const table = page.locator('.measure-table')
    const select = (name: string) => table.getByRole('button', { name, exact: true }).click()
    await select('Seiten')
    await select(url)
    await accept('Für die Indexprüfung übernehmen')
    await page.waitForURL((url) => url.pathname.endsWith('/audit/index'))
    await handed.waitFor()
    assert.equal(await handed.inputValue(), url)
    assert.doesNotMatch(shown(page.url()), /rosen|garten|term=/)
    await page.reload()
    await visible('Welche Seiten sind bei Google?')
    assert.equal(await dialog.count(), 0)
    await page.goBack()
    await select('rosen pflegen')
    await accept('Kombination ansehen')
    await select(url)
    // Opening a row loads its own trend. The audit and the work package ask Google nothing.
    // The trend comes from a fetch job of the worker, which can take longer than a click.
    await dialog.locator('.gp-history .monitor-chart').waitFor({ timeout: 30_000 })
    const rowCalls = calls.length
    assert.ok(rowCalls > after)
    await accept('Befunde im Audit öffnen')
    const create = page.getByRole('button', {
      name: 'Arbeitspaket anlegen · Seitentitel fehlt · /rosen',
      exact: true,
    })
    await create.waitFor()
    assert.doesNotMatch(shown(page.url()), /rosen|garten|pflegen|term=/)
    // Readable address: the run number and the page in the path, the detail in the query.
    const opened = new URL(page.url())
    const reading = /\/audit\/runs\/\d+\/page\/~([0-9a-f-]{36})$/.exec(opened.pathname)
    assert.ok(reading, opened.pathname)
    assert.equal(opened.searchParams.get('detail'), 'findings')
    const created = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/work-packages'),
    )
    await create.click()
    const task = WorkPackage.parse(await (await created).json())
    assert.equal(task.before.state, 'retained')
    assert.equal(task.before.auditId, auditId)
    assert.equal(task.before.snapshot?.urlId, reading[1])
    assert.equal(task.before.snapshot?.path, '/rosen')
    assert.equal(task.before.snapshot?.rule, 'title_missing')
    await visible('Manuell umgesetzt')
    await page.waitForURL((url) => /\/actions\/packages\/\d+$/.test(url.pathname))
    assert.equal(calls.length, rowCalls)
  } finally {
    await admin.end()
    await worker.close()
  }
  await page.goto(website)
  await visible('2 von 2 URLs')
  // Nothing on the page asks for a connection that was just replaced or removed.
  const refused: string[] = []
  page.on('response', (response) => {
    if (response.status() === 403) refused.push(new URL(response.url()).pathname)
  })
  await connection.click()
  await accept('Verwalten')
  await guide.title('Google ist verbunden')
  await guide.press('Google Search Console: Ändern')
  await guide.press('Mit anderem Konto anmelden')
  // The new account reads the connected property as well. Only the account changes.
  await guide.window.getByRole('radio', { name: /Google-Konto von Robin Keller 2/ }).waitFor()
  state.empty = true
  await guide.press('Übernehmen')
  await guide.title('Google ist verbunden')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await visible('rosen pflegen')
  // The overview takes the consent return from the address as soon as it opens the
  // dialog. A reload, even after a refresh remounted the page, cannot open it again.
  await page.waitForURL((address) => !address.searchParams.has('google'))
  await page.reload()
  await visible('rosen pflegen')
  // Without a saved inspection the history takes no room at all.
  await page.locator('.gi-grid').waitFor()
  assert.equal(await page.locator('.gi-history-empty, .gi-history').count(), 0)
  await page.locator('.measure-table').getByRole('button', { name: 'Seiten', exact: true }).click()
  await page.locator('.measure-table').getByRole('button', { name: url, exact: true }).click()
  await dialog.getByText(url, { exact: true }).waitFor()
  assert.equal(await dialog.getByRole('heading', { name: 'Site Audit' }).count(), 0)
  assert.equal(await dialog.getByRole('button', { name: 'Für die Indexprüfung übernehmen' }).count(), 0)
  await page.keyboard.press('Escape')
  assert.equal(await history.count(), 0)
  assert.equal(await page.getByText('Täglich · 09:20 UTC').count(), 0)
  state.empty = false
  await page.goto(coveragePage)
  await page.getByText(/^Warte auf den ersten erfolgreichen Abruf des neuen Zugangs/).waitFor()
  await visible('0 von 2 Quellen mit Messwerten für die Auswahl')
  const beforeResearch = calls.length
  await page.goto(site.origin + '/#/keywords?site=' + site.fixture.a)
  await page.locator('.kd-search').waitFor()
  // The research may start from the stored report of this website (free start
  // suggestions), never from example data and never with a request to Google.
  assert.doesNotMatch(await page.locator('.kd-area').innerText(), /alpenrad\./i)
  assert.equal(calls.length, beforeResearch)
  await page.goto(website)
  await connection.click()
  await accept('Verwalten')
  await guide.press('Trennen')
  const drop = page.locator('dialog[open] > .dialog-page')
  await drop.getByRole('button', { name: 'Google trennen', exact: true }).click()
  await visible('Noch keine Suchdaten')
  assert.deepEqual(refused, [])
  await click('Besucher')
  await click('Monitoring einrichten')
  await guide.title('Wer zählt deine Besucher?')
  await guide.window.getByRole('radio', { name: /Google Analytics 4/ }).check({ force: true })
  await guide.next()
  await guide.press('Bei Google anmelden')
  const analytics = dialog.getByRole('combobox', { name: 'Property für Google Analytics 4' })
  await analytics.waitFor()
  assert.equal(await analytics.locator('option:checked').innerText(), 'Garten Analytics')
  // Search Console was just disconnected and stays so.
  await choice.selectOption('Nicht verbinden')
  await accept('Verbinden')
  await guide.title('Google ist verbunden')
  await guide.press('Zahlen ansehen')
  await page.getByRole('button', { name: /^Verbindung · Google Analytics 4/ }).waitFor()
  await visible('16')
  await screens('analytics-connected')
  await page.goto(site.origin + '/#/einstellungen?s=connections&site=' + site.fixture.a)
  await visible('Google Analytics 4 · Garten Analytics')
  await screens('connection-settings')
  await click('Verbindungen der Organisation')
  // Names are given by the app. Only the settings change them or share an account.
  await click('Google Search Console verwalten')
  await dialog.getByText('Google-Konto von Robin Keller', { exact: true }).waitFor()
  await screens('google-accounts')
  await accept('Fertig')
  await click('Google Analytics verwalten')
  await page.getByRole('button', { name: 'Konto bearbeiten', exact: true }).last().click()
  await dialog.getByText('Nur du kannst mit diesem Konto').waitFor()
  await dialog.getByLabel('Name', { exact: true }).fill('Statistik')
  await dialog.getByRole('checkbox').check()
  await dialog.getByText('Sie können mit diesem Zugang').waitFor()
  await screens('google-account-edit')
  await accept('Speichern')
  // The change leads back to the list of accounts.
  await dialog.getByText('Statistik', { exact: true }).waitFor()
  await dialog.getByText('Geteilt · in Verwendung').waitFor()
  await accept('Fertig')
  const matrix = page.locator('.site-services')
  await matrix.getByRole('cell').getByText('Analytics', { exact: true }).waitFor()
  assert.doesNotMatch(await matrix.innerText(), /Garten Analytics|Google-Konto von|Statistik/)
  await matrix.getByRole('button', { name: /^Alle/ }).click()
  await screens('organization-accounts')
  await click('Google Search Console verwalten')
  await dialog.getByRole('button', { name: 'Zugang entfernen' }).first().click()
  await dialog.getByText(/Der gespeicherte Schlüssel wird gelöscht/).waitFor()
  await accept('Zugang entfernen')
  await dialog.getByText(/Der gespeicherte Schlüssel wird gelöscht/).waitFor({ state: 'detached' })
  await page.reload()
  await click('Google Search Console verwalten')
  await dialog.getByRole('button', { name: 'Fertig' }).waitFor()
  assert.equal(
    (await page.getByText('Google-Konto von Robin Keller', { exact: true }).count()) +
      (await page.getByText('Google-Konto von Robin Keller 2', { exact: true }).count()),
    1,
  )
  await accept('Fertig')
  await matrix.getByRole('button', { name: 'Verbindungen von garten.example ansehen' }).click()
  await page.goto(site.origin + '/o/studio-nord/w/garten-example/overview/visitors')
  await visible('16')
  assert.match(new URL(page.url()).pathname, /^\/o\/studio-nord\/w\/garten-example\/overview\/visitors$/)
  assert.deepEqual(
    requests.map((asked) => asked.split(' ').sort()),
    [[scope.ga4, scope.gsc], [scope.gsc], [scope.ga4]],
  )
  p.clean()
})
