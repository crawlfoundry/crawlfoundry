import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { ConnectResult, Behavior } from '@crawlfoundry/contracts/sources'
import { product } from './product.ts'
import { featureClient, ok } from '../features.ts'
import { analyticsFixture } from '../tracking.ts'

await test('the organization lists only authorized sites and receives a single live revision for simultaneous first page views', async () => {
  const { providers, calls } = analyticsFixture()
  await using p = await product(providers)
  const { site, page, click, screens, visible } = p
  const owner = await featureClient(site, 'owner')
  const { a, b, c } = site.fixture
  const result = ConnectResult.parse(
    await ok(
      await owner.call('sources/connect', { request: randomUUID(), input: { provider: 'tracking' } }),
    ),
  )
  assert.ok(result.ok && result.state.source && result.state.install)
  const { id, label: host } = result.state.source
  const { proof } = result.state.install
  const snapshot = await owner.dashboard()
  const main = snapshot.sites.find((s) => s.workspaceId === a)
  const other = snapshot.sites.find((s) => s.workspaceId === b)
  assert.ok(main && other)
  const inventory =
    site.origin + '/#/org/einstellungen?s=connections&org=' + main.organizationId + '&site=' + a
  const before = calls.length
  await page.goto(inventory)
  await visible('Wartet auf den ersten Seitenaufruf')
  const list = page.locator('.org-sources')
  const rows = list.locator('tbody tr')
  assert.equal(await rows.count(), 2)
  assert.ok(!JSON.stringify(await list.innerHTML()).includes(c))
  await list.getByRole('combobox').selectOption('b')
  await list.getByText(other.domain, { exact: true }).waitFor()
  assert.equal(await rows.count(), 1)
  await list.getByRole('searchbox').fill(host)
  await visible('Keine Treffer')
  await click('Filter löschen')
  await list.getByRole('combobox').selectOption('review')
  await list.getByText(host, { exact: true }).waitFor()
  assert.equal(await rows.count(), 1)
  await screens('organization-tracking-waiting')
  assert.equal(calls.length, before)
  await list.getByRole('combobox').selectOption('')
  const visit = () =>
    fetch(site.origin + '/api/website-analytics/api/send', {
      method: 'POST',
      headers: {
        origin: 'https://' + host,
        'content-type': 'application/json',
        'x-umami-website-id': id,
        'x-umami-hostname': host,
      },
      body: JSON.stringify({
        type: 'event',
        payload: { website: id, hostname: host, url: '/garden', proof },
      }),
    })
  const updates = page.waitForResponse(
    (r) => r.url().endsWith('/api/v1/dashboard') && r.status() === 200,
  )
  const replies = await Promise.all([visit(), visit(), visit()])
  for (const reply of replies) assert.deepEqual(await ok(reply), { cache: 'example' })
  await updates
  await list.getByText(/Tracking-Signal ·/).waitFor()
  assert.equal(await list.getByText('Wartet auf den ersten Seitenaufruf').count(), 0)
  const after = await owner.dashboard()
  assert.equal(after.sites.find((s) => s.workspaceId === a)?.revision, main.revision + 1)
  assert.equal(after.sites.find((s) => s.workspaceId === b)?.revision, other.revision)
  const report = Behavior.parse(await ok(await owner.call('sources/behavior', { id, page: null })))
  assert.equal(report.summaries?.find((r) => r.path === '/garden')?.views, 3)
  const received = calls.length
  await click('Stand neu laden')
  await visible('Stand neu geladen')
  assert.equal(calls.length, received)
  await screens('organization-tracking-received')
  await click('Sprache wechseln · EN')
  await click('Dark theme')
  await visible('Connections by website')
  await screens('organization-tracking-en')
  await list.getByRole('link', { name: 'Manage connections for ' + host }).click()
  // The connections of exactly this website, addressed by its readable slug.
  await page.waitForURL((u) => u.pathname.endsWith('/settings/connections'))
  assert.match(
    new URL(page.url()).pathname,
    new RegExp('^/o/[^/]+/w/' + host.replaceAll('.', '-') + '/settings/connections$'),
  )
  await visible('Organization connections')
  p.clean()
})

await test('dashboard and connections refresh selected sources only, preserve partial results and stop cleanly', async () => {
  const { providers, state, calls } = analyticsFixture()
  await using handles = new AsyncDisposableStack()
  const p = handles.use(await product(providers))
  const { site, page, click, screens, dialog, visible, accept } = p
  const owner = await featureClient(site, 'owner')
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  handles.defer(() => pg.end())
  for (const id of [site.fixture.a, site.fixture.b]) {
    const linked = ConnectResult.parse(
      await ok(
        await owner.call(
          'sources/connect',
          { request: randomUUID(), input: { provider: 'tracking' } },
          id,
        ),
      ),
    )
    assert.ok(linked.ok && linked.state.source?.snapshot)
  }
  const age = async () => pg.query('UPDATE data.measurement_source SET attempted_at=1')
  await age()
  const before = calls.length
  const posted: string[] = []
  const path = '**/sources/update'
  await page.route(path, async (route) => {
    posted.push(route.request().url())
    state.down = posted.length === 1
    try {
      await route.fulfill({ response: await route.fetch() })
    } finally {
      state.down = false
    }
  })
  await page.reload()
  await click('Messwerte abrufen')
  assert.equal(await dialog.getByRole('checkbox').count(), 2)
  assert.equal(await dialog.getByRole('checkbox', { checked: true }).count(), 0)
  await accept('Alle auswählen')
  assert.equal(calls.length, before)
  await screens('dashboard-report-choice')
  await accept('2 Berichte abrufen')
  await visible('1 aktualisiert · 0 zurückgestellt · 1 fehlgeschlagen')
  assert.equal(new Set(posted).size, 2)
  assert.ok(calls.length > before)
  await screens('dashboard-report-results')
  await page.keyboard.press('Escape')
  await page.unroute(path)
  const reports = (await owner.dashboard()).sites.filter((s) => s.indicators?.traffic)
  assert.equal(reports.filter((s) => s.indicators?.traffic?.stale).length, 1)
  const first = reports[0]
  assert.ok(first)
  await page.goto(
    site.origin +
      '/#/org/einstellungen?s=connections&org=' +
      first.organizationId +
      '&site=' +
      first.workspaceId,
  )
  const table = page.locator('.org-sources')
  await table.getByRole('searchbox').fill(first.domain)
  await click('Messwerte abrufen')
  assert.equal(await dialog.getByRole('checkbox').count(), 1)
  await dialog.getByRole('checkbox').check()
  await pg.query(
    'UPDATE data.measurement_source SET attempted_at=floor(extract(epoch FROM clock_timestamp())*1000)',
  )
  await accept('1 Bericht abrufen')
  await visible('0 aktualisiert · 1 zurückgestellt · 0 fehlgeschlagen')
  await page.keyboard.press('Escape')
  await table.getByRole('searchbox').fill('')
  await age()
  const entering = Promise.withResolvers<void>(),
    pause = Promise.withResolvers<void>()
  const sent: string[] = []
  page.on('request', (req) => {
    if (req.url().endsWith('/sources/update')) sent.push(req.url())
  })
  state.hold = () => {
    entering.resolve()
    return pause.promise
  }
  try {
    await click('Messwerte abrufen')
    await accept('Alle auswählen')
    await accept('2 Berichte abrufen')
    await Promise.race([
      entering.promise,
      dialog
        .getByText(/zurückgestellt ·/)
        .waitFor()
        .then(
          () => assert.fail('expected a provider request'),
          () => undefined,
        ),
    ])
    await accept('Nach diesem Bericht anhalten')
  } finally {
    pause.resolve()
    delete state.hold
  }
  await visible('1 aktualisiert · 1 zurückgestellt · 0 fehlgeschlagen')
  assert.equal(sent.length, 1)
  await page.keyboard.press('Escape')
  await click('Sprache wechseln · EN')
  await click('Dark theme')
  await click('Fetch measurements')
  await accept('Select all')
  await screens('organization-report-choice-en')
  p.clean()
})
