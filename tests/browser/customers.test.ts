import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { OAuthStart } from '@crawlfoundry/contracts/google'
import { ConnectResult } from '@crawlfoundry/contracts/sources'
import { featureClient, ok } from '../features.ts'
import { analyticsFixture } from '../tracking.ts'
import { googleFixture } from '../google.ts'
import { product } from './product.ts'
import { periodLoads, periodPicker, periodsSettled } from './period.ts'

await test('organization websites, customer grouping and membership changes stay within the authorized view', async () => {
  await using p = await product()
  const { site, page, dialog, accept, click, visible, screens } = p
  const org = site.origin + '/#/org?org=' + site.fixture.org
  const customers = site.origin + '/#/org/kunden?org=' + site.fixture.org
  const root = page.locator('.cu-root')
  const customer = (name: string) =>
    root.locator('.cu-customer').filter({ has: page.getByRole('heading', { name: new RegExp(name) }) })
  const siteName = 'auftrag.example'
  const item = root.locator('.cu-item').filter({ hasText: siteName })
  const action = (name: string) => root.getByRole('button', { name, exact: true }).click()
  const name = dialog.getByRole('textbox', { name: 'Kundenname' })
  const assigned = async (label: string) =>
    customer(label).getByText(siteName, { exact: true }).waitFor()

  await page.goto(org)
  await root.getByText('garten.example', { exact: true }).waitFor()
  assert.equal(await root.getByText('atelier.example').count(), 0)
  await action('Beispiele ansehen')
  await root.getByText('Beispieldaten · Alpenrad').waitFor()
  await root.getByText('alpenrad.de', { exact: true }).waitFor()
  const summary = root.locator('.cu-tabs')
  assert.deepEqual((await summary.locator('.cu-values strong').allTextContents()).slice(0, 6), [
    '97.718',
    '281.274',
    '58.184',
    '1.716.394',
    '3,4 %',
    '19,1',
  ])
  assert.deepEqual(await summary.locator('.db-delta').allTextContents(), [
    '+0,8 %',
    '+2,6 %',
    '+5,3 %',
    '+0,6',
  ])
  assert.doesNotMatch(await root.innerText(), /garten.example|Website hinzufügen/)
  const group = root.getByRole('button', { name: /Alpenrad GmbH/ })
  await group.press('Enter')
  assert.equal(await group.getAttribute('aria-expanded'), 'false')
  assert.equal(await root.getByText('alpenrad.de', { exact: true }).count(), 0)
  await group.press('Space')
  const sort = root.getByRole('columnheader', { name: 'Besucher' })
  await sort.getByRole('button').press('Enter')
  assert.equal(await sort.getAttribute('aria-sort'), 'descending')
  const detail = root.getByRole('button', { name: 'Details für alpenrad.de', exact: true })
  await detail.press('Space')
  await root.locator('.cu-expanded').getByText('2:14', { exact: true }).waitFor()
  await screens('customers-preview')
  const siteHeader = root.getByRole('columnheader', { name: 'Website', exact: true })
  const width = await siteHeader.evaluate((el) => el.clientWidth)
  assert.ok(width >= 140, 'The mobile website column collapsed to ' + width + 'px')
  await action('Meine')
  assert.equal(await root.getByText('sommer-ebikes.de').count(), 0)
  await root.getByRole('button', { name: /Search Console/ }).press('Enter')
  await periodPicker(page).choose(7)
  await action('Karten')
  await root.locator('.cu-card').first().waitFor()
  await action('Zurück zu meinen Websites')
  await root.getByText('garten.example', { exact: true }).waitFor()
  assert.equal(await root.getByText('alpenrad.de', { exact: true }).count(), 0)
  await periodPicker(page).choose(7)
  await action('Karten')
  await root.locator('.cu-card').first().waitFor()
  assert.match(page.url(), /(?:zeit|period)=7/)
  assert.match(page.url(), /(?:ansicht|view)=karten/)
  await screens('customers-websites')
  await action('Website hinzufügen')
  const domain = dialog.getByRole('textbox', { name: 'Domain' })
  await domain.fill('GARTEN.example')
  await visible('Diese Website ist bereits in der Organisation.')
  assert.equal(await dialog.getByRole('button', { name: 'Website hinzufügen' }).isDisabled(), true)
  await domain.fill(siteName)
  await accept('Website hinzufügen')
  await root.getByText(siteName, { exact: true }).waitFor()
  await page.goto(customers)
  await item.waitFor()
  for (const label of ['Müller', 'Werkstatt']) {
    await action('Kunde anlegen')
    await name.fill(label)
    await accept('Kunde anlegen')
    await customer(label).waitFor()
  }
  await customer('Müller').getByRole('button', { name: 'Umbenennen' }).click()
  await name.fill('Müller GmbH')
  await accept('Speichern')
  const target = customer('Müller GmbH')
  await target.getByRole('button', { name: 'Website zuordnen' }).click()
  const select = dialog.getByRole('combobox', { name: 'Website', exact: true })
  const value = await select.locator('option').filter({ hasText: siteName }).getAttribute('value')
  assert.ok(value)
  await select.selectOption(value)
  await visible('Der Zugriff auf diese Website kann sich ändern')
  await accept('Website zuordnen')
  await assigned('Müller GmbH')
  await screens('customers-assignments')

  const field = root.getByRole('searchbox', { name: 'Kunde oder Website suchen' })
  await field.fill('muller')
  assert.equal(await customer('Werkstatt').count(), 0)
  await field.clear()
  const destination = dialog.getByRole('combobox', { name: 'Neue Zuordnung' })
  await item.getByRole('button', { name: 'Zuordnung ändern' }).click()
  const assignedId = await destination.inputValue()
  await accept('Abbrechen')
  await p.grant(site.fixture.editor.subject, {
    role: 'member',
    scope: 'customer',
    level: 'edit',
    billing: false,
    targets: [assignedId],
  })
  await page.reload()
  await assigned('Müller GmbH')
  const preview = dialog.getByRole('region', { name: 'Zugriff nach der Änderung' })
  const move = async () => {
    await item.getByRole('button', { name: 'Zuordnung ändern' }).click()
    await destination.selectOption({ label: 'Werkstatt' })
    await visible('Der Zugriff auf diese Website kann sich ändern')
    await preview.getByText('Verlieren Zugriff (1)').waitFor()
    await preview.getByText('Jana Wolf').waitFor()
    assert.equal(await preview.getByText('Eli Bach').count(), 0)
  }
  await move()
  await accept('Abbrechen')
  await assigned('Müller GmbH')
  await move()
  await screens('customers-move')
  await accept('Zuordnung ändern')
  await assigned('Werkstatt')
  await item.getByRole('button', { name: 'Zuordnung ändern' }).click()
  await destination.selectOption(assignedId)
  await preview.getByText('Erhalten Zugriff (1)').waitFor()
  await preview.getByText('Jana Wolf').waitFor()
  await destination.selectOption({ label: 'Werkstatt' })
  assert.equal(await preview.count(), 0)
  await accept('Abbrechen')
  assert.equal(await target.getByText(siteName).count(), 0)
  await page.reload()
  await assigned('Werkstatt')
  await item.getByRole('button', { name: 'Aufträge' }).click()
  // The job list opens for this website. The address names it by its readable path.
  await page.waitForURL((u) => u.pathname === '/jobs' && u.searchParams.has('ws'))
  const jobs = new URL(page.url()).searchParams
  assert.match(jobs.get('ws') ?? '', /^studio-nord\/[a-z0-9-]+$/)
  assert.equal(jobs.get('org'), 'studio-nord')
  assert.equal(await page.getByRole('combobox', { name: 'Website filtern' }).inputValue(), value)
  await page.goto(customers)
  await item.getByRole('button', { name: 'Zuordnung ändern' }).click()
  await destination.selectOption({ label: 'Ohne Kundenzuordnung' })
  await accept('Zuordnung aufheben')
  await assigned('Ohne Kundenzuordnung')
  await click('Sprache wechseln · EN')
  await root.getByRole('heading', { name: 'Customers and websites' }).waitFor()
  await screens('customers-english')
  const reader = await p.context.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'reader' },
  })
  assert.equal(reader.status(), 200)
  await page.goto(org)
  await page.reload()
  await root.getByText('garten.example', { exact: true }).waitFor()
  assert.equal(await root.getByText(siteName).count(), 0)
  assert.equal(await root.getByRole('button', { name: 'Website hinzufügen' }).count(), 0)
  await click('Sprache wechseln · EN')
  await page.getByRole('button', { name: 'Change language · DE', exact: true }).waitFor()
  assert.equal(await root.getByRole('button', { name: 'Add website' }).count(), 0)
  p.clean()
})

await test('organization metrics show saved windows at once and load a missing window once per connected source', async () => {
  const tracking = analyticsFixture()
  const google = googleFixture()
  await using p = await product({ ...tracking.providers, ...google.providers })
  const { page, site, screens } = p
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
  const requests: string[] = []
  page.on('request', (req) => {
    const route = new URL(req.url()).pathname
    if (route.includes('/sources/')) requests.push(route)
  })
  const root = page.locator('.cu-root')
  const tabs = root.locator('.cu-tabs')
  const metrics = () => tabs.locator('.cu-values strong').allTextContents()
  const period = periodPicker(page)
  const loads = periodLoads(page)
  // The browser shares the day of the fixture's providers. On a later day the source
  // reports would be due for their own fetch.
  await page.clock.install({ time: google.providers.now?.() ?? Date.now() })
  await page.goto(site.origin + '/#/org?org=' + site.fixture.org)
  await page.reload()
  await root.locator('.cu-table').getByText('1:15').waitFor()
  assert.deepEqual((await metrics()).slice(0, 4), ['1', '6', '19', '210'])
  assert.doesNotMatch(await root.innerText(), /Beispiele|alpenrad|atelier.example/)
  await tabs.getByRole('button', { name: /Search Console/ }).press('Enter')
  await root.locator('.cu-table').getByText('4,7').waitFor()
  // The stored month answers at once and without a request.
  assert.equal(requests.length, 0)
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
  await root.getByRole('button', { name: 'Filter', exact: true }).press('Space')
  const search = root.getByRole('searchbox')
  await search.fill('garten')
  await root.getByText('garten.example', { exact: true }).waitFor()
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
