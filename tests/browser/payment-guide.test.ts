import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import {
  polar,
  polarSimulator,
  stripeSimulator,
  type PaymentProviders,
} from '@crawlfoundry/core/payments'
import { guided } from './guide.ts'
import { product } from './product.ts'

const shop = 'https://seo.example.com'
async function operated(providers: PaymentProviders, origin?: string) {
  const p = await product(undefined, undefined, undefined, {
    payments: { providers, ...(origin && { origin }) },
    open: false,
  })
  const db = new Client({ connectionString: p.site.urls.migrate })
  await db.connect()
  await db.query(
    `UPDATE app.installation SET operator_id=(SELECT id FROM auth."user" WHERE email='owner@demo.example')`,
  )
  await db.end()
  return p
}

await test('Polar is set up on small pages, one step after the other', async (t) => {
  const sim = polarSimulator()
  await using p = await operated(sim.providers(), shop)
  const { page, site } = p
  const guide = guided(page, 'polar-test')
  const address = site.origin + '/admin/payments/polar-test'

  await t.test('the first page says where the key is created', async () => {
    await page.goto(site.origin + '/admin/payments')
    await p.click('Einrichten: Polar, Test')
    await guide.title('Schlüssel im Testkonto anlegen')
    assert.equal(page.url(), address)
    const open = guide.window.getByRole('link', { name: 'Testkonto öffnen' })
    assert.match((await open.getAttribute('href')) ?? '', /^https:\/\/sandbox\.polar\.sh\//)
    await guide.looks('1')
    await guide.next()
    await guide.title('Rechte setzen, Schlüssel holen')
    assert.equal(page.url(), address + '?sheet=2')
  })

  await t.test('a refused key says what helps and is not stored', async () => {
    await guide.looks('2')
    await guide.paste('key', 'polar_oat_wrong_9x81') // gitleaks:allow, made up
    await guide.says('Polar kennt den Schlüssel nicht.')
    await guide.looks('2-falsch')
    // Clicking beside the window loses nothing that is only entered.
    await page.mouse.click(4, 4)
    assert.equal(await guide.field('key').inputValue(), 'polar_oat_wrong_9x81')
    // The third list Polar is asked for is the one of the orders.
    sim.faults.push(0, 0, 403)
    await guide.paste('key', sim.key)
    await guide.says('orders:read fehlt.')
    await guide.looks('2-recht')
    await guide.press('Nochmal prüfen')
    await guide.says('Der Schlüssel gehört zum Testkonto.')
    assert.equal(await guide.field('key').inputValue(), '')
    assert.ok(!(await page.content()).includes(sim.key))
    await guide.looks('2-gut')
  })

  await t.test('a reload goes on with the first open step', async () => {
    await page.goto(address)
    await guide.title('Den Rest legen wir an')
    await guide.looks('3')
    sim.setupFaults.set('hook', 500)
    await guide.press('Jetzt anlegen')
    await guide.says('Polar antwortet gerade nicht.')
    await guide.looks('3-fehler')
    await guide.press('Nochmal anlegen')
    await guide.says('Beides steht jetzt in deinem Konto.')
    await guide.looks('3-gut')
    assert.equal(sim.endpoints.size, 1)
  })

  await t.test('switched on, the window shows what applies', async () => {
    await guide.next()
    await guide.title('Testbetrieb einschalten')
    await guide.says('Alles gilt.')
    await guide.looks('4')
    await guide.press('Einschalten')
    await guide.title('Polar läuft im Testkonto')
    await guide.looks('fertig')
    await guide.press('Fertig')
    await p.visible('Eingeschaltet')
    await p.click('Ansehen: Polar, Test')
    await guide.title('Polar im Testkonto ist verbunden')
    await guide.press('Jetzt prüfen')
    await guide.says('Eben geprüft.')
    await guide.looks('ansicht')
    await guide.press('Schlüssel: Ändern')
    await guide.next()
    await guide.says('Bisher gilt der Schlüssel')
    await guide.looks('aendern')
    await guide.press('Nicht ändern')
    await guide.press('Ausschalten')
    const stop = page.getByRole('dialog', { name: 'Polar im Testkonto ausschalten?' })
    await stop.getByRole('button', { name: 'Ausschalten' }).click()
    await guide.window.waitFor({ state: 'hidden' })
    await p.visible('Weiter bei „Einschalten“')
  })
  p.clean()
})

await test('Polar for customers asks for the tax once', async () => {
  const sim = polarSimulator()
  // The live account is another one at another address, with the same answers.
  const providers = {
    polar: polar((request) =>
      sim.send({ ...request, url: request.url.replace('//api.polar.sh', '//sandbox-api.polar.sh') }),
    ),
  }
  // This installation has no public address, so there is one row less to create.
  await using p = await operated(providers)
  const { page, site } = p
  const guide = guided(page, 'polar-live')
  await page.goto(site.origin + '/admin/payments/polar-live?sheet=2')
  await guide.title('Rechte setzen, Schlüssel holen')
  await guide.window.getByText('genau diese neun Haken').waitFor()
  await guide.paste('key', sim.key)
  await guide.says('Der Schlüssel gehört zum echten Konto.')

  // An import stores the sealed access without a recorded test, product or webhook.
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  await db.query(
    "UPDATE billing.payment_account SET tested_at=NULL,test_outcome=NULL,test_reason=NULL WHERE provider='polar' AND mode='live'",
  )
  await db.end()
  sim.products.clear()
  sim.requests.length = 0
  const checks: string[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/operator/payments/'))
      checks.push(new URL(request.url()).pathname)
  })
  await page.goto(site.origin + '/admin/payments/polar-live')
  await guide.title('Gespeicherten Schlüssel prüfen')
  await guide.looks('import')
  assert.equal(sim.requests.length, 0)
  sim.faults.push(403)
  await guide.window.getByRole('button', { name: 'Jetzt prüfen' }).press('Enter')
  await guide.says('organizations:read fehlt.')
  await guide.press('Nochmal prüfen')
  await guide.says('Der Schlüssel gehört zum echten Konto.')
  assert.ok(!(await page.content()).includes(sim.key))
  assert.deepEqual(checks, Array(2).fill('/api/v1/operator/payments/check'))
  assert.ok(sim.requests.every(({ method }) => method === 'GET'))
  assert.equal(sim.products.size, 0)
  await guide.next()
  await guide.title('Den Rest legen wir an')
  await guide.says('Zahlungen gleichen wir einmal am Tag ab.')
  await guide.looks('3-ohne-adresse')
  await guide.press('Jetzt anlegen')
  await guide.says('Steht jetzt in deinem Konto.')
  await guide.next()
  await guide.title('Steuer einmal klären')
  await guide.looks('4')
  await guide.next()
  await guide.says('Hier fehlt noch die Bestätigung.')
  await guide.paste('approval', 'Kanzlei Muster, 27.12.2026')
  await guide.next()
  await guide.title('Für Kunden einschalten')
  await guide.says('Alles gilt.')
  await guide.looks('5')
  await guide.press('Einschalten')
  await guide.title('Kunden können bezahlen')
  await guide.looks('fertig')
  await guide.press('Fertig')
  await p.click('Ansehen: Polar, Echtbetrieb')
  await guide.title('Polar für Kunden ist verbunden')
  await guide.looks('ansicht')
  // From here messages can be created as soon as there is an address, never by hand.
  await guide.press('Steuer: Ändern')
  await guide.paste('approval', 'Kanzlei Muster, 28.12.2026')
  await guide.press('Fertig')
  await guide.window.getByText('Bestätigt von Kanzlei Muster, 28.12.2026').waitFor()
  await guide.press('Schlüssel: Ändern')
  await guide.next()
  await guide.press('Zugang entfernen')
  const stop = page.getByRole('dialog', { name: 'Polar für Kunden entfernen?' })
  await stop.getByRole('button', { name: 'Entfernen' }).click()
  await page.getByRole('button', { name: 'Einrichten: Polar, Echtbetrieb' }).waitFor()
  p.clean()
})

await test('Stripe starts with who sells', async () => {
  const sim = stripeSimulator()
  await using p = await operated(sim.providers(), shop)
  const { page, site } = p
  const guide = guided(page, 'stripe')
  await page.goto(site.origin + '/admin/payments')
  await p.click('Einrichten: Stripe, Test')
  await guide.title('Wer verkauft?')
  await guide.next()
  await guide.says('Hier fehlt noch etwas.')
  await guide.looks('1-fehlt')
  const fill = async (fields: Record<string, string>) => {
    for (const [name, value] of Object.entries(fields))
      await guide.window.getByRole('textbox', { name, exact: true }).fill(value)
  }
  await fill({
    'Name mit Rechtsform': 'Rheinwerk Studio GmbH',
    'Straße und Hausnummer': 'Testweg 1',
    PLZ: '10115',
    Ort: 'Berlin',
  })
  await guide.looks('1')
  await guide.next()
  await guide.title('Wie versteuerst du?')
  // The taxation is a decision of the operator and never assumed.
  await fill({ Steuernummer: '12/345/67890' })
  await guide.next()
  await guide.says('Hier fehlt noch etwas.')
  await guide.window.getByRole('combobox', { name: 'Besteuerung' }).selectOption('regular')
  await fill({ 'Steuersatz in Prozent': '19' })
  await guide.looks('2')
  await guide.next()
  await fill({ Kürzel: 're', 'E-Mail für Rückfragen': 'rechnung@seller.example' })
  await guide.looks('3')
  await guide.next()
  await guide.title('Schlüssel im Testkonto anlegen')
  await guide.looks('4')
  await guide.next()
  await guide.paste('key', 'rk_live_wrong_place_1234') // gitleaks:allow, made up
  await guide.says('Das ist ein echter Schlüssel.')
  await guide.looks('5-live')
  await guide.paste('key', sim.key)
  await guide.says('Der Schlüssel gehört zum Testkonto.')
  await guide.looks('5')
  await guide.next()
  await guide.title('Meldungen legen wir an')
  await guide.press('Jetzt anlegen')
  await guide.says('Steht jetzt in deinem Konto.')
  await guide.looks('6')
  await guide.next()
  await guide.says('Alles gilt.')
  await guide.looks('7')
  await guide.press('Einschalten')
  await guide.title('Stripe läuft im Testkonto')
  await guide.press('Fertig')
  await p.click('Ansehen: Stripe, Test')
  await guide.title('Stripe im Testkonto ist verbunden')
  await guide.looks('ansicht')
  await page.keyboard.press('Escape')
  await p.click('Bearbeiten')
  await guide.title('Du kannst selbst verkaufen')
  await guided(page, 'verkaeufer').looks('ansicht')
  await guide.window.getByRole('checkbox', { name: 'Eigenen Verkauf erlauben' }).click()
  await guide.title('Eigener Verkauf ist aus')
  await guide.press('Rechnungsnummer und Kontakt: Ändern')
  await fill({ Kürzel: 'RS' })
  await guide.press('Fertig')
  await guide.window.getByText('RS, rechnung@seller.example').waitFor()
  p.clean()
})
