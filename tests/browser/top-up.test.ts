import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from 'pg'
import type { Locator } from 'playwright'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { InvoiceView } from '@crawlfoundry/contracts/customer-invoice'
import {
  PaymentAccountResult,
  PaymentView,
  StartedPayment,
  StartPayment,
} from '@crawlfoundry/contracts/payments'
import { stripeSimulator } from '@crawlfoundry/core/payments'
import type { Local } from '../../tools/local.ts'
import { samplePolar } from '../../tools/sample-payments.ts'
import { account } from '../checkout.ts'
import { expectProblem } from '../client.ts'
import { ok } from '../features.ts'
import { serveBundle } from './bundle.ts'
import { guided } from './guide.ts'
import { product } from './product.ts'
import { switchLanguage } from './language.ts'

async function sql(site: Local, query: string) {
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  try {
    return (await db.query(query)).rowCount
  } finally {
    await db.end()
  }
}
// The credited amount stands large, what was paid with tax beside it.
async function credited(dialog: Locator, net: string, gross: string) {
  const result = dialog.getByRole('status').filter({ hasText: 'Guthaben aufgeladen' })
  await result.filter({ hasText: new RegExp(`^${net}\\s*€`) }).waitFor()
  await result.getByText(new RegExp(`^Bezahlt: ${gross}\\s*€ mit Steuer$`)).waitFor()
}
// Purchases made outside the browser, for the lists and decisions that follow them.
async function buyer(site: Local, pay: (session: string) => string) {
  const { call } = await account(site)
  const view = async () => PaymentView.parse(await ok(await call('payments/page/1')))
  async function until(done: (now: PaymentView) => boolean) {
    for (let i = 0; i < 100; i++) {
      const now = await view()
      if (done(now)) return now
      await delay(100)
    }
    throw new Error('The payment did not arrive in time')
  }
  // Reads a purchase at the provider again. The app itself waits 15 seconds in between.
  async function read(id: string) {
    await sql(site, "DELETE FROM billing.payment_delivery WHERE kind='check' AND done_at IS NOT NULL")
    await ok(await call(`payments/${id}/check`, {}))
  }
  async function buy(netCents: number) {
    const { accounts, quotes } = await view()
    const [provider] = accounts
    assert.ok(provider)
    const quote = quotes.find((q) => q.netCents === netCents)
    const started = StartedPayment.parse(
      await ok(
        await call('payments', {
          requestId: randomUUID(),
          accountId: provider.id,
          netCents,
          grossCents: provider.seller === 'operator' ? quote!.grossCents : null,
          business: true,
          locale: 'de',
        }),
      ),
    )
    assert.ok(started.ok)
    const { id, url } = started
    const order = pay(url.split('/').at(-1)!)
    await read(id)
    await until(({ items }) => items.some((item) => item.id === id))
    return { id, order }
  }
  return { until, read, buy }
}
// The customer asks on the balance page, the operator answers on the overview of the installation.
function refunds(p: Awaited<ReturnType<typeof product>>, amount: string) {
  const { page, site, dialog, accept } = p
  const list = page.getByRole('table', { name: 'Aufladungen' })
  const wish = page.getByRole('button', { name: /^Erstattung für Studio Nord/ })
  const pane = page.getByRole('complementary', { name: 'Erstattung für Studio Nord' })
  const state = (text: string | RegExp) => list.getByText(text, { exact: true }).first().waitFor()
  const open = () => page.goto(site.origin + '/o/studio-nord/funds')
  const operate = async () => {
    await page.goto(site.origin + '/admin')
    await wish.click()
    await pane
      .getByText(new RegExp(`^${amount}\\s*€$`))
      .first()
      .waitFor()
  }
  async function ask() {
    await open()
    await list.getByRole('button', { name: 'Erstattung' }).filter({ visible: true }).click()
    await dialog.getByRole('textbox', { name: 'Guthaben in Euro' }).fill(amount)
    await accept('Anfrage senden')
    await state(new RegExp(`^Erstattung angefragt, ${amount}\\s*€$`))
    await operate()
  }
  const labels = { reject: 'Ablehnen', approve: /^Erstatten · /, transfer: /^Buchen · / }
  async function decide(
    choice: keyof typeof labels,
    reference?: string,
    look?: (button: Locator) => Promise<void>,
  ) {
    if (reference) await pane.getByRole('button', { name: 'Selbst überwiesen' }).click()
    const button = pane.getByRole('button', { name: labels[choice], exact: true })
    await pane.getByRole('textbox', { name: 'Grund' }).fill(' ')
    assert.ok(await button.isDisabled())
    await pane.getByRole('textbox', { name: 'Grund' }).fill('Geprüft')
    if (reference) {
      assert.ok(await button.isDisabled())
      await pane.getByRole('textbox', { name: 'Bankreferenz aus dem Kontoauszug' }).fill(reference)
    }
    await look?.(button)
    if (choice !== 'reject') await p.screens(`admin-refund-${choice}${look ? '-looked' : ''}`)
    await button.click()
    await wish.waitFor({ state: 'detached' })
  }
  const available = (text: RegExp) =>
    page.locator('header .header-funds strong').filter({ hasText: text }).waitFor()
  return { list, state, open, operate, ask, decide, available, pane }
}

await test('without a payment provider the balance page offers no top-up', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { page, site } = p
  const answer = page.waitForResponse((response) => response.url().endsWith('/payments/page/1'))
  await page.goto(site.origin + '/o/studio-nord/funds')
  assert.ok((await answer).ok())
  await p.visible('Noch kein Verbrauch')
  assert.equal(await page.getByRole('button', { name: 'Guthaben aufladen' }).count(), 0)
  p.clean()
})

await test('a top-up survives a lost answer, is credited once and can be refunded in part', async () => {
  const sample = samplePolar()
  await using p = await product(undefined, undefined, undefined, { payments: sample.payments })
  const { page, site, dialog, click } = p
  await sample.enable(site)
  const url = site.origin + '/o/studio-nord/funds'
  const orders: StartPayment[] = []
  const start = /\/api\/v1\/organizations\/[^/]+\/payments$/
  await page.route(start, async (route) => {
    orders.push(StartPayment.parse(route.request().postDataJSON()))
    if (orders.length > 1) return route.continue()
    const response = await route.fetch({ maxRedirects: 0 })
    assert.equal(response.status(), 200)
    await route.abort('failed')
  })
  await page.goto(url)
  const balance = page.locator('.fd-page .pay-available')
  await balance.filter({ hasText: /Verfügbares Guthaben\s*0,00\s*€/ }).waitFor()
  await click('Guthaben aufladen')
  // The amount comes first, the price with its consent stands on the next page.
  const pay = dialog.getByRole('button', { name: 'Weiter zu Polar' })
  const review = dialog.getByRole('button', { name: 'Betrag prüfen' })
  const customerAmount = dialog.getByRole('textbox', { name: /Wunschbetrag in Euro/ })
  await dialog.getByRole('radio', { name: /^5,00/ }).check()
  assert.equal(await customerAmount.inputValue(), '5')
  assert.ok(await review.isEnabled())
  for (const invalid of ['', '4', '5,50', '2000', '2e1', '201']) {
    await customerAmount.fill(invalid)
    assert.ok(await review.isDisabled())
  }
  await customerAmount.fill('17')
  assert.ok(await review.isEnabled())
  assert.equal(orders.length, 0)
  await page.setViewportSize({ width: 375, height: 812 })
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await page.setViewportSize({ width: 1440, height: 900 })
  const choose = async () => {
    await dialog.getByRole('radio', { name: /^50,00/ }).check()
    assert.equal(await customerAmount.inputValue(), '50')
    await review.click()
    // The price stands there for a moment before the button takes the click.
    await pay.and(page.locator(':not([aria-disabled])')).waitFor()
    assert.ok(await pay.isEnabled())
  }
  await choose()
  await dialog.getByText('Verfügbares Guthaben', { exact: true }).waitFor()
  await dialog
    .getByText(/^0,00\s*€$/)
    .first()
    .waitFor()
  await p.screens('top-up')
  await pay.click()
  await dialog.getByRole('alert').waitFor()
  await pay.click()
  await page.getByText('Nachgestellte Bezahlseite').waitFor()
  assert.equal(orders.length, 2)
  assert.deepEqual(orders[0], orders[1])
  assert.equal(orders[0]?.business, false)
  await page.unroute(start)

  // Leaving the provider proves nothing about the money. The next attempt is a purchase of its own.
  await page.getByText('Zurück ohne Zahlung').click()
  await dialog.getByText('Du hast die Bezahlseite verlassen').waitFor()
  assert.equal(await dialog.getByText(/nichts abgebucht/).count(), 0)
  await dialog.getByRole('button', { name: 'Noch einmal versuchen' }).click()
  await choose()
  await pay.click()
  await page.getByText('Bezahlung nachstellen').click()
  await credited(dialog, '50,00', '59,50')
  const returned = page.url()
  await dialog.getByRole('button', { name: 'Schließen' }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(page.url(), url)
  const funds = page.locator('header .header-funds')
  await funds.filter({ hasText: /50,00\s*€/ }).waitFor()

  await balance.filter({ hasText: /50,00\s*€/ }).waitFor()

  // The same way back again books nothing more.
  await page.goto(returned + '&customer_session_token=discard')
  await credited(dialog, '50,00', '59,50')
  assert.equal(page.url(), returned)
  await dialog.getByRole('link', { name: 'Zurück zum Dashboard' }).click()
  await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor()
  await funds.filter({ hasText: /50,00\s*€/ }).waitFor()
  await page.goto(url)
  const list = page.getByRole('table', { name: 'Aufladungen' })
  await list.getByText('Gutgeschrieben', { exact: true }).waitFor()
  assert.equal(await list.getByText('Gutgeschrieben', { exact: true }).count(), 1)

  // The refund stays reachable on a phone and locks only its own amount.
  await page.setViewportSize({ width: 375, height: 812 })
  await list.getByRole('button', { name: 'Erstattung' }).filter({ visible: true }).click()
  const amount = dialog.getByRole('textbox', { name: 'Guthaben in Euro' })
  const send = dialog.getByRole('button', { name: 'Anfrage senden' })
  for (const invalid of ['0', '50,01', '1.001']) {
    await amount.fill(invalid)
    assert.ok(await send.isDisabled())
  }
  await amount.fill('12,50')
  await send.click()
  await list.getByText(/Erstattung angefragt, 12,50\s*€/).waitFor()
  await page.setViewportSize({ width: 1440, height: 940 })
  await funds.filter({ hasText: /37,50\s*€/ }).waitFor()
  await p.screens('top-ups')
  p.clean()
})

await test('the operator decides on refunds, and a dispute is shown until it is settled', async () => {
  const sample = samplePolar()
  await using p = await product(undefined, undefined, undefined, { payments: sample.payments })
  const { page, site } = p
  await sample.enable(site)
  const shop = await buyer(site, sample.sim.pay)
  await shop.buy(5000)
  const { list, state, open, ask, decide, available } = refunds(p, '12,50')

  await ask()
  await p.screens('admin-payments')
  await decide('reject')
  await open()
  await state('Gutgeschrieben')
  await available(/^50,00\s*€$/)
  assert.equal(sample.sim.refunds.size, 0)

  await ask()
  await decide('approve')
  await shop.until(({ items }) => items[0]?.refundedNetCents === 1250)
  await open()
  await state(/^12,50\s*€ erstattet$/)
  await available(/^37,50\s*€$/)
  assert.deepEqual(
    [...sample.sim.refunds.values()].map((refund) => refund.amount),
    [1250],
  )

  // The bank asks about the second purchase. A test database only locks its amount,
  // tests/db/payment-sales.test.ts checks that a real installation stops all spending.
  const { id, order } = await shop.buy(2000)
  const row = list.getByRole('row').filter({ hasText: /20,00\s*€/ })
  const dispute = async (status: string, dispute: 'open' | 'lost' | 'won', known?: string) => {
    const made = sample.sim.dispute(order, status, known)
    await shop.read(id)
    await shop.until(({ items }) => items.find((item) => item.id === id)?.dispute === dispute)
    await open()
    return made
  }
  const held = page.getByText('Dein Guthaben ist gesperrt', { exact: true })
  await open()
  await available(/^57,50\s*€$/)
  const bank = await dispute('needs_response', 'open')
  await held.waitFor()
  await state('Zahlung angefochten')
  await available(/^37,50\s*€$/)
  assert.equal(await row.getByRole('button', { name: 'Erstattung' }).count(), 0)
  await p.screens('top-up-dispute')
  await dispute('lost', 'lost', bank)
  await state('Zurückgebucht')
  await available(/^37,50\s*€$/)
  assert.equal(await held.count(), 0)
  assert.equal(await row.getByRole('button', { name: 'Erstattung' }).count(), 0)
  await dispute('won', 'won', bank)
  await row.getByText('Gutgeschrieben', { exact: true }).waitFor()
  await available(/^57,50\s*€$/)
  assert.equal(await held.count(), 0)
  p.clean()
})

await test('a refund the provider refuses comes back to the operator, who returns it by bank transfer', async () => {
  const sim = stripeSimulator()
  await using p = await product(undefined, undefined, undefined, {
    payments: { providers: sim.providers() },
  })
  const { page, site } = p
  const { org } = site.fixture
  const now = Date.now()
  await sql(
    site,
    `UPDATE app.installation SET operator_id=(SELECT id FROM auth."user" WHERE email='owner@demo.example')`,
  )
  await sql(
    site,
    `INSERT INTO billing.seller_profile SELECT gen_random_uuid(),1,true,'Test Verkauf','Testweg 1','10115','Berlin','DE','rechnung@seller.example',NULL,'12/345/67890',NULL,'regular',19,'RE',${now},operator_id FROM app.installation`,
  )
  await sql(
    site,
    `INSERT INTO billing.invoice_profile SELECT '${org}',1,'business','DE','Studio Nord GmbH','Allee 1','20095','Hamburg',NULL,NULL,NULL,NULL,'buch@nord.example',NULL,'de',${now},operator_id FROM app.installation`,
  )
  const { identity } = Dashboard.parse(
    await (await page.request.get(site.origin + '/api/v1/dashboard')).json(),
  )
  const saved = await page.request.post(site.origin + '/api/v1/operator/payments/account', {
    headers: { origin: site.origin, 'X-Crawl-Session': identity.session },
    data: { id: randomUUID(), provider: 'stripe', mode: 'test', version: 0, enable: true, key: sim.key },
  })
  const stored = PaymentAccountResult.parse(await saved.json())
  assert.equal(stored.result, 'ok')
  const account = stored.board.accounts[0]!
  assert.equal(account.enabled, false)
  const enabled = await page.request.post(site.origin + '/api/v1/operator/payments/command', {
    headers: { origin: site.origin, 'X-Crawl-Session': identity.session },
    data: { action: 'enable', id: account.id, version: account.version },
  })
  assert.equal(PaymentAccountResult.parse(await enabled.json()).result, 'ok')
  const shop = await buyer(site, sim.pay)
  await shop.buy(5000)
  const { state, open, operate, ask, decide, available, pane } = refunds(p, '10,00')

  await ask()
  sim.refundFaults.push({ status: 402 })
  await decide('approve')
  const noted = async (query: string) => {
    for (let i = 0; i < 100; i++) {
      if (await sql(site, 'SELECT FROM billing.payment_delivery WHERE ' + query)) return
      await delay(100)
    }
    throw new Error('Stripe did not answer in time')
  }
  await noted("kind='refund' AND refund_state='refused' AND outcome='failed'")
  await operate()
  await pane.getByText(/^Der Anbieter hat die letzte Erstattung nicht angenommen/).waitFor()
  await p.screens('admin-refund-refused')
  await decide('transfer', 'Ref 4711')
  assert.equal(sim.refunds.size, 0)
  await open()
  await state(/^10,00\s*€ erstattet$/)
  await available(/^40,00\s*€$/)

  // Stripe breaks off. Nobody knows whether the money has left, so nobody can decide.
  await ask()
  sim.refundFaults.push({ status: 500 })
  await decide('approve')
  const unanswered = "outcome IS NULL AND refund_state='sent' AND "
  const again = async (then: string, change = '') => {
    await sql(
      site,
      `UPDATE billing.payment_delivery SET due_at=1${change} WHERE kind='refund' AND outcome IS NULL`,
    )
    await noted(then)
  }
  await noted(unanswered + 'attempts=1')
  await again(unanswered + 'attempts=2 AND refund_sends=2')
  await operate()
  await pane.getByText(/Stripe hat nicht eindeutig geantwortet.* ohne Antwort am \d/).waitFor()
  assert.equal(await pane.getByRole('textbox').count(), 0)
  assert.equal(await pane.getByRole('button', { name: /^(Erstatten|Buchen|Ablehnen)/ }).count(), 0)
  await p.screens('admin-refund-waiting')
  const back = (hours: number) =>
    ['first', 'last', 'absent']
      .map((name) => `,refund_${name}_at=refund_${name}_at-${hours * 3_600_000}`)
      .join('')
  await again(unanswered + 'refund_absent_at IS NOT NULL', back(25))
  await again("refund_state='absent' AND outcome='failed'", back(2))
  await operate()
  await pane.getByText(/^Der Auftrag blieb ohne Antwort/).waitFor()
  await decide('transfer', 'Ref 4712', async (button) => {
    assert.ok(await button.isDisabled())
    await pane.getByRole('button', { name: 'Bei Stripe öffnen' }).waitFor()
    await pane.getByRole('checkbox', { name: /dort keine Erstattung gefunden/ }).check()
  })
  assert.equal(sim.refunds.size, 0)
  await open()
  await state(/^20,00\s*€ erstattet$/)
  await available(/^30,00\s*€$/)
  p.clean()
})

await test('our own sale asks for the seller and the buyer in place and leaves an invoice', async (t) => {
  const sim = stripeSimulator()
  await using p = await product(undefined, undefined, undefined, {
    payments: { providers: sim.providers() },
  })
  const { page, site, dialog, click, accept, visible } = p
  await sql(
    site,
    `UPDATE app.installation SET operator_id=(SELECT id FROM auth."user" WHERE email='owner@demo.example')`,
  )
  const fill = async (fields: Record<string, string>) => {
    for (const [name, value] of Object.entries(fields))
      await dialog.getByRole('textbox', { name, exact: true }).fill(value)
  }
  const invoices = site.origin + '/o/studio-nord/invoices'
  const preview = page.locator('.ci-preview')

  await t.test('Stripe stays off until the seller is entered', async () => {
    await page.goto(site.origin + '/admin/payments')
    await click('Einrichten: Stripe, Test')
    const guide = guided(page, 'stripe')
    await guide.title('Wer verkauft?')
    await fill({
      'Name mit Rechtsform': 'Test Verkauf',
      'Straße und Hausnummer': 'Testweg 1',
      PLZ: '10115',
      Ort: 'Berlin',
    })
    await guide.next()
    await guide.title('Wie versteuerst du?')
    await fill({ Steuernummer: '12/345/67890' })
    await dialog.getByRole('combobox', { name: 'Besteuerung' }).selectOption('regular')
    await fill({ 'Steuersatz in Prozent': '19' })
    await guide.next()
    await fill({ Kürzel: 're', 'E-Mail für Rückfragen': 'rechnung@seller.example' })
    await guide.next()
    await guide.title('Schlüssel im Testkonto anlegen')
    await guide.next()
    await guide.paste('key', sim.key)
    await guide.says('Der Schlüssel gehört zum Testkonto.')
    await guide.next()
    await guide.says('Alles gilt.')
    await guide.press('Einschalten')
    await guide.title('Stripe läuft im Testkonto')
    await guide.press('Fertig')
    await visible('Eingeschaltet')
    await p.screens('admin-seller')
  })

  await t.test('the buyer enters the invoice details inside the purchase', async () => {
    await page.goto(invoices)
    await visible('Noch keine Rechnungen')
    await p.screens('invoices-empty')
    await click('Guthaben aufladen')
    await accept('Betrag prüfen')
    await dialog.getByRole('form', { name: 'Rechnungsangaben' }).waitFor()
    assert.equal(await dialog.getByRole('button', { name: 'Weiter zu Stripe' }).count(), 0)
    await fill({ 'Straße und Hausnummer': 'Allee 1', PLZ: '20095', Ort: 'Фирма' })
    await accept('Speichern und weiter')
    await dialog
      .getByRole('alert')
      .getByText(/Bitte prüfe „Ort“/)
      .waitFor()
    await p.screens('top-up-details')
    await fill({ Ort: 'Hamburg' })
    await accept('Speichern und weiter')
    await dialog.getByText('Rechnung an Studio Nord, Hamburg', { exact: true }).waitFor()
    await dialog.getByText(/^23,80\s*€$/).waitFor()
    await p.screens('top-up-own')
    // A country we cannot sell to is named, and corrected in the same place.
    await accept('Ändern')
    await dialog.getByRole('combobox', { name: 'Land' }).selectOption('AT')
    await accept('Speichern und weiter')
    await dialog.getByText('Zurzeit verkaufen wir nur an Firmen in Deutschland.').waitFor()
    assert.ok(await dialog.getByRole('button', { name: 'Weiter zu Stripe' }).isDisabled())
    await accept('Ändern')
    await dialog.getByRole('combobox', { name: 'Land' }).selectOption('DE')
    await accept('Speichern und weiter')
    await dialog.getByText(/^23,80\s*€$/).waitFor()
    await dialog.getByRole('button', { name: 'Schließen' }).click()
  })

  await t.test('the paid top-up is listed, shown, corrected and sent again', async () => {
    const shop = await buyer(site, sim.pay)
    await shop.buy(5000)
    await page.goto(site.origin + '/o/studio-nord/funds')
    await page
      .getByRole('table', { name: 'Aufladungen' })
      .getByRole('link', { name: 'Rechnung' })
      .filter({ visible: true })
      .click()
    await page.waitForURL(invoices)
    const paper = page.getByRole('listitem').getByRole('button', { name: /-000001/ })
    await paper.waitFor()
    const load = preview.getByRole('button', { name: /als PDF herunterladen$/ })
    await load.and(page.locator(':enabled')).waitFor()
    const [file] = await Promise.all([page.waitForEvent('download'), load.click()])
    assert.match(file.suggestedFilename(), /^TEST-\d{4}-000001\.pdf$/)
    await p.screens('invoices')

    await preview.getByRole('button', { name: 'Noch einmal per E-Mail senden' }).click()
    await dialog.getByText(/gerade erst gesendet/).waitFor()
    await accept('Verstanden')
    await preview.locator('button[aria-haspopup="dialog"]').click()
    await dialog.getByRole('button', { name: 'Noch einmal per E-Mail senden' }).click()
    await dialog
      .getByRole('status')
      .filter({ hasText: /gerade erst gesendet/ })
      .waitFor()
    assert.equal(await dialog.count(), 1)
    await accept('Verstanden')
    await dialog.getByRole('button', { name: /als PDF herunterladen$/ }).waitFor()
    await dialog.getByRole('button', { name: 'Schließen' }).click()
    await click('Ändern')
    await fill({ 'Straße und Hausnummer': 'Neue Allee 2' })
    await dialog.getByRole('checkbox', { name: /^Rechnung TEST-.* neu ausstellen/ }).check()
    await p.screens('invoice-details')
    await accept('Speichern')
    await dialog.waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: /000002.*Berichtigt/ }).waitFor()
    await page.getByText('Neue Allee 2').waitFor()

    await page.setViewportSize({ width: 375, height: 812 })
    await paper.click()
    await dialog.getByRole('button', { name: /als PDF herunterladen$/ }).waitFor()
    await page.setViewportSize({ width: 1440, height: 940 })
    await p.screens('invoice-large')
    await dialog.getByRole('button', { name: 'Schließen' }).click()
    const sent = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    await page.route(
      '**/api/v1/organizations/*/invoices',
      async (route) => {
        const response = await route.fetch()
        sent.resolve()
        await release.promise
        await route.fulfill({ response })
      },
      { times: 1 },
    )
    await preview.getByRole('button', { name: 'Groß ansehen' }).click()
    await accept('Noch einmal per E-Mail senden')
    await sent.promise
    await accept('Schließen')
    const returned = page.waitForResponse((r) => r.url().endsWith('/invoices'))
    release.resolve()
    await (await returned).finished()
    await preview.getByRole('button', { name: 'Groß ansehen' }).click()
    await dialog.getByRole('button', { name: /als PDF herunterladen$/ }).waitFor()
    assert.equal(await dialog.locator('.ci-reply').count(), 0)
    await accept('Schließen')

    // Split the two real documents across pages and select the older one explicitly.
    await page.route('**/invoices/page/*', async (route) => {
      const url = route.request().url()
      const response = await route.fetch({ url: url.replace(/\/2$/, '/1') })
      const view = InvoiceView.parse(await response.json())
      const items = view.items.filter((item) =>
        url.endsWith('/2') ? item.kind === 'amendment' : item.kind === 'invoice',
      )
      await route.fulfill({ response, json: InvoiceView.parse({ ...view, items, total: 9 }) })
    })
    await page.goto(invoices)
    await paper.click()
    await preview.getByRole('button', { name: /000001 als PDF/ }).waitFor()
    await page.locator('.ci-left').getByRole('button', { name: 'Nächste Seite' }).click()
    await preview.getByRole('button', { name: /000002 als PDF/ }).waitFor()
    assert.equal(await preview.getByRole('button', { name: /000001 als PDF/ }).count(), 0)
    await page.unroute('**/invoices/page/*')
    await page.goto(invoices)
    await paper.waitFor()
    await switchLanguage(page, 'EN')
    await page.getByRole('heading', { name: 'Invoice details' }).waitFor()
    await p.screens('invoices-en')
  })
  p.clean()
})

await test('the list of top-ups names a purchase without usable balance, an older dispute and a refund by bank transfer', async (t) => {
  const sample = samplePolar()
  await using p = await product(undefined, undefined, undefined, { payments: sample.payments })
  const { page, site, dialog } = p
  await sample.enable(site)
  await (await buyer(site, sample.sim.pay)).buy(5000)
  // A test database spends test purchases and keeps selling during a dispute. A real
  // installation does neither, so its answers are played on top of the real ones.
  let answer: (view: PaymentView, number: number) => object = (view) => view
  await page.route('**/payments/page/*', async (route) => {
    const response = await route.fetch()
    const number = Number(new URL(route.request().url()).pathname.split('/').at(-1))
    const view = PaymentView.parse(await response.json())
    await route.fulfill({ response, json: PaymentView.parse(answer(view, number)) })
  })
  const open = () => page.goto(site.origin + '/o/studio-nord/funds')
  const list = page.getByRole('table', { name: 'Aufladungen' })

  await t.test('a test purchase that adds nothing is not shown as credited', async () => {
    answer = (view) => ({
      ...view,
      availableCents: 0,
      items: view.items.map((item) => ({ ...item, refundableCents: 0 })),
    })
    await open()
    await list.getByText(/^50,00\s*€, nicht nutzbar$/).waitFor()
    assert.equal(await list.getByText('Gutgeschrieben', { exact: true }).count(), 0)
  })

  await t.test('a dispute on another page is still named as the reason of the lock', async () => {
    let first: PaymentView['items'][number] | undefined
    answer = (view, number) => {
      first ??= view.items[0]
      const items =
        number === 1
          ? Array.from({ length: 25 }, () => ({ ...first, id: randomUUID(), refundableCents: 0 }))
          : [{ ...first, refundableCents: 0, dispute: 'open' }]
      return { ...view, availableCents: 0, items, total: 26 }
    }
    const held = page.getByText('Dein Guthaben ist gesperrt', { exact: true })
    await open()
    await page.getByText('1 bis 25 von 26', { exact: true }).waitFor()
    await held.waitFor()
    assert.equal(await list.getByText('Zahlung angefochten', { exact: true }).count(), 0)
    await page.locator('.pay-purchases').getByRole('button', { name: 'Nächste Seite' }).click()
    await list.getByText('Zahlung angefochten', { exact: true }).waitFor()
    assert.equal(await held.count(), 1)
  })

  await t.test('money from a bank transfer goes back to the bank account', async () => {
    answer = (view) => ({
      ...view,
      items: view.items.map((item) => ({ ...item, provider: 'bank', mode: 'live', seller: 'operator' })),
    })
    await open()
    await list.getByRole('button', { name: 'Erstattung' }).filter({ visible: true }).click()
    await dialog.getByText(/überweisen wir ihn mit der Steuer auf dein Bankkonto zurück/).waitFor()
    assert.equal(await dialog.getByText(/Zahlungsmittel/).count(), 0)
  })
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  p.clean()
})

await test('a member with billing rights tops up, a reader sees nothing, older top-ups are on the next page', async () => {
  const sample = samplePolar()
  await using p = await product(undefined, undefined, undefined, { payments: sample.payments })
  const { page, site } = p
  await sample.enable(site)
  const url = site.origin + '/o/studio-nord/funds'
  const { reader, a } = site.fixture
  const member = { role: 'member', level: 'read' } as const
  await p.grant(reader.subject, { ...member, scope: 'none', billing: true, targets: [] })
  const other = await p.context.browser()!.newContext({ serviceWorkers: 'block' })
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => other.close())
  await serveBundle(other, site.origin)
  const login = await other.request.post(site.origin + '/api/v1/login', {
    headers: { origin: site.origin },
    data: { email: 'reader@demo.example', password: site.password },
  })
  assert.equal(login.status(), 200)
  const theirs = await other.newPage()
  theirs.setDefaultTimeout(20_000)
  const asked: string[] = []
  theirs.on('request', (request) => {
    if (new URL(request.url()).pathname.includes('/payments')) asked.push(request.url())
  })

  await theirs.goto(url)
  await theirs.getByRole('button', { name: 'Guthaben aufladen' }).click()
  const dialog = theirs.getByRole('dialog')
  await dialog.getByRole('radio', { name: /^20,00/ }).check()
  await dialog.getByRole('button', { name: 'Betrag prüfen' }).click()
  await dialog.getByRole('checkbox', { name: /Für ein Unternehmen kaufen/ }).check()
  await dialog.getByRole('button', { name: 'Weiter zu Polar' }).click()
  await theirs.getByText('Bezahlung nachstellen').click()
  await credited(dialog, '20,00', '23,80')
  await dialog.getByRole('button', { name: 'Fertig' }).click()
  const table = { name: 'Aufladungen' }
  await theirs.getByRole('table', table).getByText('Gutgeschrieben', { exact: true }).waitFor()

  // The owner finds the same purchase in the list of the organization.
  await page.goto(url)
  const list = page.getByRole('table', table)
  await list.getByText('Gutgeschrieben', { exact: true }).waitFor()
  assert.match(await list.innerText(), /20,00\s*€[\s\S]*23,80\s*€/)
  assert.equal(
    await list.getByRole('button', { name: 'Erstattung' }).filter({ visible: true }).count(),
    1,
  )

  // Without the right to see money nothing is asked for, and the server refuses.
  await p.grant(reader.subject, { ...member, scope: 'site', billing: false, targets: [a] })
  asked.length = 0
  await theirs.goto(url)
  await theirs.locator('main').getByText('Dieses Ziel ist nicht verfügbar').first().waitFor()
  assert.equal(await theirs.getByRole('button', { name: 'Guthaben aufladen' }).count(), 0)
  assert.equal(await theirs.getByRole('table', table).count(), 0)
  assert.deepEqual(asked, [])
  await expectProblem(await (await account(site, 'reader')).call('payments/page/1'), 403)

  const shop = await buyer(site, sample.sim.pay)
  for (let i = 0; i < 25; i++) await shop.buy(1000)
  await page.goto(page.url())
  await page.getByText('1 bis 25 von 26', { exact: true }).waitFor()
  assert.equal(await list.getByText('Gutgeschrieben', { exact: true }).count(), 25)
  await switchLanguage(page, 'EN')
  const panel = page.locator('.pay-purchases')
  await panel.getByText('1 to 25 of 26', { exact: true }).waitFor()
  await panel.getByRole('button', { name: 'Next page' }).click()
  await panel.getByText('26 to 26 of 26', { exact: true }).waitFor()
  const oldest = panel.getByRole('table', { name: 'Top-ups' })
  await oldest.getByText('Added', { exact: true }).waitFor()
  assert.match(await oldest.innerText(), /€20\.00/)
  assert.equal(await oldest.getByRole('button', { name: 'Refund' }).filter({ visible: true }).count(), 1)
  await p.screens('top-ups-en')
  p.clean()
})
