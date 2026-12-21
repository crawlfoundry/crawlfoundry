import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { CheckoutCommand } from '@crawlfoundry/contracts/checkout'
import { account } from '../checkout.ts'
import { verifyLayout } from './checks.ts'
import { product } from './product.ts'

await test('test credit is invisible without the explicit simulation profile', async () => {
  await using p = await product()
  const { page, site } = p
  const api = site.origin + '/api/v1/organizations/' + site.fixture.org
  const reads: string[] = []
  page.on('request', (request) => {
    if (request.url().startsWith(api + '/checkouts')) reads.push(request.url())
  })
  const profile = page.waitForResponse(api + '/billing-profile')
  await page.goto(site.origin + '/#/org/guthaben?org=' + site.fixture.org)
  assert.ok((await profile).ok())
  await p.visible('Noch kein Verbrauch')
  assert.equal(await page.locator('.co-panel').count(), 0)
  assert.deepEqual(reads, [])
  p.clean()
})

await test('the same test order survives lost replies, credits once, reverses in cents and reconciles', async () => {
  await using p = await product(undefined, undefined, undefined, { simulatePayments: true })
  const { page, site, dialog, accept, click } = p
  const { org } = site.fixture
  const legacy = site.origin + '/#/org/guthaben?org=' + org
  const url = new URL('/o/studio-nord/funds', site.origin).href
  const commands: CheckoutCommand[] = []
  const lost = new Set(['create', 'pay'])
  await page.route(site.origin + '/api/v1/organizations/' + org + '/checkouts', async (route) => {
    const command = CheckoutCommand.parse(route.request().postDataJSON())
    commands.push(command)
    if (lost.delete(command.action)) {
      const response = await route.fetch({ maxRedirects: 0 })
      assert.equal(response.status(), 200)
      await route.abort('failed')
    } else await route.continue()
  })
  await page.goto(legacy)
  const panel = page.locator('.co-panel')
  const receipt = panel.locator('.co-receipt')
  const available = page.locator('header .header-funds')
  const state = (text: string) => receipt.locator('summary').getByText(text, { exact: true }).waitFor()
  const pack = panel.getByRole('combobox', { name: 'Guthaben netto' })
  await pack.selectOption('2000')
  assert.equal(await pack.locator('option').count(), 5)
  assert.match(await panel.locator('.co-offer').innerText(), /3,80\s*€[\s\S]*23,80\s*€/)
  await click('Aufladung prüfen')
  await panel.getByText(/Die Antwort fehlt/).waitFor()
  assert.ok(await pack.isDisabled())
  assert.equal(commands.length, 1)
  await click('Denselben Testauftrag abrufen')
  await dialog.getByText('Testzahlung prüfen', { exact: true }).waitFor()
  assert.equal(commands.length, 2)
  assert.deepEqual(commands[0], commands[1])
  assert.equal(commands[0]?.action, 'create')
  assert.equal(await receipt.count(), 1)
  assert.doesNotMatch(await available.innerText(), /€/)
  assert.match(await dialog.innerText(), /20,00\s*€[\s\S]*3,80\s*€[\s\S]*23,80\s*€/)
  await p.screens('checkout-confirm')
  await accept('Testzahlung bestätigen')
  await panel.getByText(/Die Bestätigung fehlt/).waitFor()
  await state('Gutgeschrieben')
  await available.filter({ hasText: /20,00\s*€/ }).waitFor()
  await page
    .locator('.funds-page .metrics')
    .filter({ hasText: /20,00\s*€/ })
    .waitFor()
  assert.deepEqual(
    commands.map((x) => x.action),
    ['create', 'create', 'pay'],
  )
  assert.equal(page.url(), url)
  await page.reload()
  await state('Gutgeschrieben')
  assert.equal(await receipt.count(), 1)
  await receipt.locator(':scope > summary').press('Enter')
  const controls = receipt.locator('.co-controls')
  const open = async () => {
    if (!(await controls.evaluate((e) => e.hasAttribute('open'))))
      await controls.locator('summary').click()
  }
  const action = async (label: string, expected: string) => {
    await open()
    await click(label)
    if (label === 'Streitfall eröffnen') {
      await dialog.getByText('Streitwert netto', { exact: true }).waitFor()
      assert.match(await dialog.innerText(), /17,85\s*€/)
    }
    await accept(label)
    await state(expected)
  }
  const request = async (amount: string) => {
    await open()
    await click('Erstattung anfordern')
    const input = dialog.getByRole('textbox', { name: 'Erstattungsbetrag netto in EUR' })
    const confirm = dialog.getByRole('button', { name: 'Erstattung anfordern' })
    for (const invalid of ['0', '20,01', '1.001']) {
      await input.fill(invalid)
      assert.ok(await confirm.isDisabled())
    }
    if (amount === '0,01') await verifyLayout(page, 'mobile test refund')
    await input.fill(amount)
    await confirm.click()
    await state('Erstattung offen')
  }
  await page.setViewportSize({ width: 375, height: 830 })
  await request('0,01')
  await page.setViewportSize({ width: 1440, height: 940 })
  await available.filter({ hasText: /19,99\s*€/ }).waitFor()
  assert.match(await receipt.innerText(), /0,01\s*€/)
  await action('Erstattung ablehnen', 'Gutgeschrieben')
  await request('2.15')
  await action('Erstattung bestätigen', 'Teilweise erstattet')
  assert.match(await receipt.innerText(), /17,85\s*€/)
  await action('Streitfall eröffnen', 'Streitfall offen')
  await action('Als verloren markieren', 'Streitfall verloren')
  await action('Als gewonnen markieren', 'Streitfall gewonnen')
  await available.filter({ hasText: /17,85\s*€/ }).waitFor()
  await panel.locator('details > summary').filter({ hasText: 'Kontenabgleich' }).click()
  await panel.getByText('Anfangsbestand', { exact: true }).waitFor()
  assert.match(
    await panel.locator('.co-facts').first().innerText(),
    /Kaufguthaben\s*17,85\s*€\s*Anfangsbestand\s*0,00\s*€/,
  )
  await page.evaluate(() => window.scrollTo(0, 0))
  await p.screens('checkout-receipt')
  await request('17,85')
  await action('Erstattung bestätigen', 'Vollständig erstattet')
  assert.equal(await controls.count(), 0)
  // The oldest receipt remains accessible after another page of purchases.
  const { book, submit } = await account(site)
  const quote = (await book()).packs[0]
  assert.ok(quote)
  for (let i = 0; i < 25; i++)
    await submit({ action: 'create', requestId: randomUUID(), confirmed: true, pack: quote })
  await page.reload()
  await panel.getByText('1–25 von 26', { exact: true }).waitFor()
  await panel.getByRole('button', { name: 'Weiter' }).click()
  await panel.getByText('26–26 von 26', { exact: true }).waitFor()
  await state('Vollständig erstattet')
  await click('Sprache wechseln · EN')
  await state('Fully refunded')
  await click('Review top-up')
  await dialog.getByText('Review test payment', { exact: true }).waitFor()
  await accept('Cancel')
  await panel.getByText('1–25 of 27', { exact: true }).waitFor()
  const creates = commands.filter((x) => x.action === 'create')
  assert.equal(creates.length, 3)
  assert.notEqual(creates[0]?.requestId, creates[2]?.requestId)
  assert.equal(commands.filter((x) => x.action === 'pay').length, 1)
  assert.equal(page.url(), url)
  p.clean()
})

await test('a billing-only member pays their own pending test order, the owner manages refunds', async () => {
  await using p = await product(undefined, undefined, undefined, { simulatePayments: true })
  const { page, site } = p
  const { reader, org } = site.fixture
  const url = site.origin + '/#/org/guthaben?org=' + org
  await p.grant(reader.subject, {
    role: 'member',
    scope: 'none',
    level: 'read',
    billing: true,
    targets: [],
  })
  const browser = p.context.browser()
  assert.ok(browser)
  const member = await browser.newContext({ serviceWorkers: 'block' })
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => member.close())
  await member.route(
    (url) => url.origin !== site.origin && !['blob:', 'data:'].includes(url.protocol),
    (route) => route.abort('blockedbyclient'),
  )
  const login = await member.request.post(site.origin + '/api/v1/login', {
    headers: { origin: site.origin },
    data: { email: 'reader@demo.example', password: site.password },
  })
  assert.equal(login.status(), 200)
  const buyer = await member.newPage()
  buyer.setDefaultTimeout(9000)
  await buyer.goto(url)
  await buyer.getByRole('button', { name: 'Aufladung prüfen' }).click()
  await buyer.getByRole('dialog').getByRole('button', { name: 'Abbrechen' }).click()
  await buyer.reload()
  const order = buyer.locator('.co-receipt')
  await order.getByText('Bestätigung ausstehend').waitFor()
  await page.goto(url)
  const receipt = page.locator('.co-receipt')
  await receipt.locator('summary').click()
  assert.equal(await receipt.getByRole('button').count(), 0)
  await order.locator('summary').click()
  await order.getByRole('button', { name: 'Testzahlung prüfen' }).click()
  await buyer.getByRole('dialog').getByRole('button', { name: 'Testzahlung bestätigen' }).click()
  await order.locator('summary').getByText('Gutgeschrieben').waitFor()
  assert.equal(await order.locator('.co-controls').count(), 0)
  assert.doesNotMatch(await order.innerText(), /@|reader|garten\.example/i)
  await page.reload()
  await receipt.locator(':scope > summary').click()
  await receipt.locator('.co-controls summary').click()
  await p.click('Erstattung anfordern')
  await p.dialog.getByRole('textbox').fill('0,05')
  await p.accept('Erstattung anfordern')
  await receipt.locator('summary').getByText('Erstattung offen').waitFor()
  await buyer.reload()
  await order.locator('summary').getByText('Erstattung offen').waitFor()
  assert.equal(await order.locator('.co-controls').count(), 0)
  p.clean()
})
