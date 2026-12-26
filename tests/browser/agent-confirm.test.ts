import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { BrowserContext, Page, Route } from 'playwright'
import { ConnectRequest } from '@crawlfoundry/contracts/agent/connections'
import { looks, program, still } from './agents.ts'
import { product } from './product.ts'

const local = 'http://127.0.0.1:43123/return'
const parts = ['.va-two', '.va-origin', '.va-sentence', '.choice-table', '.va-rows', '.va-sum', '.va-go']
const long = 'gartenbau-und-landschaftspflege-lindner-soehne-hamburg.example'

// The request of the server with more websites, clients and organizations around it.
async function answers(context: BrowserContext, change: (request: ConnectRequest) => ConnectRequest) {
  await context.unroute('**/api/v1/oauth/connect/preview')
  await context.route('**/api/v1/oauth/connect/preview', async (route) => {
    const answer = await route.fetch()
    await route.fulfill({
      response: answer,
      json: change(ConnectRequest.parse(await answer.json())),
    })
  })
}
const domains = (request: ConnectRequest, change: (list: string[]) => string[]) => ({
  ...request,
  organizations: request.organizations.map((organization) => ({
    ...organization,
    customers: organization.customers.map((customer, i) =>
      i
        ? customer
        : {
            ...customer,
            name: 'Gartenbau Lindner',
            sites: change(customer.sites.map((s) => s.domain)).map((domain, n) => ({
              ...(customer.sites[n] ?? { ...customer.sites[0]!, id: randomUUID() }),
              domain,
            })),
          },
    ),
  })) as ConnectRequest['organizations'],
})
const slot = (page: Page, name: string) => page.locator('.va-sentence').getByRole('combobox', { name })

await test('no choice moves the page that confirms a program', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, context } = p
  await answers(context, (request) => domains(request, ([first = '']) => [first, long, 'a.example']))
  const { page } = await program(site.origin, 'Claude Code', local).open(context)
  await page.locator('.va-two').waitFor()
  await looks(page, 'confirm')
  // Three websites and no hint where the person started: the sentence asks for one.
  await page.getByRole('button', { name: 'Erst Website wählen' }).waitFor()
  await slot(page, 'Website').selectOption({ index: 1 })
  for (const width of [1440, 1024, 390]) {
    await page.setViewportSize({ width, height: 900 })
    const room = await still(page, parts)
    const at = async (what: string) => {
      await room.check(`${what} at ${width}`)
      const out = await page
        .locator('.va-sentence > p')
        .evaluateAll((lines) =>
          lines.filter((p) => p.scrollWidth > p.clientWidth).map((p) => p.textContent),
        )
      assert.deepEqual(out, [], `${what} at ${width} stays inside its column`)
    }
    // In the sentence.
    for (const level of ['view', 'work', 'buy']) {
      await slot(page, 'Stufe').selectOption(level)
      await at('level ' + level)
    }
    for (const amount of ['0', '1000', '5000', 'own', '2000']) {
      await slot(page, 'Budget in 30 Tagen').selectOption(amount)
      await at('amount ' + amount)
    }
    await slot(page, 'Budget in 30 Tagen').selectOption('own')
    const own = page.getByRole('textbox', { name: 'Euro in 30 Tagen' })
    for (const [text, button] of [
      ['75', /^Verbinden und bis 75\s€ in 30 Tagen erlauben$/],
      ['', /^Erst Betrag eingeben$/],
      ['1250', /^Verbinden und bis 1\.250\s€ in 30 Tagen erlauben$/],
    ] as const) {
      await own.fill(text)
      await page.getByRole('button', { name: button }).waitFor()
      await at('own amount ' + text)
    }
    // Enter in the amount never agrees to anything.
    await own.press('Enter')
    assert.equal(await page.locator('.va-two').count(), 1)
    // In the table.
    for (const name of ['Ansehen', 'Mitarbeiten', 'Mitarbeiten und einkaufen']) {
      await page.getByRole('radio', { name, exact: true }).check({ force: true })
      await at('column ' + name)
    }
    assert.equal(await slot(page, 'Stufe').inputValue(), 'buy')
    await page.locator('.choice-table tbody tr').nth(2).locator('td').first().click()
    assert.equal(await slot(page, 'Stufe').inputValue(), 'view')
    await page.getByRole('radio', { name: 'Mitarbeiten und einkaufen' }).check({ force: true })
    // Other and more websites.
    const websites = await slot(page, 'Website')
      .locator('option')
      .evaluateAll((all) => all.map((o) => (o as HTMLOptionElement).value))
    for (const value of [...websites, websites[1]!]) {
      await slot(page, 'Website').selectOption(value)
      await at('website ' + value)
    }
    if (width === 1440) await looks(page, 'confirm-long')
    await page.setViewportSize({ width, height: 900 })
    await page.getByRole('button', { name: /^Genauer einstellen/ }).click()
    const fine = page.getByRole('dialog')
    const window = await still(page, ['dialog[open]'])
    if (width > 500)
      for (const section of ['Weitere Websites', 'Löschen erlauben', 'Beträge und Laufzeit', 'Ende']) {
        await fine.getByRole('button', { name: new RegExp('^' + section) }).click()
        await window.check(section)
      }
    if (width === 1440) await looks(page, 'confirm-fine-end', 'dialog[open]')
    await page.setViewportSize({ width, height: 900 })
    if (width > 500) await fine.getByRole('button', { name: /^Weitere Websites/ }).click()
    const more = fine.locator('[type="checkbox"]:not(:checked)').filter({ visible: true })
    while (await more.count()) await more.first().check()
    if (width > 500) await fine.getByRole('button', { name: /^Bereiche/ }).click()
    for (const area of ['Berichte', 'Content'])
      await fine.getByRole('group', { name: area }).getByRole('button', { name: 'Aus' }).click()
    await fine.getByRole('button', { name: 'Übernehmen' }).click()
    await page
      .getByText(/ und 2 weitere/)
      .first()
      .waitFor()
    await page.getByText('2 Änderungen').waitFor()
    await at('all websites, two areas off')
    if (width === 1440) await looks(page, 'confirm-all')
    await page.setViewportSize({ width, height: 900 })
    await page.getByRole('button', { name: 'Zurücksetzen' }).click()
    await slot(page, 'Website').selectOption(websites[0]!)
    await at('reset')
  }
})

await test('every kind of request is confirmed on a page of the same size', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, context } = p
  const open = async (name: string, address: string, picture: string, choose = true) => {
    const { page } = await program(site.origin, name, address).open(context)
    await page.locator('.va-two').waitFor()
    if (choose) await slot(page, 'Website').selectOption({ index: 1 })
    await looks(page, picture)
    const sizes: number[][] = []
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 })
      const { first } = await still(page, ['.va-two', '.va-sentence', '.va-go'])
      sizes.push(Object.values(first).flatMap(([, , w = 0, h = 0]) => [w, h]))
    }
    // One person has only a few open requests at a time.
    const decline = async () => {
      await page.getByRole('button', { name: 'Abbrechen', exact: true }).click()
      await page.waitForURL((url) => url.origin !== site.origin)
    }
    return { page, sizes, decline }
  }
  // An own account asks its administrator for one more line, see program-consent.test.ts.
  const allowed = async (route: Route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...((await response.json()) as object), consent: null } })
  }
  await context.route('**/purchase-payer', allowed)
  const usual = await open('Claude Code', local, 'confirm-computer')
  await usual.page.getByText(/Verbinde es nur, wenn du das gerade selbst gestartet hast/).waitFor()

  // Known and unknown addresses. Both start with the same level and budget.
  const claude = await open('Claude', 'https://claude.ai/api/mcp/auth_callback', 'confirm-known')
  await claude.page.getByText('Nach deiner Antwort geht es zurück zu claude.ai.').waitFor()
  await claude.page.getByText(/der Anbieter Anthropic/).waitFor()
  assert.deepEqual(claude.sizes, usual.sizes)
  await claude.decline()
  const strange = await open('Claude', 'https://agent-hub.example/cb', 'confirm-unknown')
  await strange.page
    .getByRole('alert')
    .getByText(/führt aber zu agent-hub\.example/)
    .waitFor()
  assert.equal(await slot(strange.page, 'Stufe').inputValue(), 'buy')
  await strange.page.getByRole('button', { name: /^Verbinden und bis 20\s€/ }).waitFor()
  assert.deepEqual(strange.sizes, usual.sizes)
  await strange.decline()

  await context.unroute('**/purchase-payer', allowed)

  // Purchases are locked: the level says so and cannot be chosen.
  await context.route('**/purchase-payer', (route) => route.abort())
  const locked = await open('Claude Code', local, 'confirm-locked')
  await locked.page.getByText(/Einkäufe für Agenten sind nicht freigeschaltet/).waitFor()
  assert.ok(await locked.page.getByRole('radio', { name: 'Mitarbeiten und einkaufen' }).isDisabled())
  assert.equal(await locked.page.getByRole('combobox', { name: 'Budget in 30 Tagen' }).count(), 0)
  assert.ok(await locked.page.getByRole('button', { name: 'Verbinden', exact: true }).isEnabled())
  assert.deepEqual(locked.sizes, usual.sizes)
  await locked.decline()
  await context.unroute('**/purchase-payer')

  // Who pays changes words, not the size.
  for (const [payer, words] of [
    ['wallet', /Guthaben von Studio Nord: 48,20\s€/],
    ['connect', /Connect-Guthaben: 48,20\s€/],
  ] as const) {
    await context.route('**/purchase-payer', async (route) => {
      await route.fulfill({
        response: await route.fetch(),
        json: { payer, payerName: 'Studio Nord', availableCents: 4820, consent: null },
      })
    })
    const paid = await open('Claude Code', local, 'confirm-' + payer)
    await paid.page.getByText(words).waitFor()
    assert.deepEqual(paid.sizes, usual.sizes)
    await paid.decline()
    await context.unroute('**/purchase-payer')
  }

  // Nobody chose a website yet: the sentence asks and nothing can be confirmed.
  await answers(context, (request) => domains(request, ([first = '']) => [first, long]))
  const asks = await open('Claude Code', local, 'confirm-no-site', false)
  const go = asks.page.getByRole('button', { name: 'Erst Website wählen' })
  assert.ok(await go.isDisabled())
  const room = await still(asks.page, parts)
  await slot(asks.page, 'Website').selectOption({ index: 2 })
  await asks.page.getByRole('button', { name: /^Verbinden und bis/ }).waitFor()
  await room.check('the first website is chosen')
  p.clean()
})

await test('the page that confirms reads as well in English and in the dark', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { page } = await program(p.site.origin, 'Codex', local).open(p.context)
  await page.getByRole('button', { name: 'Sprache wechseln · EN' }).click()
  await page.getByRole('button', { name: 'Dark theme' }).click()
  await page.getByRole('heading', { name: 'Connect Codex to Crawl Foundry' }).waitFor()
  await looks(page, 'confirm-en-dark')
  await page.getByRole('button', { name: /^Fine-tune/ }).click()
  await looks(page, 'confirm-fine-en-dark', 'dialog[open]')
})
