import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BrowserContext, Page, Route } from 'playwright'
import { ConnectRequest } from '@crawlfoundry/contracts/agent/connections'
import { fits, looks, manySites, program, still } from './agents.ts'
import { product } from './product.ts'
import { switchLanguage } from './language.ts'

const local = 'http://127.0.0.1:43123/return'
const parts = [
  ...['.va-two', '.va-origin', '.va-pick', '.va-budget', '.va-left .va-rows'],
  ...['.va-words', '.va-right .va-may', '.va-sum', '.va-go'],
]
const long = 'gartenbau-und-landschaftspflege-wiesen-betrieb-hamburg.example'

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
// The switches and fields of the page. A window on top of it has its own.
const form = (page: Page) => page.locator('.va-left')
const press = (page: Page, group: string | RegExp, name: string | RegExp) =>
  form(page).getByRole('group', { name: group }).getByRole('button', { name }).click()
const budget = 'Budget in 30 Tagen'
const reach = (page: Page) => page.getByRole('dialog', { name: /^Wo arbeitet / })
async function aim(page: Page, change: (window: ReturnType<typeof reach>) => Promise<void>) {
  await form(page)
    .getByRole('button', { name: /^Reichweite/ })
    .click()
  await change(reach(page))
  await reach(page).getByRole('button', { name: 'Übernehmen' }).click()
  await reach(page).waitFor({ state: 'hidden' })
}

await test('no choice moves the page that confirms a program', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, context } = p
  await using many = await manySites(p)
  await many.add(many.customers.garden, long)
  const { page } = await program(site.origin, 'Claude Code', local).open(context)
  await page.locator('.va-two').waitFor()
  await looks(page, 'confirm')
  for (const width of [1440, 1024, 390]) {
    await page.setViewportSize({ width, height: 900 })
    const room = await still(page, parts)
    const at = async (what: string) => {
      await room.check(`${what} at ${String(width)}`)
      const out = await page.locator('.va-left *, .va-right *').evaluateAll((all) =>
        all
          .filter((e) => {
            const { display, clipPath, visibility } = getComputedStyle(e)
            // A clipped name is only read aloud, a hidden one exists for nobody.
            return (
              e.scrollWidth > e.clientWidth + 1 &&
              display !== 'inline' &&
              clipPath === 'none' &&
              visibility === 'visible'
            )
          })
          .map((e) => e.getAttribute('class') ?? `${e.tagName}: ${e.textContent}`),
      )
      assert.deepEqual(out, [], `${what} at ${String(width)} stays inside its column`)
    }
    for (const name of ['Nur lesen', 'Lesen und schreiben']) {
      await press(page, /^Was darf/, name)
      await at(name)
    }
    for (const amount of [/^Fragen$/, /^10\s€$/, /^50\s€$/, /^20\s€$/]) {
      await press(page, budget, amount)
      await at(amount.source)
    }
    const own = page.getByRole('textbox', { name: 'Euro in 30 Tagen' })
    for (const [text, button] of [
      ['75', /^Erlauben, bis 75\s€ in 30 Tagen$/],
      ['', /^Erst Betrag eingeben$/],
      ['1250', /^Erlauben, bis 1\.250\s€ in 30 Tagen$/],
    ] as const) {
      await own.fill(text)
      await page.getByRole('button', { name: button }).waitFor()
      await at('own amount ' + text)
    }
    // Where it works, in every length.
    await aim(page, async (window) => {
      await window.getByRole('radio', { name: /^Nur ausgewählte/ }).check()
      await window.getByRole('switch', { name: 'gartenbau.example' }).click()
    })
    await page.getByText('Alle Daten bei gartenbau.example (Ganzer Kunde) lesen').waitFor()
    await at('one client')
    await aim(page, async (window) => {
      await window.getByRole('switch', { name: 'studio-nord.example' }).click()
    })
    await at('a client and a website')
    await aim(page, async (window) => {
      await window.getByRole('radio', { name: /^Überall/ }).check()
      await window
        .getByRole('button', { name: /^gartenbau\.example/ })
        .first()
        .click()
      await window.getByRole('switch', { name: long }).click()
    })
    await page.getByText(new RegExp(`^Alle Daten überall außer ${long} lesen$`)).waitFor()
    await at('everywhere but one')
    if (width === 1440) await looks(page, 'confirm-long')
    await page.setViewportSize({ width, height: 900 })
    await aim(page, async (window) => {
      await window
        .getByRole('button', { name: /^gartenbau\.example/ })
        .first()
        .click()
      await window.getByRole('switch', { name: long }).click()
    })
    await page.getByRole('button', { name: /^Genauer einstellen/ }).click()
    const fine = page.getByRole('dialog', { name: 'Genauer einstellen' })
    const window = await still(page, ['dialog[open]'])
    const choose = async (value: string, name: string) => {
      if (width > 500) await fine.getByRole('button', { name, exact: true }).click()
      else await fine.getByRole('combobox', { name: 'Genauer einstellen' }).selectOption(value)
      await window.check(`${name} at ${String(width)}`)
    }
    for (const [value, name] of [
      ['measure', 'Messen'],
      ['trash', 'Löschen erlauben'],
      ['money', 'Beträge und Laufzeit'],
      ['end', 'Ende der Verbindung'],
    ] as const)
      await choose(value, name)
    if (width === 1440) await looks(page, 'confirm-fine-end', 'dialog[open]')
    await page.setViewportSize({ width, height: 900 })
    await choose('work', 'Arbeiten')
    for (const area of ['Berichte', 'Content'])
      await fine.getByRole('group', { name: area }).getByRole('button', { name: 'Aus' }).click()
    await fine.getByRole('button', { name: 'Übernehmen' }).click()
    await page.getByText('2 Änderungen').waitFor()
    await page.getByText('Alle Daten überall lesen, ohne Content und Berichte').waitFor()
    await at('two areas off')
    await page.setViewportSize({ width, height: 900 })
    await page.getByRole('button', { name: 'Zurücksetzen' }).click()
    await press(page, budget, /^20\s€$/)
    await at('reset')
  }
  assert.equal((await many.db.query('SELECT 1 FROM app.grant_mandate')).rowCount, 0)
})

await test('every kind of request is confirmed on a page of the same size', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, context } = p
  const open = async (name: string, address: string, picture: string) => {
    const { page } = await program(site.origin, name, address).open(context)
    await page.locator('.va-two').waitFor()
    await looks(page, picture)
    const sizes: number[][] = []
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 })
      const { first } = await still(page, ['.va-two', '.va-left', '.va-go'])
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

  // Known and unknown addresses. Nothing is chosen for a program nobody knows.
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
  assert.ok(await strange.page.getByRole('button', { name: 'Erst Website wählen' }).isDisabled())
  const pressed = (name: string) =>
    form(strange.page).getByRole('button', { name, exact: true }).getAttribute('aria-pressed')
  assert.equal(await pressed('Nur lesen'), 'true')
  assert.deepEqual(strange.sizes, usual.sizes)
  const start = await still(strange.page, parts)
  await aim(strange.page, async (window) => {
    await window.getByRole('radio', { name: /^Überall/ }).check()
  })
  await strange.page.getByRole('button', { name: 'Erlauben', exact: true }).waitFor()
  await start.check('the first website is chosen')
  await strange.decline()

  await context.unroute('**/purchase-payer', allowed)

  // Purchases are locked: the level says so and cannot be chosen.
  await context.route('**/purchase-payer', (route) => route.abort())
  const locked = await open('Claude Code', local, 'confirm-locked')
  await locked.page
    .locator('.va-words')
    .getByText(/Einkäufe für Agenten sind nicht freigeschaltet/)
    .waitFor()
  await locked.page.getByText('Es wird nichts gekauft').waitFor()
  assert.ok(
    await form(locked.page)
      .getByRole('button', { name: /^20\s€$/ })
      .isDisabled(),
  )
  assert.ok(await locked.page.getByRole('button', { name: 'Erlauben', exact: true }).isEnabled())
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

  // Somebody of two organizations says first for which one. Who pays depends on it.
  await answers(context, (request) => ({
    ...request,
    organizations: [
      ...request.organizations,
      {
        organizationId: site.fixture.foreignOrg,
        name: 'Atelier West',
        customers: [
          {
            customerId: site.fixture.customerC,
            name: 'Galerie am Hafen',
            sites: [{ id: site.fixture.c, domain: 'atelier.example', displayName: null }],
          },
        ],
      },
    ],
  }))
  await context.route('**/purchase-payer', async (route) => {
    const { org, foreignOrg } = site.fixture
    await route.fulfill({
      response: await route.fetch({ url: route.request().url().replace(foreignOrg, org) }),
      json: { payer: 'wallet', payerName: 'Atelier West', availableCents: 900, consent: null },
    })
  })
  const asks = await open('Claude Code', local, 'confirm-two-teams')
  assert.ok(await asks.page.getByRole('button', { name: 'Erst Organisation wählen' }).isDisabled())
  assert.ok(await asks.page.getByRole('button', { name: /^Reichweite/ }).isDisabled())
  const room = await still(asks.page, parts)
  await asks.page.getByRole('combobox', { name: 'Organisation' }).selectOption({ label: 'Atelier West' })
  await asks.page.getByRole('button', { name: /^Erlauben, bis 20\s€/ }).waitFor()
  await room.check('the organization is chosen')
  await asks.page.getByRole('button', { name: /^Reichweite/ }).click()
  await reach(asks.page).getByText('Galerie am Hafen').first().waitFor()
  await fits(asks.page, 'the reach of a small organization')
  p.clean()
})

await test('the page that confirms reads as well in English and in the dark', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { page } = await program(p.site.origin, 'Codex', local).open(p.context)
  await switchLanguage(page, 'EN')
  // This page has no account menu, its colours follow the device.
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.locator('html[data-theme=dark]').waitFor()
  await page.getByRole('heading', { name: 'Connect Codex to Crawl Foundry' }).waitFor()
  await looks(page, 'confirm-en-dark')
  await page.getByRole('button', { name: /^Reach/ }).click()
  await looks(page, 'confirm-reach-en-dark', 'dialog[open]')
  await page.getByRole('button', { name: 'Apply' }).click()
  await page.getByRole('button', { name: /^Fine-tune/ }).click()
  await looks(page, 'confirm-fine-en-dark', 'dialog[open]')
})

await test('websites that changed meanwhile are shown before anything is allowed', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, context } = p
  await using many = await manySites(p)
  const asked = await program(site.origin, 'Claude Code', local).open(context)
  const { page } = asked
  const allow = page.getByRole('button', { name: /^Erlauben, bis 20\s€ in 30 Tagen$/ })
  await allow.waitFor()
  // A budget counts for the websites somebody saw. This one came later.
  await many.add(many.customers.cafe, 'eisdiele.example')
  await allow.click()
  await page.getByText('Inzwischen hat sich etwas geändert').waitFor()
  assert.equal((await many.db.query('SELECT 1 FROM app.grant_mandate')).rowCount, 0)
  await page.getByRole('button', { name: /^Reichweite/ }).click()
  await reach(page).getByText('10 von 10 Websites an').waitFor()
  await reach(page).getByRole('button', { name: 'Übernehmen' }).click()
  await looks(page, 'confirm-changed')
  await allow.click()
  assert.ok((await asked.answered()).get('code'))
  const { rows } = await many.db.query<{ count: number }>(
    'SELECT cardinality(sites) AS count FROM app.grant_mandate',
  )
  assert.deepEqual(rows, [{ count: 10 }])
  p.clean()
})
