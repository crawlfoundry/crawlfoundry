import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { OAuthStart } from '@crawlfoundry/contracts/google'
import { ConnectResult } from '@crawlfoundry/contracts/sources'
import { featureClient, ok } from '../features.ts'
import { analyticsFixture } from '../tracking.ts'
import { googleFixture } from '../google.ts'
import { addClient } from './clients.ts'
import { product } from './product.ts'
import { periodLoads, periodPicker, periodsSettled } from './period.ts'
import { switchLanguage } from './language.ts'

await test('a website and its new client are added in one dialog, every client has a page and websites move between them', async () => {
  await using p = await product()
  const { site, page, dialog, accept, visible, screens } = p
  const { org } = site.fixture
  const main = page.getByRole('main')
  const list = page.locator('.db-registry')
  const button = (name: string) => main.getByRole('button', { name, exact: true })
  const client = (name: string) => list.locator('.db-client').filter({ hasText: name })
  const title = (name: string) => page.getByRole('heading', { name, level: 1, exact: true }).waitFor()
  const siteName = 'auftrag.example'
  const crawls: string[] = []
  page.on('request', (req) => {
    if (req.method() === 'POST' && /\/(imports|audits)$/.test(req.url())) crawls.push(req.url())
  })

  // The former list of websites is the dashboard now.
  await page.goto(site.origin + '/#/org?org=' + org)
  await title('Dashboard')
  await list.getByText('garten.example', { exact: true }).waitFor()
  await page.waitForURL((url) => url.pathname === '/' && !url.hash)
  assert.equal(await list.getByText('atelier.example').count(), 0)
  // Without a client nothing asks about clients.
  assert.equal(await button('Kunden').count(), 0)
  await button('Website hinzufügen').click()
  const domain = dialog.getByRole('textbox', { name: 'Adresse der Website' })
  await domain.fill('GARTEN.example')
  await visible('Diese Website gibt es schon')
  assert.equal(await dialog.getByRole('button', { name: 'Website hinzufügen' }).count(), 0)
  await domain.fill(siteName)
  await dialog.getByText('Bezahlt wird über die Organisation „Studio Nord“.').waitFor()
  await accept('Für einen Kunden?')
  const add = dialog.getByRole('button', { name: 'Website hinzufügen' })
  assert.ok(await add.isDisabled())
  await dialog.getByRole('textbox', { name: 'Name des Kunden' }).fill('Mülvox')
  await screens('customers-new-site')
  await add.click()
  await title('Site Audit')
  assert.match(new URL(page.url()).pathname, /\/w\/auftrag-example\/audit$/)
  // The first crawl waits for its own confirmation.
  assert.deepEqual(crawls, [])

  // The way back names the client.
  const trail = page.locator('.trail')
  await trail.getByRole('link', { name: 'Mülvox' }).click()
  await title('Mülvox')
  await trail.getByRole('link', { name: 'Dashboard' }).click()
  await client('Mülvox').getByText('1 Website').waitFor()
  await button('Kunde anlegen').click()
  await dialog.getByRole('textbox', { name: 'Kundenname' }).fill('Werkstatt')
  await accept('Kunde anlegen')
  await client('Werkstatt').getByText('Noch keine Website').waitFor()
  await screens('customers-dashboard')
  await button('Alle Websites').click()
  await page.waitForURL(/sites=all/)
  const row = list.locator('.db-row').filter({ hasText: siteName })
  await row.getByText('Mülvox').waitFor()
  assert.equal(await list.locator('.db-client').count(), 0)
  // A search finds the client and its websites.
  const field = list.getByLabel('Website oder Kunde suchen')
  await field.fill('mulvox')
  await client('Mülvox').waitFor()
  assert.equal(await client('Werkstatt').count(), 0)
  await field.fill('')
  await button('Kunden').click()
  await button('Kunden zuordnen').click()
  await dialog.getByRole('combobox', { name: 'Website', exact: true }).selectOption({
    label: 'radhaus.example',
  })
  await dialog.getByRole('combobox', { name: 'Kunde', exact: true }).selectOption({ label: 'Werkstatt' })
  await accept('Weiter')
  await visible('Der Zugriff auf diese Website kann sich ändern')
  await accept('Weiter')
  await accept('Kunden zuordnen')
  await client('Werkstatt').getByText('1 Website').waitFor()

  await client('Mülvox').getByRole('link', { name: 'Mülvox' }).first().click()
  await title('Mülvox')
  const address = new URL(page.url())
  assert.match(address.pathname, /^\/o\/studio-nord\/clients$/)
  const customerId = address.searchParams.get('client')
  assert.ok(customerId)
  await periodPicker(page).choose(7)
  await button('Karten').click()
  await main.locator('.cu-card').first().waitFor()
  assert.match(page.url(), /period=7/)
  await screens('customers-client')
  await button('Liste').click()
  await button('Umbenennen').click()
  await dialog.getByRole('textbox', { name: 'Kundenname' }).fill('Mülvox GmbH')
  await accept('Speichern')
  await title('Mülvox GmbH')
  await button('Website zuordnen').click()
  await dialog
    .getByRole('combobox', { name: 'Website', exact: true })
    .selectOption({ label: 'garten.example' })
  await accept('Weiter')
  await accept('Weiter')
  await accept('Website zuordnen')
  await main.locator('.cu-table').getByText('garten.example', { exact: true }).waitFor()

  await p.grant(site.fixture.editor.subject, {
    role: 'member',
    scope: 'customer',
    level: 'edit',
    billing: false,
    targets: [customerId],
  })
  await page.goto(page.url())
  await button('Details für ' + siteName).click()
  const destination = dialog.getByRole('combobox', { name: 'Neuer Kunde' })
  const preview = dialog.getByRole('region', { name: 'Zugriff nach der Änderung' })
  await button('Zuordnung ändern').click()
  await destination.selectOption({ label: 'Werkstatt' })
  await accept('Weiter')
  await visible('Der Zugriff auf diese Website kann sich ändern')
  await accept('Weiter')
  await preview.getByText('Verlieren Zugriff (1)').waitFor()
  await preview.getByText('Jana Wolf').waitFor()
  await screens('customers-move')
  await accept('Zuordnung ändern')
  await main.locator('.cu-table').getByText(siteName).waitFor({ state: 'detached' })

  // Former addresses of one client open its page.
  await page.goto(site.origin + '/#/org/kunden?org=' + org + '&filter=' + customerId)
  await title('Mülvox GmbH')
  await page.goto(site.origin + '/#/org/kunden?org=' + org)
  await title('Dashboard')
  await switchLanguage(page, 'EN')
  await list.getByText('Clients', { exact: true }).first().waitFor()
  await screens('customers-english')
  p.clean()
})

await test('one client or one website: both views, their counters and the search stay within the permission', async () => {
  await using p = await product()
  const { site, page, context } = p
  const { org, a, b, editor } = site.fixture
  const own = await addClient(page, site.origin, org, 'Gartenbau', [a])
  const hidden = await addClient(page, site.origin, org, 'Radhaus GmbH', [b])
  await p.grant(editor.subject, {
    role: 'member',
    scope: 'customer',
    level: 'edit',
    billing: false,
    targets: [own],
  })
  const main = page.getByRole('main')
  const list = page.locator('.db-registry')
  for (const profile of ['editor', 'reader']) {
    const session = await context.request.post(site.origin + '/api/v1/demo', {
      headers: { origin: site.origin },
      data: { profile },
    })
    assert.equal(session.status(), 200)
    for (const view of ['', '?sites=all']) {
      await page.goto(site.origin + '/' + view)
      await list.locator('.db-row').nth(1).waitFor()
      const text = await main.innerText()
      assert.match(text, /garten\.example|Gartenbau/, profile + view)
      assert.doesNotMatch(text, /radhaus/i, profile + view)
      assert.equal(await list.locator('.db-total').innerText(), '1 Website')
      // The search must not tell that another client exists.
      await list.getByRole('searchbox').or(list.locator('.field.search input')).first().fill('rad')
      await main.getByText('Keine Treffer', { exact: true }).waitFor()
      await list.getByRole('searchbox').or(list.locator('.field.search input')).first().fill('')
      for (const name of ['Website hinzufügen', 'Kunde anlegen', 'Kunden zuordnen'])
        assert.equal(await main.getByRole('button', { name }).count(), 0, name)
    }
    await page.goto(site.origin + '/o/studio-nord/clients?client=' + hidden)
    await main.getByText('Diesen Kunden gibt es nicht mehr oder du darfst ihn nicht sehen.').waitFor()
    assert.doesNotMatch(await page.locator('body').innerText(), /radhaus/i)
    // The former list of websites opens the only website this person may see.
    await page.goto(site.origin + '/#/org?org=' + org)
    await page.waitForURL((url) => url.pathname === '/o/studio-nord/w/garten-example')
    await page.getByRole('button', { name: 'Organisation und Website wechseln' }).first().click()
    const switcher = page.getByRole('dialog')
    await switcher.getByText('garten.example').first().waitFor()
    assert.doesNotMatch(await switcher.innerText(), /radhaus/i)
    assert.equal(await switcher.getByRole('button', { name: /Website hinzufügen/ }).count(), 0)
  }
  p.clean()
})

await test('organization metrics show saved windows at once and load a missing window once per connected source', async () => {
  const tracking = analyticsFixture()
  const google = googleFixture()
  await using p = await product({ ...tracking.providers, ...google.providers })
  const { page, site, screens } = p
  const client = await addClient(page, site.origin, site.fixture.org, 'Gartenbau', [
    site.fixture.a,
    site.fixture.b,
  ])
  const owner = await featureClient(site, 'owner')
  const connect = async (input: unknown) => {
    const result = ConnectResult.parse(
      await ok(await owner.call('sources/connect', { request: randomUUID(), input })),
    )
    assert.ok(result.ok && result.state.source)
    return result.state.source.id
  }
  await connect({ provider: 'tracking' })
  const start = OAuthStart.parse(
    await ok(await owner.call('google/begin', { provider: 'gsc', label: 'Search', shared: false })),
  )
  const state = new URL(start.url).searchParams.get('state')
  assert.ok(state)
  const auth = await owner.callback(new URLSearchParams({ state, code: 'fixture-gsc' }))
  assert.equal(auth.status, 303)
  const account = new URLSearchParams(auth.headers.get('location')?.split('?')[1]).get('google')
  const id = await connect({ login: { provider: 'gsc', account }, target: google.property })
  const calls = [tracking.calls.length, google.calls.length]
  const root = page.locator('.cu-root')
  const tabs = root.locator('.cu-tabs')
  const metrics = () => tabs.locator('.cu-values strong').allTextContents()
  const period = periodPicker(page)
  const loads = periodLoads(page)
  // The browser shares the day of the fixture's providers. On a later day the source
  // reports would be due for their own fetch.
  await page.clock.install({ time: google.providers.now?.() ?? Date.now() })
  await page.goto(site.origin + '/o/studio-nord/clients?client=' + client)
  const requests: string[] = []
  page.on('request', (req) => {
    const route = new URL(req.url()).pathname
    if (route.includes('/sources/')) requests.push(route)
  })
  await page.reload()
  await root.locator('.cu-table').getByText('1:15').waitFor()
  assert.deepEqual((await metrics()).slice(0, 4), ['1', '6', '19', '210'])
  assert.doesNotMatch(await root.innerText(), /Beispiele|alpenrad|atelier.example/)
  await tabs.getByRole('button', { name: /Search Console/ }).press('Enter')
  await root.locator('.cu-table').getByText('4,7').waitFor()
  // The stored month answers at once and without a request.
  assert.equal(requests.length, 0, requests.join('\n'))
  assert.deepEqual([tracking.calls.length, google.calls.length], calls)
  await period.choose(7)
  await page.waitForURL(/(?:zeit|period)=(?:%22)?7(?:%22)?(?:&|$)/)
  // No week is stored: the page loads it itself, once per connected free source of
  // the connected website and for no other website.
  await periodsSettled(page)
  const week = { site: site.fixture.a, span: 7 }
  assert.deepEqual(
    loads.sort((a, b) => a.feature.localeCompare(b.feature)),
    [
      { ...week, feature: 'googleSearch' },
      { ...week, feature: 'monitoring' },
    ],
  )
  assert.equal(await root.locator('.db-period').count(), 0)
  await period.choose(30)
  await root.locator('.cu-table').getByText('4,7').waitFor()
  await period.choose(7)
  await periodsSettled(page)
  await period.choose(30)
  await root.locator('.cu-table').getByText('4,7').waitFor()
  // The stored week is not loaded a second time.
  assert.equal(loads.length, 2)
  const loaded = [tracking.calls.length, google.calls.length]
  requests.length = 0
  await screens('customers-metrics')
  assert.deepEqual(
    requests.filter((route) => !route.endsWith('/sources/period')),
    [],
  )
  assert.deepEqual([tracking.calls.length, google.calls.length], loaded)
  await ok(await owner.call('sources/disconnect', { id, feature: 'googleSearch' }))
  await page.reload()
  await tabs.getByText('6', { exact: true }).waitFor()
  assert.deepEqual((await metrics()).slice(0, 4), ['1', '6', '–', '–'])
  assert.doesNotMatch(await root.innerText(), /Beispiele|alpenrad|4,7/)
  // Two days later the remaining source report ends before yesterday: it is fetched
  // once on its own. A fetch that brings no newer day is not asked for again.
  requests.length = 0
  await page.clock.setSystemTime((google.providers.now?.() ?? Date.now()) + 2 * 86400000)
  await page.reload()
  await root.locator('.cu-table').waitFor()
  const updates = () => requests.filter((route) => route.endsWith('/sources/update')).length
  for (let i = 0; i < 100 && updates() < 1; i++) await new Promise((r) => setTimeout(r, 100))
  assert.equal(updates(), 1)
  await new Promise((r) => setTimeout(r, 5000))
  assert.equal(updates(), 1)
  p.clean()
})
