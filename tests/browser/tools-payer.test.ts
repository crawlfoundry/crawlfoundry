import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { CheckOffer, CheckTerms } from '@crawlfoundry/contracts/domain-checks'
import { product } from './product.ts'

const locked = 'Du darfst hier noch nicht prüfen'

// The first website belongs to Agentur Süd, where the person may only read. Studio Nord lets
// them buy: the played supplier serves it alone. It plays an own supplier account, so nobody
// pays from a balance unless a test says so. No worker runs, so a check stays open.
async function two(resources: AsyncDisposableStack) {
  const p = resources.use(
    await product(undefined, undefined, undefined, { marketPurchases: { manual: true } }),
  )
  const { owner, org: buying } = p.site.fixture
  const [reading, customer] = [randomUUID(), randomUUID()]
  const db = new Client({ connectionString: p.site.urls.migrate })
  await db.connect()
  resources.defer(() => db.end())
  await db.query("INSERT INTO app.organization(id,name) VALUES($1,'Agentur Süd')", [reading])
  await db.query('INSERT INTO app.customer VALUES($1,$2)', [customer, reading])
  await db.query(
    "INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES($1,$2,$3,'sued.example')",
    [randomUUID(), reading, customer],
  )
  await db.query('INSERT INTO billing.wallet(organization_id) VALUES($1)', [reading])
  await db.query(
    "INSERT INTO app.membership(user_id,organization_id,role,scope,level) VALUES($1,$2,'member','all','read')",
    [owner.subject, reading],
  )
  const promote = () =>
    db.query("UPDATE app.membership SET level='edit' WHERE user_id=$1 AND organization_id=$2", [
      owner.subject,
      reading,
    ])
  // Whose conditions the open page asked for, in this order.
  const asked: string[] = []
  p.page.on('request', (req) => {
    if (req.isNavigationRequest()) asked.length = 0
    const team = /\/organizations\/([^/]+)\/checks\/terms$/.exec(new URL(req.url()).pathname)?.[1]
    if (team) asked.push(team)
  })
  const field = (label: 'Es zahlt' | 'Organisation') =>
    p.page.getByRole('main').getByRole('combobox', { name: label, exact: true })
  const chosen = (label: 'Es zahlt' | 'Organisation') =>
    field(label).locator('option:checked').textContent()
  const brand = p.page.getByRole('combobox', { name: 'Marke oder Website', exact: true })
  const price = async () => {
    await brand.fill('Nordlicht Studio')
    await p.page.locator('.dc-lead button[type=submit]').click()
    await p.dialog.getByRole('button', { name: /^Für höchstens .+ prüfen$/ }).waitFor()
  }
  return { ...p, reading, buying, promote, asked, field, chosen, brand, price }
}

await test('who may not buy for the first website starts with an organization where it works', async () => {
  await using resources = new AsyncDisposableStack()
  const p = await two(resources)
  const { site, page, dialog, visible, screens, asked, field, chosen, reading, buying } = p
  // The refusal of the first organization must not even flash up.
  await page.addInitScript((text) => {
    new MutationObserver(() => {
      if (document.body?.textContent?.includes(text)) document.documentElement.dataset.flashed = 'yes'
    }).observe(document, { childList: true, subtree: true, characterData: true })
  }, locked)
  await page.goto(site.origin + '/tools/check')
  await visible('Noch keine Marke geprüft')
  assert.equal(await chosen('Organisation'), 'Studio Nord')
  assert.equal(await page.locator('html').getAttribute('data-flashed'), null)
  assert.equal(asked[0], reading)
  assert.ok(asked.includes(buying))
  await screens('payer-chosen')

  // An own supplier account charges its operator, so no organization is named as the payer.
  await p.price()
  await dialog.getByText('Organisation', { exact: true }).waitFor()
  await dialog.getByText('Studio Nord', { exact: true }).waitFor()
  assert.equal(await page.getByText('Es zahlt', { exact: true }).count(), 0)
  assert.equal(await field('Es zahlt').count(), 0)
  await dialog.getByRole('button', { name: /^Für höchstens .+ prüfen$/ }).click()
  await page.waitForURL(/\/o\/studio-nord\/checks\/1$/)
  await visible('Nordlicht Studio wird geprüft')

  // Who may buy stays, even while no supplier is connected there, and nobody else is asked.
  await p.promote()
  await page.goto(site.origin + '/tools/check', { waitUntil: 'load' })
  await visible('Prüfungen sind hier noch nicht möglich')
  assert.equal(await chosen('Organisation'), 'Agentur Süd')
  assert.ok(asked.length > 0 && asked.every((team) => team === reading))
  p.clean()
})

await test('an organization the person named stays, even when it may not buy', async () => {
  await using resources = new AsyncDisposableStack()
  const p = await two(resources)
  const { site, page, visible, screens, asked, field, chosen, reading } = p
  await page.goto(site.origin + '/tools/check?org=agentur-sued')
  await visible(locked)
  assert.equal(await chosen('Organisation'), 'Agentur Süd')
  assert.ok(asked.length > 0 && asked.every((team) => team === reading))
  // The way out stands above the refusal.
  const [choice, refusal] = await Promise.all([
    field('Organisation').boundingBox(),
    page.getByText(locked, { exact: true }).boundingBox(),
  ])
  assert.ok(choice && refusal && choice.y + choice.height <= refusal.y)
  await screens('payer-locked')

  await field('Organisation').selectOption({ label: 'Studio Nord' })
  await visible('Noch keine Marke geprüft')
  assert.equal(await chosen('Organisation'), 'Studio Nord')
  await field('Organisation').selectOption({ label: 'Agentur Süd' })
  await visible(locked)
  assert.equal(await chosen('Organisation'), 'Agentur Süd')
  p.clean()
})

await test('a balance names the organization that pays from it', async () => {
  await using resources = new AsyncDisposableStack()
  const p = await two(resources)
  const { site, page, dialog, visible, field, chosen } = p
  // Only the way of paying is played. Everything else is the answer of the server.
  await page.route(/\/checks\/terms$/, async (route) => {
    const response = await route.fetch()
    const json = CheckTerms.parse(await response.json())
    await route.fulfill({ response, json: { ...json, payer: 'wallet', availableCents: 1000 } })
  })
  await page.route(/\/checks\/quote$/, async (route) => {
    const response = await route.fetch()
    const json = CheckOffer.parse(await response.json())
    assert.equal(json.state, 'offer')
    const quote = { ...json.quote, availableCents: 1000, affordable: true }
    await route.fulfill({ response, json: { ...json, payer: 'wallet', quote } })
  })
  await page.goto(site.origin + '/tools/check')
  await visible('Noch keine Marke geprüft')
  assert.equal(await chosen('Es zahlt'), 'Studio Nord')
  assert.equal(await field('Organisation').count(), 0)
  await p.price()
  await dialog.getByText('Es zahlt', { exact: true }).waitFor()
  await dialog.getByText('Studio Nord', { exact: true }).waitFor()
  await dialog.getByText('Guthaben von Studio Nord', { exact: true }).waitFor()
  await dialog.getByRole('button', { name: 'Abbrechen', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })
  assert.equal(await p.brand.inputValue(), 'Nordlicht Studio')
  p.clean()
})
