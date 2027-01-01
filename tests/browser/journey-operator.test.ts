import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { MailKind, type MailSettings } from '@crawlfoundry/contracts/mail'
import type { OperatorStopSales } from '@crawlfoundry/contracts/operator-board'
import type { z } from 'zod'
import { windowFits } from './checks.ts'
import * as answers from './operator-answers.ts'
import { operatorJourney } from './journey-operator.ts'

await test('trace a missing receipt to the customer and stop only the affected supplier', async () => {
  await using app = await operatorJourney()
  const { page, site, headers, main, visit, dialog, accept } = app
  const { org, owner } = site.fixture
  const now = Date.now()
  const board = answers.board({ runs: { unresolved: 3, failedDay: 0, stalled: 0 } })
  const causes = answers.causes(now)
  causes.items = [{ ...causes.items[0]!, organizations: 1 }]
  const team = answers.organization(now, { id: org, owner: owner.subject, full: true })
  team.open = { runs: 3, maximumCents: 420 }
  const route = (path: string, value: () => unknown) =>
    page.route('**/api/v1/operator/' + path, (request) => request.fulfill({ headers, json: value() }))
  await route('board', () => board)
  await route('causes*', () => causes)
  await route('queue', () => answers.queues)
  await route('organizations/' + org, () => team)
  let settled = false
  await route('runs', () => answers.runs(now, org, settled ? 0 : 3))
  await page.route('**/api/v1/operator/sales/stop', async (request) => {
    const stop = request.request().postDataJSON() as z.input<typeof OperatorStopSales>
    for (const sale of board.attention.sales)
      if (stop.confirmed && sale.channel === stop.channel && sale.supplier === stop.supplier)
        sale.open = false
    await request.fulfill({ headers, json: { changed: true } })
  })

  await page.goto(site.origin + '/admin')
  const desk = main.getByRole('region', { name: 'Zu tun' })
  await desk.getByRole('button', { name: /3 Käufe ohne Beleg/ }).waitFor()
  await visit('Läufe und Fehler')
  const missing = main.getByRole('button', { name: /Beleg vom Anbieter fehlt/ })
  await missing.getByText('4,20 €').waitFor()
  await missing.click()
  const details = main.getByRole('complementary', { name: 'Beleg vom Anbieter fehlt' })
  await details.getByRole('link', { name: 'Studio Nord' }).first().click()
  await main.getByRole('heading', { name: 'Studio Nord', level: 2 }).waitFor()
  await main.getByText('seo.studio-nord.example', { exact: true }).waitFor()
  await main.getByText('davon 10,00 € geschenkt').waitFor()

  await visit('Verkauf und Grenzen')
  await app.click('Alles stoppen')
  await dialog.getByRole('button', { name: 'Jetzt stoppen' }).waitFor()
  await windowFits(page, 'Alle Verkäufe')
  await accept('Abbrechen')
  await app.click('Connect, DataForSEO stoppen')
  await dialog.getByText('sind sofort gesperrt').waitFor()
  await windowFits(page, 'Nur Connect')
  await accept('Jetzt stoppen')
  await dialog.waitFor({ state: 'detached' })
  await page.reload()
  await main.getByRole('button', { name: 'Connect, DataForSEO wieder öffnen' }).waitFor()
  for (const name of ['Cloud, DataForSEO stoppen', 'Connect, SE Ranking stoppen'])
    assert.ok(await main.getByRole('button', { name }).isVisible())

  // The missing receipts arrived while the operator was looking into the incident.
  settled = true
  await visit('Läufe und Fehler')
  await missing.click()
  await details.getByText('Diese Läufe sind inzwischen erledigt.').waitFor()
  assert.equal(await details.getByRole('link', { name: 'Studio Nord' }).count(), 0)
  await visit('System')
  await main.getByRole('heading', { name: 'Dienste', exact: true }).waitFor()
  await main
    .getByRole('listitem')
    .filter({ hasText: 'Aufträge' })
    .getByText('Läuft nicht', { exact: true })
    .first()
    .waitFor()
  app.check()
})

await test('reconcile the monthly bill, enable daily reporting and retire the mail server', async () => {
  await using app = await operatorJourney()
  const { page, site, headers, main, visit, dialog } = app
  const none: MailSettings = {
    configured: false,
    version: 2,
    host: null,
    port: null,
    security: null,
    username: null,
    sender: null,
    passwordSet: false,
    test: null,
    kinds: MailKind.options.map((kind) => ({
      kind,
      way: 'off',
      reason: 'mail_unavailable',
      today: 0,
      limit: null,
    })),
  }
  let settings: MailSettings = {
    ...none,
    configured: true,
    version: 1,
    host: 'smtp.nord.example',
    port: 587,
    security: 'starttls',
    sender: 'post@nord.example',
    kinds: MailKind.options.map((kind) => ({ kind, way: 'smtp', today: 0, limit: null })),
  }
  await page.route('**/api/v1/operator/mail', (route) => route.fulfill({ headers, json: settings }))
  await page.route('**/api/v1/operator/mail/test', (route) => {
    const at = Date.now()
    settings.test = {
      id: randomUUID(),
      state: 'sent',
      failure: null,
      attempts: 1,
      createdAt: at,
      finishedAt: at,
    }
    return route.fulfill({ headers, json: { ok: true, settings } })
  })
  await page.route('**/api/v1/operator/mail/remove', (route) => {
    settings = none
    return route.fulfill({ headers, json: { ok: true, settings } })
  })
  const current = new Date().toISOString().slice(0, 7)
  await page.route('**/api/v1/operator/figures?*', (route) => {
    const params = new URL(route.request().url()).searchParams
    const period = { from: Number(params.get('from')), until: Number(params.get('until')) }
    const empty = new Date(period.from).toISOString().startsWith(current)
    const bill = answers.figures(period, empty ? 'empty' : 'selling')
    if (!empty) {
      // The total includes two half cents that round up in the individual product lines.
      bill.total.supplierCents -= 1
      bill.total.marginCents += 1
    }
    return route.fulfill({ headers, json: bill })
  })
  await page.goto(site.origin + '/admin/figures')
  await main.getByText(/^Noch (?:kein Umsatz|keine Ausgaben) im /).waitFor()
  await app.click('Monat davor')
  const bill = main.getByRole('table', { name: /^Rechnung für/ })
  await bill.getByText('-944,38 €', { exact: true }).waitFor()
  await bill.getByText('578,42 €', { exact: true }).waitFor()
  await visit('Anbieter')
  await main.getByText('post@nord.example verschickt alles.').waitFor()
  await app.click('Testmail')
  await main.getByText('Testmail verschickt. Schau in dein Postfach.').waitFor()
  await visit('Umsatz und Einkauf')
  const daily = (pressed: boolean) => main.getByRole('button', { name: 'Tägliche E-Mail', pressed })
  await daily(false).click()
  await daily(true).waitFor()
  await page.reload()
  await daily(true).click()
  await daily(false).waitFor()
  await visit('Anbieter')
  await app.click('Entfernen: Eigener Mailserver')
  await dialog.getByRole('button', { name: 'Entfernen', exact: true }).waitFor()
  await windowFits(page, 'Mailserver entfernen')
  await app.accept('Entfernen')
  await main.getByText('Noch verschickt niemand E-Mails').waitFor()
  await page.reload()
  await main.getByText('Noch verschickt niemand E-Mails').waitFor()
  await visit('Umsatz und Einkauf')
  await page.mouse.move(2, 2)
  await main.getByTitle(/^Für die tägliche E-Mail fehlt noch/).waitFor()
  app.check()
})
