import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import type { Page } from 'playwright'
import {
  ConnectResult,
  SourceState,
  VitalPageQuery,
  VitalPageResult,
} from '@crawlfoundry/contracts/sources'
import { analyticsFixture } from '../tracking.ts'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'
import { accessibility, verifyLayout } from './checks.ts'

const label = 'Website oder Seite auswählen'
const fetchPage = 'Seitenwerte abrufen'
const back = 'Zur Website-Ansicht'

async function openConnected(page: Page, url: string) {
  // Read the revision from the API setup before navigating within the same document.
  await page.reload()
  await page.goto(url)
}

async function connect(site: Awaited<ReturnType<typeof product>>['site']) {
  const owner = await featureClient(site, 'owner')
  const result = ConnectResult.parse(
    await ok(
      await owner.call('sources/connect', {
        request: randomUUID(),
        input: { provider: 'tracking' },
      }),
    ),
  )
  assert.ok(result.ok)
  const { source } = result.state
  assert.ok(source?.snapshot?.kind === 'traffic' && source.fetchedAt && source.snapshot.measuredThrough)
  return {
    owner,
    pageQuery: { id: source.id, fetchedAt: source.fetchedAt, page: '/see' },
    url: site.origin + '/#/uebersicht?tab=besucher&site=' + site.fixture.a,
    base: site.origin + '/api/v1/workspaces/' + site.fixture.a + '/sources/',
  }
}

await test('the user explicitly requests one measured path, can inspect its metrics and return to the stored site report', async () => {
  const { providers, calls } = analyticsFixture()
  const send = providers.trackingSend
  assert.ok(send)
  const filters: string[] = []
  await using p = await product({
    ...providers,
    trackingSend: async (input) => {
      const params = new URL(input.url).searchParams
      const response = await send(input)
      const path = params.get('path')
      if (!path) return response
      filters.push(path)
      return response.replaceAll('"p75":1320', '"p75":2640')
    },
  })
  const { page, site, visible, click, screens } = p
  const { url, base, pageQuery } = await connect(site)
  const requests: VitalPageQuery[] = []
  page.on('request', (req) => {
    if (req.url() === base + 'vitals') requests.push(VitalPageQuery.parse(req.postDataJSON()))
  })
  const before = calls.length
  await openConnected(page, url)
  const select = page.getByRole('combobox', { name: label })
  const summary = page.locator('.vv-summary')
  const detail = page.locator('.vv-detail')
  await detail.locator('.vv-context').getByText('1,32 s', { exact: true }).waitFor()
  assert.deepEqual(await select.locator('option').allInnerTexts(), ['Gesamte Website', '/see'])
  await select.selectOption('/see')
  assert.equal(await summary.count(), 0)
  assert.equal(await detail.count(), 0)
  assert.equal(calls.length, before)
  assert.deepEqual(requests, [])
  await click(fetchPage)
  await visible('Ladezeit bei echten Besuchern · /see')
  await detail.locator('.vv-context').getByText('2,64 s', { exact: true }).waitFor()
  assert.doesNotMatch(await detail.innerText(), /Gesamte Website/)
  assert.match(await detail.innerText(), /\/see · P75/)
  assert.ok(filters.length > 0 && filters.every((path) => path === 'eq./see'))
  assert.deepEqual(requests, [pageQuery])
  const loaded = calls.length
  await summary.getByRole('button', { name: /CLS/ }).click()
  await detail.getByRole('button', { name: 'Geräte' }).click()
  const desktop = detail.locator('tbody tr').filter({ hasText: 'Desktop' })
  assert.equal(await desktop.locator('td').nth(1).innerText(), '0')
  assert.equal(await desktop.locator('td').nth(2).innerText(), '6')
  await screens('visitor-vitals-page')
  await click('Sprache wechseln · EN')
  await click('Dark theme')
  await visible('Loading time for real visitors · /see')
  await page.setViewportSize({ width: 1280, height: 940 })
  await page.evaluate(() => {
    document.documentElement.style.zoom = '2'
  })
  await verifyLayout(page, 'Path measurements 200% zoom')
  await accessibility(page)
  assert.deepEqual(requests, [pageQuery])
  await click('Back to site view')
  await detail.locator('.vv-context').getByText('1.32 s', { exact: true }).waitFor()
  assert.equal(calls.length, loaded)
  assert.deepEqual(requests, [pageQuery])
  assert.doesNotMatch(page.url(), /see|%2Fsee/i)
  await page.getByRole('combobox', { name: 'Select site or page' }).selectOption('/see')
  await click('Fetch page metrics')
  await detail.locator('.vv-context').getByText('2.64 s', { exact: true }).waitFor()
  assert.deepEqual(requests, [pageQuery, pageQuery])
  assert.equal(calls.length, loaded)
  p.clean()
})

await test('the path selector follows source scope, exact snapshot rows, restoration and read permissions', async () => {
  const { providers, calls } = analyticsFixture()
  await using p = await product(providers)
  const { site, page, click } = p
  const { base, url } = await connect(site)
  const stored = calls.length
  const select = page.getByRole('combobox', { name: label })
  const summary = page.locator('.vv-summary')
  const longPath = '/radreise/sonne-am-meer'.repeat(21)
  let mode = 'limited'
  await page.route(base + 'monitoring', async (route) => {
    const response = await route.fetch()
    const result = SourceState.parse(await response.json())
    const source = result.source
    assert.ok(source?.snapshot?.kind === 'traffic')
    const data = source.snapshot
    if (mode === 'limited')
      data.groups.page = [
        { name: '/seen', value: 1, before: null, share: null },
        { name: '/seen', value: 1, before: null, share: null },
        { name: '/login', value: 1, before: null, share: null },
        { name: '/path?token=bad', value: 1, before: null, share: null },
        ...Array.from({ length: 95 }, (_, i) => ({
          name: '/zero-' + i,
          value: 0,
          before: null,
          share: null,
        })),
        { name: longPath, value: 1, before: null, share: null },
        { name: '/outside', value: 1, before: null, share: null },
      ]
    if (mode === 'legacy') delete data.measuredThrough
    if (mode === 'unsupported') source.provider = 'matomo'
    if (mode === 'restored') source.restored = true
    await route.fulfill({ response, json: result })
  })
  await openConnected(page, url)
  await summary.waitFor()
  assert.deepEqual(await select.locator('option').allInnerTexts(), [
    'Gesamte Website',
    '/seen',
    longPath,
  ])
  await select.selectOption(longPath)
  // The choice itself names the whole path, nothing folds open.
  assert.equal(await select.inputValue(), longPath)
  assert.equal(await page.getByRole('main').locator('details').count(), 0)
  await click(back)
  for (const state of ['legacy', 'unsupported', 'restored']) {
    mode = state
    await page.reload()
    await page.locator('.monitor-plot').waitFor()
    assert.equal(await select.count(), 0)
  }
  mode = 'reader'
  await p.context.clearCookies()
  await page.goto(site.origin)
  await page.getByRole('combobox', { name: 'Testzugang wählen' }).selectOption('reader')
  await click('Demo öffnen')
  await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor()
  await page.goto(url)
  await summary.waitFor()
  assert.equal(await select.count(), 0)
  assert.equal(await page.getByRole('button', { name: fetchPage }).count(), 0)
  assert.equal(calls.length, stored)
  p.clean()
})

await test('a busy source is explained, and late responses cannot replace another language or the site report', async () => {
  const { providers } = analyticsFixture()
  const send = providers.trackingSend
  assert.ok(send)
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await using p = await product({
    ...providers,
    trackingSend: async (input) => {
      const target = new URL(input.url)
      if (target.pathname.endsWith('/performance/stats') && target.searchParams.has('path')) {
        started.resolve()
        await release.promise
      }
      return send(input)
    },
  })
  const { site, page, click, visible } = p
  const { url, owner, base, pageQuery } = await connect(site)
  await openConnected(page, url)
  await page.getByRole('combobox', { name: label }).selectOption('/see')
  const delayed = owner.call('sources/vitals', pageQuery)
  try {
    await Promise.race([started.promise, delayed.then(() => assert.fail('path was not requested'))])
    await click(fetchPage)
    await visible(
      'Pro Verbindung ist nur ein Abruf gleichzeitig möglich. Versuche es gleich noch einmal.',
    )
    assert.equal(await page.locator('.vv-summary').count(), 0)
  } finally {
    release.resolve()
  }
  const saved = VitalPageResult.parse(await ok(await delayed))
  assert.ok(saved.ok && saved.vitals)
  const hold = Promise.withResolvers<void>()
  const arrived = Promise.withResolvers<void>()
  await page.route(
    base + 'vitals',
    async (route) => {
      const response = await route.fetch()
      arrived.resolve()
      await hold.promise
      await route.fulfill({ response })
    },
    { times: 1 },
  )
  await click(fetchPage)
  try {
    await visible('Seitenwerte werden abgerufen')
    await arrived.promise
    await click('Sprache wechseln · EN')
    await visible('Fetch page metrics')
    await click('Back to site view')
  } finally {
    hold.resolve()
  }
  await visible('Loading time for real visitors')
  assert.doesNotMatch(await page.locator('.vv-summary h2').innerText(), /\/see/)
  await click('Change language · DE')
  await page.getByRole('combobox', { name: label }).selectOption('/see')
  await page.route(
    base + 'vitals',
    async (route) => route.fulfill({ response: await route.fetch(), json: { ok: true, vitals: null } }),
    {
      times: 1,
    },
  )
  await click(fetchPage)
  await visible('Für diese Seite liegen im gewählten Zeitraum keine Messwerte vor.')
  assert.equal(await page.locator('.vv-detail').count(), 0)
  await click(back)
  await page.locator('.vv-detail .vv-context').getByText('1,32 s', { exact: true }).waitFor()
  p.clean()
})
