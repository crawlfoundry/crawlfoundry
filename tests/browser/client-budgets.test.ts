import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Permission } from '@crawlfoundry/contracts/organization'
import { exampleRates } from '../keyword-orders.ts'
import { accessibility, windowEverywhere } from './checks.ts'
import { budgets, everywhere, signIn } from './client-budgets-fixture.ts'
import { product } from './product.ts'

const next = /pausieren bis zum 1\. \S+/

await test('an admin sets, changes, caps, undoes and lifts a budget of a client and its website in place', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  await using resources = new AsyncDisposableStack()
  const { site, page } = p
  const { customerA, a } = site.fixture
  const money = await budgets(site, resources)
  const main = page.getByRole('main')
  const whole = main.locator('.bu-whole')
  const tile = main.locator('.cu-tab').filter({ hasText: 'Budget' })
  const field = (name: string) => main.getByRole('textbox', { name, exact: true })
  const button = (name: string | RegExp) =>
    main.getByRole('button', { name, exact: true }).filter({ visible: true })
  const says = (text: string | RegExp) => main.getByText(text).filter({ visible: true }).waitFor()
  await money.spend()

  // Nothing is set: the tile knows the month, the page asks one question.
  await page.goto(site.origin + '/o/studio-nord/clients?client=' + customerA)
  await tile.getByText('Noch keins').waitFor()
  await tile.getByText(/^0,80\s€$/).waitFor()
  await tile.getByText(/^1,00\s€$/).waitFor()
  assert.equal(await tile.getByText('Frei').count(), 0)
  await tile.click()
  await page.waitForURL(/tab=budget/)
  await says('Wie viel darf Gartenbau Linde im Monat kosten?')
  await everywhere(page, 'budget-leer')
  await button(/^25\s€$/).click()
  await whole.getByText(/^25,00\s€$/).waitFor()
  await tile.getByText(/^23,20\s€$/).waitFor()
  await whole.getByText(/^Danach pausieren Käufe bis zum 1\. /).waitFor()
  await everywhere(page, 'budget-gesetzt')
  await accessibility(page)

  // The line opens in place, says what it would do and stays shut for what cannot be.
  await button('Budget ändern').click()
  const save = button('Speichern')
  assert.ok(await save.isDisabled())
  await field('Monatsbudget').fill('0,50')
  await says(/^1,00\s€ sind gerade reserviert/)
  assert.ok(await save.isDisabled())
  await field('Monatsbudget').fill('zwanzig')
  await says('Gib einen Betrag in Euro ein.')
  await field('Obergrenze').fill('15')
  await field('Monatsbudget').fill('20')
  await says(/^Das liegt über der Obergrenze von 15,00\s€/)
  assert.ok(await save.isDisabled())
  await field('Obergrenze').fill('40')
  await says(/schon 1,80\s€|1,80\s€/)
  await everywhere(page, 'budget-bearbeiten')
  await save.click()
  await whole.getByText(/^20,00\s€$/).waitFor()
  assert.ok(await button('Budget ändern').evaluate((node) => node === document.activeElement))
  await page.getByText(/^Budget: 20,00\s€ im Monat\.$/).waitFor()
  await page.getByRole('button', { name: 'Rückgängig' }).click()
  await whole.getByText(/^25,00\s€$/).waitFor()
  await button('Budget ändern').click()
  assert.equal(await field('Obergrenze').inputValue(), '')
  await page.keyboard.press('Escape')
  await field('Monatsbudget').waitFor({ state: 'detached' })

  // The website never gets more than its client. Enter saves, an empty field lifts.
  const site1 = 'Monatsbudget für garten.example'
  const row = main.locator('.bu-sites tbody tr').first()
  await row.getByText('wie Kunde').waitFor()
  await button('Budget für garten.example ändern').click()
  await field(site1).fill('30')
  await says(/^Höchstens 25,00\s€, so viel hat der ganze Kunde/)
  await field(site1).fill('10')
  await everywhere(page, 'budget-zeile')
  await field(site1).press('Enter')
  await row.getByText(/^10,00\s€$/).waitFor()
  await row.getByText(/^8,20\s€$/).waitFor()
  await button('Budget für garten.example ändern').click()
  await field(site1).fill('1,80')
  await says(/^Damit ist das Budget sofort aufgebraucht\. Käufe pausieren bis zum 1\. /)
  await field(site1).press('Enter')
  await row
    .getByText(/^1,80\s€$/)
    .first()
    .waitFor()
  await everywhere(page, 'budget-website-leer')

  // The same budget stands in the settings of the website.
  await page.goto(site.origin + '/#/einstellungen?site=' + a)
  const setting = main
    .locator('.ss-row, li, div')
    .filter({ hasText: /^Monatsbudget/ })
    .last()
  await setting.waitFor()
  await main.getByText(next).waitFor()
  await everywhere(page, 'budget-einstellungen')
  await button('Monatsbudget ändern').click()
  await field('Monatsbudget').fill('')
  await everywhere(page, 'budget-einstellungen-offen')
  await button('Speichern').click()
  await main.getByText('Wie Kunde').waitFor()

  // Used up: purchases rest until the month ends, everything free goes on, and nothing resumes it.
  await money.client(180)
  await page.goto(site.origin + '/o/studio-nord/clients?client=' + customerA + '&tab=budget')
  await whole.getByText(/^Käufe und Zeitpläne pausieren bis zum 1\. /).waitFor()
  await whole.getByText('Kostenloses läuft weiter.').waitFor()
  assert.equal(await button(/Fortsetzen/).count(), 0)
  await everywhere(page, 'budget-aufgebraucht')

  // Somebody else is faster: nothing is overwritten and the new amount is named.
  await button('Budget ändern').click()
  await field('Monatsbudget').fill('60')
  await money.client(3000)
  await button('Speichern').click()
  await main
    .getByRole('alert')
    .getByText(/gerade geändert, jetzt 30,00\s€/)
    .filter({ visible: true })
    .waitFor()
  assert.equal(await field('Monatsbudget').inputValue(), '60')
  await button('Speichern').click()
  await whole.getByText(/^60,00\s€$/).waitFor()
  await button('Budget ändern').click()
  await field('Monatsbudget').fill('')
  await button('Speichern').click()
  await tile.getByText('Noch keins').waitFor()
  p.clean()
})

await test('switching organizations keeps client and website remainders separate', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  await using resources = new AsyncDisposableStack()
  const { site, page } = p
  const { customerA, customerC, owner, foreignOrg } = site.fixture
  const money = await budgets(site, resources)
  await money.db.query(
    `INSERT INTO app.membership(user_id,organization_id,role,scope,level,billing)
     VALUES($1,$2,'admin','all','manage',true)`,
    [owner.subject, foreignOrg],
  )
  await money.db.query("UPDATE app.customer SET name='Westgarten' WHERE id=$1", [customerC])
  await money.client(2500)
  await money.website(1000)
  await money.spend()

  const main = page.getByRole('main')
  const tile = main.locator('.cu-tab').filter({ hasText: 'Budget' })
  const sites = main.locator('.bu-sites')
  const north = async () => {
    await tile.getByText(/^23,20\s€$/).waitFor()
    await sites.getByText(/^8,20\s€$/).waitFor()
    assert.equal(await sites.getByText('atelier.example').count(), 0)
  }
  async function switchTo(from: string, to: string, client: string, id: string) {
    await page.locator('.top .avatar').click()
    const menu = page.locator('.account-menu')
    await menu.getByRole('menuitem', { name: from }).click()
    await menu.getByRole('menuitemradio', { name: to }).click()
    await main.locator('.db-client').getByRole('link', { name: client }).first().click()
    await page.waitForURL((url) => url.searchParams.get('client') === id)
    await tile.click()
    await page.waitForURL(/tab=budget/)
  }
  await page.goto(site.origin + '/o/studio-nord/clients?client=' + customerA + '&tab=budget')
  await north()
  await switchTo('Studio Nord', 'Atelier West', 'Westgarten', customerC)
  await tile.getByText('Noch keins').waitFor()
  await main.getByRole('button', { name: /^25\s€$/ }).click()
  await tile.getByText(/^25,00\s€$/).waitFor()
  await sites.getByText('atelier.example').first().waitFor()
  assert.doesNotMatch(await main.innerText(), /garten\.example|23,20\s€|8,20\s€/)
  await switchTo('Atelier West', 'Studio Nord', 'Gartenbau Linde', customerA)
  await north()
  p.clean()
})

await test('whoever manages the client changes its budget up to the ceiling, others read it or see nothing', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  await using resources = new AsyncDisposableStack()
  const { site, page } = p
  const { customerA, editor } = site.fixture
  const money = await budgets(site, resources)
  await money.client(2500)
  const main = page.getByRole('main')
  const whole = main.locator('.bu-whole')
  const tile = main.locator('.cu-tab').filter({ hasText: 'Budget' })
  const address = site.origin + '/o/studio-nord/clients?client=' + customerA + '&tab=budget'
  const field = main.getByRole('textbox', { name: 'Monatsbudget', exact: true })
  const button = (name: string) =>
    main.getByRole('button', { name, exact: true }).filter({ visible: true })
  async function as(permission: Omit<Permission, 'role' | 'targets'> & { scope: 'customer' | 'all' }) {
    await signIn(page, site.origin, 'owner')
    await p.grant(editor.subject, {
      ...permission,
      role: 'member',
      targets: permission.scope === 'customer' ? [customerA] : [],
    })
    await signIn(page, site.origin, 'editor')
    await page.goto(address)
    await main.locator('.cu-tab').first().waitFor()
  }

  // Without a ceiling the amount of the admin is where the manager starts.
  await as({ scope: 'customer', level: 'manage', billing: false })
  await whole.getByText('im Monat, von einem Admin festgelegt').waitFor()
  await button('Budget ändern').click()
  assert.equal(await main.getByLabel('Obergrenze').count(), 0)
  await field.fill('40')
  await button('Speichern').click()
  await whole.getByText(/^40,00\s€$/).waitFor()
  assert.equal(await main.getByText('von einem Admin festgelegt').count(), 0)

  // With one, nothing above it and no way around it.
  await money.ceiling('customer', 3000)
  await page.goto(address)
  await whole.getByText(/^30,00\s€$/).waitFor()
  await button('Budget ändern').click()
  await field.fill('31')
  await main
    .getByText(/^Höchstens 30,00\s€, von einem Admin festgelegt\.$/)
    .filter({ visible: true })
    .waitFor()
  assert.ok(await button('Speichern').isDisabled())
  await everywhere(page, 'budget-obergrenze')
  await field.fill('')
  assert.ok(await button('Speichern').isDisabled())

  // Whoever only reads sees the figures and who can change them.
  await as({ scope: 'all', level: 'read', billing: true })
  await whole.getByText('Nur ansehen').waitFor()
  assert.equal(await button('Budget ändern').count(), 0)
  await everywhere(page, 'budget-nur-ansehen')
  await accessibility(page)

  // Everybody else keeps the three tiles they had.
  await as({ scope: 'customer', level: 'edit', billing: false })
  assert.equal(await tile.count(), 0)
  assert.equal(await main.locator('.cu-tab').count(), 3)
  assert.equal(await whole.count(), 0)
  p.clean()
})

await test('a site manager needs a current delegation and cannot edit the ceiling', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  await using resources = new AsyncDisposableStack()
  const { site, page, dialog } = p
  const { a, editor } = site.fixture
  const money = await budgets(site, resources)
  await money.ceiling('workspace', 1500)
  await p.grant(editor.subject, {
    role: 'member',
    level: 'manage',
    scope: 'site',
    targets: [a],
    billing: false,
  })
  async function permission(action: string, receipt: string) {
    await page.goto(site.origin + '/o/studio-nord/team')
    await p.click('Aktionen für Jana Wolf')
    await page.getByRole('menuitem', { name: 'Website-Budgets' }).click()
    const select = dialog.getByRole('combobox')
    await select.waitFor()
    assert.deepEqual(await select.locator('option').allTextContents(), ['garten.example'])
    await p.accept(action)
    await p.visible(receipt)
  }
  const settings = async () => {
    await signIn(page, site.origin, 'editor')
    const loaded = page.waitForResponse((response) => response.url().endsWith('/budgets'))
    await page.goto(site.origin + '/o/studio-nord/w/garten-example/settings')
    assert.equal((await loaded).status(), 200)
    await page.getByRole('group', { name: 'Name', exact: true }).waitFor()
  }
  const edit = page.getByRole('button', { name: 'Monatsbudget ändern' })
  await permission('Ändern erlauben', 'Ändern des Budgets erlaubt.')
  await settings()
  await edit.click()
  const form = page.getByRole('form', { name: 'Monatsbudget' })
  const save = form.getByRole('button', { name: 'Speichern' })
  assert.equal(await form.getByLabel('Obergrenze').count(), 0)
  await form.getByRole('textbox').fill('16')
  await form.getByText(/^Höchstens 15,00\s€, von einem Admin festgelegt/).waitFor()
  assert.ok(await save.isDisabled())
  await form.getByRole('textbox').fill('12')
  await save.click()
  await page
    .getByRole('group', { name: 'Monatsbudget' })
    .getByText(/^12,00\s€/)
    .first()
    .waitFor()
  await signIn(page, site.origin, 'owner')
  await permission('Erlaubnis entziehen', 'Erlaubnis entzogen.')
  await settings()
  await page.getByRole('group', { name: 'Monatsbudget' }).waitFor({ state: 'detached' })
  assert.equal(await edit.count(), 0)
  p.clean()
})

async function shop() {
  const p = await product({ keywordRates: exampleRates() }, undefined, undefined, { open: false })
  const { site, page, dialog } = p
  const orders: string[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/keywords/orders'))
      orders.push(request.url())
  })
  return {
    ...p,
    [Symbol.asyncDispose]: () => p[Symbol.asyncDispose](),
    orders,
    box: dialog.locator('.bu-short'),
    buy: dialog.getByRole('button', { name: 'Testabruf bestätigen' }),
    raise: dialog.getByRole('button', { name: 'Anheben', exact: true }),
    amount: dialog.getByLabel('Neues Budget'),
    async ask() {
      // How many rows a page has follows the height of the window, unless the address says it.
      await page.goto(site.origin + '/#/datenbank?kbSize=25&site=' + site.fixture.a)
      await page.getByText('hochbeet 12').first().waitFor()
      await page.getByRole('checkbox', { name: 'Seite auswählen' }).check()
      await page.getByRole('region', { name: 'Auswahl' }).getByText('12 ausgewählt').first().waitFor()
      await page.getByRole('button', { name: 'Daten abrufen', exact: true }).first().click()
      await dialog.getByRole('button', { name: 'Preis prüfen' }).click()
      await dialog.locator('.kd-order').waitFor()
    },
  }
}

await test('a purchase raises the budget it lacks in its own window, and buying stays a second click', async () => {
  await using p = await shop()
  await using resources = new AsyncDisposableStack()
  const { site, page, dialog, orders, box, buy, raise, amount } = p
  const money = await budgets(site, resources)
  await money.keywords(12)
  await money.website(8)
  await p.ask()

  // Twelve keywords cost 0.11 EUR. The window says what is missing and suggests whole euros.
  await box.getByText(/^Im Budget dieser Website fehlen 0,03\s€$/).waitFor()
  await box.getByText(/^Noch 0,08\s€ frei bis zum 1\. /).waitFor()
  assert.equal(await amount.inputValue(), '1')
  assert.ok(await buy.isDisabled())
  await windowEverywhere(page, 'kauf-anheben')
  await accessibility(page)
  // On a phone the field shares its line with the button and still shows the whole amount.
  const size = page.viewportSize()!
  await page.setViewportSize({ width: 390, height: 844 })
  await amount.fill('250,50')
  const room = await amount.evaluate((field) => ({
    width: field.getBoundingClientRect().width,
    hidden: field.scrollWidth - field.clientWidth,
  }))
  assert.ok(room.width >= 72 && room.hidden <= 0, JSON.stringify(room))
  await page.setViewportSize(size)
  await amount.fill('0,05')
  await box.getByText(/^Mindestens 0,11\s€/).waitFor()
  assert.ok(await raise.isDisabled())

  // The smaller purchase is a choice of its own with its own price, and there is a way back.
  await dialog.getByRole('button', { name: 'Nur 8', exact: true }).click()
  await box.getByText('8 von 12 passen ins Budget').waitFor()
  await dialog
    .locator('.kd-order')
    .getByText(/^0,08\s€$/)
    .first()
    .waitFor()
  await buy.click({ trial: true })
  await windowEverywhere(page, 'kauf-weniger')
  await dialog.getByRole('button', { name: 'Doch alle 12' }).click()
  await box.getByText(/fehlen 0,03\s€$/).waitFor()

  // Somebody else changed the budget a moment ago. Nothing is overwritten without a second look.
  await money.website(9)
  await amount.fill('2')
  await raise.click()
  await box.getByText(/^Noch nicht geändert\. Jemand hat es gerade auf 0,09\s€ gesetzt\.$/).waitFor()
  assert.deepEqual(orders, [])

  // Enter raises and never buys.
  await amount.fill('2')
  await amount.press('Enter')
  await box.getByText('Das Budget reicht jetzt').waitFor()
  await box.getByText(/^2,00\s€ im Monat für diese Website\. Frei nach dem Kauf: 1,89\s€\.$/).waitFor()
  await windowEverywhere(page, 'kauf-reicht')
  assert.deepEqual(orders, [])

  // The amount is saved, so leaving needs no question. Coming back starts without the notice.
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  await p.ask()
  assert.equal(await box.count(), 0)
  await buy.click()
  await dialog.getByText('Eingereiht', { exact: true }).waitFor()
  assert.equal(orders.length, 1)
  p.clean()
})

await test('without the right to raise a budget the window names who has it and offers only what fits', async () => {
  await using p = await shop()
  await using resources = new AsyncDisposableStack()
  const { site, page, dialog, orders, box, buy, raise } = p
  const { a, customerA, editor } = site.fixture
  const money = await budgets(site, resources)
  await money.keywords(12)
  await money.website(8)
  await signIn(page, site.origin, 'editor')
  await p.ask()
  await box.getByText(/^Im Budget dieser Website fehlen 0,03\s€$/).waitFor()
  await box
    .getByText('Anheben können Admins und wer das Budget dieser Website verwalten darf.')
    .waitFor()
  assert.equal(await raise.count(), 0)
  assert.ok(await buy.isDisabled())
  await windowEverywhere(page, 'kauf-ohne-recht')
  await dialog.getByRole('button', { name: 'Nur 8', exact: true }).click()
  await box.getByText('8 von 12 passen ins Budget').waitFor()
  assert.deepEqual(orders, [])
  await buy.click()
  await dialog.getByText('Eingereiht', { exact: true }).waitFor()
  assert.equal(orders.length, 1)

  // The manager of the client reaches the ceiling and learns who can go further.
  await signIn(page, site.origin, 'owner')
  await money.website(null)
  await money.client(8)
  await money.ceiling('customer', 10)
  const manager = { role: 'member', level: 'manage', billing: false } as const
  await p.grant(editor.subject, { ...manager, scope: 'customer', targets: [customerA] })
  await signIn(page, site.origin, 'editor')
  await p.ask()
  await box
    .getByText(/^Höchstens 0,10\s€, von einem Admin festgelegt\. Mehr können nur Admins freigeben\.$/)
    .waitFor()
  assert.equal(await raise.count(), 0)
  await windowEverywhere(page, 'kauf-obergrenze')

  // Whoever may not see what is left reads why, never a zero, and no guess at what would fit.
  await signIn(page, site.origin, 'owner')
  await p.grant(editor.subject, { ...manager, level: 'edit', scope: 'site', targets: [a] })
  await signIn(page, site.origin, 'editor')
  await p.ask()
  await box.getByText('Das Budget dieses Kunden reicht nicht').waitFor()
  await box
    .getByText('Wie viel noch frei ist, sehen nur Personen mit Zugriff auf die Finanzen.')
    .waitFor()
  assert.doesNotMatch(await dialog.innerText(), /0,00\s€/)
  assert.equal(await dialog.getByRole('button', { name: /^Nur \d/ }).count(), 0)
  await windowEverywhere(page, 'kauf-verborgen')
  assert.equal(orders.length, 1)
  p.clean()
})
