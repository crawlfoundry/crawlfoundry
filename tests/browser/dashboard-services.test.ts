import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { registerSite, startAudit } from '@crawlfoundry/core'
import { WebsiteStates } from '@crawlfoundry/contracts/orders'
import { standard } from '../setup.ts'
import { product } from './product.ts'

await test('the services show one real figure per website, name what is missing and lead to the jobs', async () => {
  await using p = await product()
  const { page, site, visible, screens } = p
  const { owner, org, a, b } = site.fixture
  for (const domain of ['atelier.example', 'baeckerei.example', 'zimmerei.example'])
    await registerSite(site.db, owner, a, { domain, organizationId: org, confirmed: true })
  await startAudit(site.db, owner, a, randomUUID(), standard)
  // The measurements of a finished crawl on top of what the server answers for these websites.
  const health = new Map([
    [a, [82, 79]],
    [b, [54, 61]],
  ])
  const calls: string[] = []
  page.on('request', (request) => {
    if (
      new URL(page.url()).pathname === '/services' &&
      /\/organizations\/[^/]+\/audits$/.test(new URL(request.url()).pathname)
    )
      calls.push('audits')
  })
  let from: string | null = null
  let broken = false
  await page.route('**/api/v1/dashboard/states?*', async (route) => {
    if (broken) return route.abort()
    const response = await route.fetch()
    // The page asks again on its own when a job started in between.
    if (!response.ok()) return route.fulfill({ response })
    const answer = WebsiteStates.parse(await response.json())
    calls.push('states')
    const query = new URL(route.request().url()).searchParams
    from = query.get('from')
    assert.equal(query.get('currentAgents'), 'yes')
    assert.equal(answer.items?.length, 5)
    for (const row of answer.items ?? []) {
      const [value, previous] = health.get(row.workspaceId) ?? []
      if (row.workspaceId === b) {
        row.services.rankings = { value: 0, previous: null, asOf: 1 }
        row.services.content = { missing: 'failed' }
        row.services.backlinks = { value: 4, previous: null, asOf: 1, partial: true }
      }
      if (value !== undefined) row.services.audit = { value, previous: previous ?? null, asOf: 1 }
    }
    const failed = {
      organizationId: org,
      workspaceId: b,
      service: 'rankings',
      state: 'failed',
      count: 1,
    }
    await route.fulfill({ response, json: { ...answer, states: [...answer.states, failed] } })
  })
  const main = page.getByRole('main')
  const table = main.locator('.db-services')
  const row = (domain: string) => table.getByRole('row').filter({ hasText: domain })
  const domains = () => table.locator('tbody .site-link bdi').allInnerTexts()
  const filter = main.getByRole('group', { name: 'Websites nach Aufträgen filtern' })
  const choose = (name: RegExp) => filter.getByRole('button', { name }).click()
  const open = async () => {
    calls.length = 0
    await page.reload()
    await page.getByRole('button', { name: 'Dienste', exact: true }).click()
    await row('garten.example').getByText('wartet').waitFor()
    await row('garten.example').getByText('82', { exact: true }).waitFor()
  }
  // The first visit catches up with the job that started behind the page.
  await open()
  await open()
  // Five websites cost as many calls as one.
  assert.deepEqual(calls.toSorted(), ['states'])
  const missing = row('atelier.example').getByRole('link', { name: /Noch nicht gemessen/ })
  assert.equal(await missing.innerText(), '–')
  await row('garten.example')
    .getByRole('link', { name: /Berichte.*0 fertig/ })
    .waitFor()
  assert.equal(await row('garten.example').getByText('0', { exact: true }).count(), 1)
  const unmeasured = row('garten.example').getByRole('link', { name: /Rankings.*Noch kein Wert/ })
  await unmeasured.waitFor()
  assert.equal(await unmeasured.innerText(), '–')
  const zero = table.getByRole('link', { name: /Rankings.*0 in den Top 10/ })
  await zero.waitFor()
  assert.equal(await zero.innerText(), '0')
  await table.getByRole('link', { name: /4 Domains.*Nur teilweise geliefert/ }).waitFor()
  await table.getByRole('link', { name: /Fehlgeschlagen.*Öffne den Auftrag/ }).waitFor()
  await screens('dashboard-services')

  await table.getByRole('button', { name: /Site Audit/ }).click()
  assert.equal((await domains())[4], 'zimmerei.example')
  const ordered = (await domains()).slice(0, 2)
  await table.getByRole('button', { name: /Site Audit/ }).click()
  // Websites without a measurement stay last in both directions.
  assert.deepEqual((await domains()).slice(0, 2), ordered.toReversed())

  await choose(/Braucht dich/)
  await page.waitForURL(/status=attention/)
  assert.equal((await domains()).length, 1)
  await choose(/In Arbeit/)
  assert.deepEqual(await domains(), ['garten.example'])
  await choose(/Alle/)
  assert.equal((await domains()).length, 5)

  await row('garten.example').getByRole('button', { name: 'wartet' }).click()
  await visible('1 Auftrag')
  await page.waitForURL(
    ({ searchParams }) =>
      searchParams.get('family') === 'audit' && searchParams.get('state') === 'queued',
  )
  assert.ok(from)
  assert.equal(new URL(page.url()).searchParams.get('since'), from)
  const status = main.getByRole('combobox', { name: 'Status', exact: true })
  assert.equal(await status.locator('option:checked').innerText(), 'Wartet')
  // Another choice in the list takes the place of what the table asked for.
  await status.selectOption('')
  await page.waitForURL((url) => !url.href.includes('state=queued'))

  broken = true
  await page.goto(site.origin + '/')
  await page.getByRole('button', { name: 'Dienste', exact: true }).click()
  await main.locator('.db-registry').getByRole('button', { name: 'Erneut versuchen' }).waitFor()
  assert.equal(await table.count(), 0)
  broken = false
  await main.locator('.db-registry').getByRole('button', { name: 'Erneut versuchen' }).click()
  await row('garten.example').getByText('82', { exact: true }).waitFor()

  await page.setViewportSize({ width: 390, height: 844 })
  const service = main.getByRole('combobox', { name: 'Dienst', exact: true })
  assert.equal(await row('garten.example').getByText('82', { exact: true }).isVisible(), true)
  await service.selectOption('rankings')
  await row('garten.example').getByText('82', { exact: true }).waitFor({ state: 'hidden' })
  p.clean()
})
