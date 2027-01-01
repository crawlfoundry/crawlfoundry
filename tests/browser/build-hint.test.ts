import assert from 'node:assert/strict'
import { test } from 'node:test'
import { expectInvalidResponse } from './browser.ts'
import { product } from './product.ts'

await test('an invalid audit preferences response asks for a reload only when the served build changed', async () => {
  await using p = await product()
  const { site, page, visible } = p
  const endpoint = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/audit-preferences'
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  const releases: (string | undefined)[] = []
  const writes: string[] = []
  let entries = 0
  page.on('request', (req) => {
    if (req.url().startsWith(endpoint) && req.method() !== 'GET') writes.push(req.method())
    if (new URL(req.url()).pathname === '/index.html') entries++
  })
  // Same release header, but a body that no longer matches the contract.
  await page.route(endpoint, async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const response = await route.fetch()
    releases.push(response.headers()['x-crawl-release'])
    await route.fulfill({ response, json: { invalid: true } })
  })
  const proxy = 'Der Server hat keine gültige Antwort gesendet.'
  const update = 'Eine neue Version ist verfügbar. Lade die Seite neu.'
  const reload = page.getByRole('button', { name: 'Neu laden', exact: true })

  // The crawler settings read the audit preferences (alert rules) on open.
  await expectInvalidResponse(page, /audit-preferences.*workspaceId.*invalid_type/, async () => {
    await page.goto(site.origin + '/#/einstellungen?site=' + site.fixture.a + '&s=crawler')
    await visible(proxy)
  })
  assert.ok(entries > 0)
  assert.equal(await page.getByText(update, { exact: true }).count(), 0)
  // A proxy fault keeps the current bundle, so the notice offers no reload.
  assert.equal(await reload.count(), 0)

  // The served entry now points to a different Vite bundle.
  await page.route(
    (url) => url.pathname === '/index.html',
    async (route) => {
      const response = await route.fetch()
      const html = await response.text()
      const changed = html.replace(/\/assets\/index-[\w-]+\.js/, '/assets/index-0newbuild0.js')
      assert.notEqual(changed, html)
      await route.fulfill({ response, body: changed })
    },
  )
  await expectInvalidResponse(page, /audit-preferences.*workspaceId.*invalid_type/, async () => {
    await page.reload()
    await visible(update)
  })
  assert.equal(await page.getByText(proxy, { exact: true }).count(), 0)
  assert.ok(releases.length >= 2)
  assert.ok(releases.every((value) => value === (release ?? undefined)))

  // The update notice reloads the real document and recovers once the contract matches again.
  await page.unroute(endpoint)
  const url = page.url()
  const preferences = page.waitForResponse(
    (response) => response.url().startsWith(endpoint) && response.request().method() === 'GET',
  )
  await Promise.all([page.waitForEvent('load'), reload.click()])
  const response = await preferences
  assert.equal(response.ok(), true)
  assert.equal(
    await page.evaluate(
      () => (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).type,
    ),
    'reload',
  )
  assert.equal(page.url(), url)
  await response.finished()
  assert.equal(await page.getByText(update, { exact: true }).count(), 0)
  assert.equal(await page.getByText(proxy, { exact: true }).count(), 0)
  assert.equal(await reload.count(), 0)
  assert.deepEqual(writes, [])
  p.clean()
})
