import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { featureClient, ok } from '../features.ts'
import { verifyLayout, windowEverywhere } from './checks.ts'
import { addClient } from './clients.ts'
import { product } from './product.ts'
import { switchLanguage, switchTheme } from './language.ts'

await test('moving a website revokes a pending edit and an open report without changing a sibling site', async () => {
  await using app = await product()
  const { site, page, click, accept, dialog, screens } = app
  const { a, b, editor, reader, org } = site.fixture
  const customers = site.origin + '/#/org/kunden?org=' + org
  const settings = site.origin + '/#/einstellungen?site='
  const card = (name: string) =>
    page.locator('.db-client').filter({ has: page.getByText(name, { exact: true }) })
  for (const name of ['Gartenbau', 'Pflanzenmarkt']) await addClient(page, site.origin, org, name, [])
  await page.goto(customers)
  await card('Pflanzenmarkt').waitFor()
  const destination = dialog.getByRole('combobox', { name: 'Kunde', exact: true })
  let assigned = 0
  const assign = async (domain: string) => {
    await page.getByRole('main').getByRole('button', { name: 'Kunden zuordnen' }).click()
    // With one website left the dialog has chosen it already.
    await dialog.getByRole('combobox', { name: 'Website', exact: true }).selectOption({ label: domain })
    const [id] = await destination.selectOption({ label: 'Gartenbau' })
    assert.ok(id)
    await accept('Weiter')
    await accept('Weiter')
    await accept('Kunden zuordnen')
    assigned += 1
    await card('Gartenbau')
      .getByText(assigned === 1 ? '1 Website' : assigned + ' Websites', { exact: true })
      .waitFor()
    return id
  }
  const source = await assign('garten.example')
  assert.equal(await assign('radhaus.example'), source)
  const access = { role: 'member', scope: 'customer', billing: false } as const
  await app.grant(editor.subject, { ...access, targets: [source], level: 'manage' })
  await app.grant(reader.subject, { ...access, targets: [source], level: 'customer' })

  const owner = await featureClient(site, 'owner')
  const id = randomUUID()
  const title = 'Saisonbericht Gartenbau'
  await ok(
    await owner.call('documents/save', {
      id,
      title,
      maximumCents: 0,
      version: null,
      body: {
        kind: 'report',
        language: 'de',
        layout: 'ledger',
        period: { from: '2026-03-01', to: '2026-03-31' },
        intro: 'Die Saison hat begonnen.',
        sections: [
          {
            heading: 'Sichtbarkeit',
            text: 'Mehr Seiten gefunden.',
            date: '2026-03-31',
            source: 'Interne Notiz',
            metrics: [{ label: 'Seiten', value: '32' }],
          },
        ],
      },
    }),
  )
  const internal = site.origin + '/#/berichte?site=' + a + '&entry=' + id
  await page.goto(internal)
  await click('Für Kunden freigeben')
  await dialog.getByText(/Derzeit ist eine Person/).waitFor()
  await dialog.getByRole('checkbox').check()
  await accept('Diese Version freigeben')
  await app.visible('Für Kunden freigegeben')

  const errors: string[] = []
  async function session(profile: 'editor' | 'reader') {
    const browser = app.context.browser()
    assert.ok(browser)
    const context = await browser.newContext({ serviceWorkers: 'block' })
    await context.route(
      (url) => url.origin !== site.origin,
      (route) => route.abort('blockedbyclient'),
    )
    const login = await context.request.post(site.origin + '/api/v1/demo', {
      headers: { origin: site.origin },
      data: { profile },
    })
    assert.equal(login.status(), 200)
    const tab = await context.newPage()
    tab.on('pageerror', (error) => errors.push(error.message))
    tab.setDefaultTimeout(20_000)
    return tab
  }
  const customer = await session('reader')
  await customer.goto(site.origin + '/#/org/berichte?org=' + org)
  await customer.getByRole('button', { name: title, exact: true }).click()
  await customer.getByRole('article').getByText('Mehr Seiten gefunden.').waitFor()
  const share = customer.url()
  const manager = await session('editor')
  await manager.goto(settings + a)
  const form = manager.getByRole('form', { name: 'Name', exact: true })
  const field = form.getByLabel('Name')
  const edit = manager.getByRole('button', { name: 'Name ändern' })
  await edit.click()
  await field.fill('Ausstehende Änderung')
  assert.equal(await manager.getByRole('group', { name: 'Kunde', exact: true }).count(), 0)

  const move = async () => {
    await page.goto(customers)
    await card('Gartenbau').getByRole('link').first().click()
    await click('Details für garten.example')
    await click('Zuordnung ändern')
  }
  await move()
  const next = dialog.getByRole('combobox', { name: 'Neuer Kunde' })
  await next.selectOption({ label: 'Pflanzenmarkt' })
  const preview = dialog.getByRole('region', { name: 'Zugriff nach der Änderung' })
  await accept('Weiter')
  await dialog.getByText(/Die Website bleibt bei Studio Nord/).waitFor()
  await dialog.getByText(/Messwerte aus der Search Console in Arbeitspaketen/).waitFor()
  await windowEverywhere(page, 'Customer change, effects')
  await dialog.getByRole('button', { name: 'Nächste Seite' }).click()
  await dialog.getByText(/Offene Keyword-Angebote/).waitFor()
  await accept('Weiter')
  await preview.getByText('Verlieren Zugriff (1)').waitFor()
  await preview.getByText('Jana Wolf').waitFor()
  await preview.getByText('Kein Zugriff auf künftige Berichtsfreigaben (1)').waitFor()
  await preview.getByText('Eli Bach').waitFor()
  await screens('customers-revocation')
  await windowEverywhere(page, 'Customer change, access')
  // Zoomed in there is no room for all of it, but both buttons can be reached.
  await page.evaluate(() => {
    document.documentElement.style.zoom = '2'
  })
  await verifyLayout(page, 'Customer change at 200% zoom')
  for (const name of ['Zurück', 'Zuordnung ändern']) {
    const button = dialog.getByRole('button', { name })
    await button.scrollIntoViewIfNeeded()
    const reached = await button.evaluate((node) => {
      const { left, right, top, bottom } = node.getBoundingClientRect()
      return node.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2))
    })
    assert.ok(reached, name)
  }
  await page.evaluate(() => {
    document.documentElement.style.zoom = ''
  })

  // Keep the original POST in flight. Its access revision and target must not
  // migrate to the manager's remaining website when the assignment changes.
  const endpoint = site.origin + '/api/v1/workspaces/' + a + '/settings'
  const writes: string[] = []
  const resume = Promise.withResolvers<void>()
  const status = Promise.withResolvers<number>()
  manager.on('request', (req) => {
    if (req.method() === 'POST' && req.url().endsWith('/settings')) writes.push(req.url())
  })
  await manager.route(endpoint, async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    await resume.promise
    try {
      const response = await route.fetch({ maxRedirects: 0 })
      status.resolve(response.status())
      await route.fulfill({ response })
    } catch (error) {
      status.reject(error)
    }
  })
  try {
    await Promise.all([
      manager.waitForRequest((req) => req.url() === endpoint && req.method() === 'POST'),
      form.getByRole('button', { name: 'Speichern' }).click(),
    ])
    await accept('Zuordnung ändern')
    await dialog.waitFor({ state: 'hidden' })
    await page.goto(customers)
    await card('Pflanzenmarkt').getByText('1 Website', { exact: true }).waitFor()
  } finally {
    resume.resolve()
  }
  assert.equal(await status.promise, 404)
  await manager.getByText('Dieses Ziel ist nicht verfügbar', { exact: true }).waitFor({ timeout: 23000 })
  const unavailable = customer.getByText(
    /Dieser Bericht ist für dich nicht mehr verfügbar|Für dich sind noch keine Berichte freigegeben/,
  )
  await unavailable.waitFor({ timeout: 23000 })
  assert.equal(await field.count(), 0)
  assert.doesNotMatch(await manager.locator('body').innerText(), /garten\.example|Ausstehende Änderung/)
  assert.equal(await customer.getByRole('article').count(), 0)
  assert.doesNotMatch(
    await customer.getByRole('main').innerText(),
    /Saisonbericht Gartenbau|Mehr Seiten/,
  )
  await manager.reload()
  await manager.getByText('Dieses Ziel ist nicht verfügbar', { exact: true }).waitFor()
  await manager.goto(settings + b)
  await edit.click()
  assert.equal(await field.inputValue(), 'radhaus.example')
  assert.deepEqual(writes, [endpoint])

  // Restoring the customer group restores membership scope, never a report release.
  await page.goto(settings + a)
  await switchTheme(page, 'dark')
  await switchLanguage(page, 'EN')
  const client = page.getByRole('form', { name: 'Client', exact: true })
  await click('Change Client')
  await client.getByRole('combobox', { name: 'Client' }).selectOption(source)
  await client.getByText('Gain access (1)').waitFor()
  await client.getByText(/Search Console measurements in work packages/).waitFor()
  await client.getByText('Can view reports shared after the change (1)').click()
  await client.getByText('Eli Bach').waitFor()
  await screens('customers-restored')
  await client.getByRole('button', { name: 'Save' }).click()
  await client.waitFor({ state: 'detached' })
  await customer.goto(share)
  await unavailable.waitFor()
  assert.equal(await customer.getByRole('article').count(), 0)
  await manager.goto(settings + a)
  await edit.click()
  assert.equal(await field.inputValue(), 'garten.example')
  assert.deepEqual(writes, [endpoint])
  await page.goto(internal)
  await page.getByRole('button', { name: 'Share with clients' }).waitFor()
  assert.deepEqual(errors, [])
  app.clean()
})
