import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { featureClient, ok } from '../features.ts'
import { watchJourney, windowFits } from './checks.ts'
import { product } from './product.ts'
import { back } from './shell.ts'

await test('only the finished edition reaches the customer and its question stays with that edition', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, accept, dialog, visible } = p
  const verify = watchJourney(p.context)
  const { a, org, reader } = site.fixture
  await p.grant(reader.subject, {
    role: 'member',
    scope: 'site',
    targets: [a],
    level: 'customer',
    billing: false,
  })
  const owner = await featureClient(site, 'owner')
  const march = 'Gartensaison März'
  const april = 'Gartensaison April'
  const revised = 'Im März kamen acht neue Seiten hinzu.'
  for (const [title, month, end] of [
    [march, '03', '31'],
    [april, '04', '30'],
  ] as const) {
    const to = '2026-' + month + '-' + end
    await ok(
      await owner.call('documents/save', {
        id: randomUUID(),
        title,
        maximumCents: 0,
        version: null,
        body: {
          kind: 'report',
          language: 'de',
          draft: true,
          layout: 'ledger',
          period: { from: '2026-' + month + '-01', to },
          intro: 'Entwicklung des Gartenshops',
          sections: [
            { heading: 'Sichtbarkeit', text: 'Zahlen noch offen.', date: to, source: 'Interne Notiz' },
          ],
        },
      }),
    )
  }
  const main = page.getByRole('main')
  const tabs = main.getByRole('navigation', { name: 'Berichtsstatus', exact: true })
  const tab = (name: string) => tabs.getByRole('button', { name, exact: true }).click()
  const row = (title: string) => main.getByRole('row').filter({ hasText: title })
  const reports = site.origin + '/#/berichte?site=' + a
  await page.goto(reports)
  await visible('1–2 von 2')
  await tab('Fertig')
  await visible('Keine Treffer. Passe die Suche oder den Filter an.')
  await visible('0–0 von 0')
  await tab('Entwürfe')
  await row(march).getByRole('button', { name: march }).click()
  await click('Entwurf bearbeiten')
  await main.getByLabel('Text des Abschnitts').fill(revised)
  await click('Bericht fertigstellen')
  await main.getByRole('button', { name: 'Als Entwurf kopieren', exact: true }).waitFor()
  await main.getByRole('article').getByText(revised).waitFor()
  await page.reload()
  await main.getByRole('article').getByText(revised).waitFor()
  await back(page, 'Berichte')
  await tab('Entwürfe')
  await row(april).waitFor()
  await visible('1–1 von 1')
  assert.equal(await row(march).count(), 0)
  await tab('Fertig')
  await row(march).getByRole('button', { name: march }).click()

  const browser = p.context.browser()
  assert.ok(browser)
  const customer = await browser.newContext({
    viewport: { width: 1440, height: 940 },
    serviceWorkers: 'block',
  })
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => customer.close())
  const customerClean = watchJourney(customer)
  const visitor = await customer.newPage()
  const article = visitor.getByRole('article')
  await click('Öffentliche Links')
  await dialog.getByRole('button', { name: 'Link erzeugen' }).waitFor()
  await windowFits(page, 'Öffentlicher Link')
  await accept('Link erzeugen')
  await dialog.getByText('Aktiv', { exact: true }).waitFor()
  await windowFits(page, 'Aktiver Link')
  await visitor.goto((await dialog.locator('code').innerText()).trim())
  await article.getByText(revised).waitFor()
  assert.doesNotMatch(await article.innerText(), /Interne Notiz|Zahlen noch offen|Gartensaison April/)
  assert.equal(await visitor.getByRole('button', { name: /Frage stellen|Zustimmen/ }).count(), 0)
  await visitor.close()
  await accept('Widerrufen')
  await dialog.getByRole('button', { name: 'Widerrufen', exact: true }).waitFor({ state: 'detached' })
  await dialog.getByText('Widerrufen', { exact: true }).waitFor()
  await windowFits(page, 'Widerrufener Link')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })

  await click('Für Kunden freigeben')
  await dialog.getByRole('checkbox').check()
  await windowFits(page, 'Kundenfreigabe')
  await accept('Diese Version freigeben')
  await visible('Für Kunden freigegeben')
  const login = await customer.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'reader' },
  })
  assert.ok(login.ok())
  const client = await customer.newPage()
  await client.goto(site.origin + '/#/org/berichte?org=' + org)
  await client.getByRole('button', { name: march, exact: true }).click()
  await client.getByRole('article').getByText(revised).waitFor()
  const question = 'Welche der acht Seiten werden schon gefunden?'
  await client.getByRole('button', { name: 'Frage stellen' }).click()
  const ask = client.getByRole('dialog')
  const send = ask.getByRole('button', { name: 'Frage senden' })
  await ask.getByRole('textbox').fill('   ')
  assert.ok(await send.isDisabled())
  await ask.getByRole('textbox').fill(question)
  await windowFits(client, 'Rückfrage zur Märzausgabe')
  await send.click()
  await client.getByRole('button', { name: 'Frage gesendet' }).waitFor()
  await client.close()

  await page.goto(reports)
  await tab('Alle')
  const reply = row(march).getByRole('button', { name: '1 Frage', exact: true })
  await reply.waitFor()
  await row(april).waitFor()
  assert.equal(await row(april).getByRole('button', { name: /Frage/ }).count(), 0)
  await tab('Fertig')
  await row(april).waitFor({ state: 'detached' })
  await reply.waitFor()
  await page.reload()
  await visible('1–1 von 1')
  assert.equal(await row(april).count(), 0)
  await reply.click()
  await dialog.getByText(question, { exact: true }).waitFor()
  await dialog.getByText(/Ausgabe 2/).waitFor()
  await windowFits(page, 'Antwort zur Märzausgabe')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await click(march)
  await click('Freigabe aufheben')
  await windowFits(page, 'Freigabe beenden')
  await accept('Zugriff beenden')
  await main.getByRole('button', { name: 'Für Kunden freigeben', exact: true }).waitFor()
  await page.reload()
  await click('1 Frage')
  await dialog.getByText(question, { exact: true }).waitFor()
  await windowFits(page, 'Antwort nach Ende der Freigabe')
  customerClean()
  verify()
  p.clean()
})
