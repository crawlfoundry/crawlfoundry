import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page, Route } from 'playwright'
import { featureClient } from '../features.ts'
import { overviewFixture } from './overview-fixture.ts'
import { product } from './product.ts'

await test('goto keeps the loaded application but nothing it showed or read before', async () => {
  await using p = await product()
  const { page, site, context, dialog } = p
  const home = site.origin + '/o/studio-nord/w/garten-example'
  await overviewFixture(site, await featureClient(site, 'owner')).keywords([['rosen', 2400]], false)
  const loaded: string[] = []
  page.on('request', (request) => {
    if (request.resourceType() === 'document') loaded.push(new URL(request.url()).pathname)
  })
  const board = page.locator('.ov-board')
  const volume = board.getByText('2.400')
  await page.goto(home)
  await volume.waitFor()

  // The same address again: the dialog is closed, and without an answer of the server
  // the figure read before does not come back.
  await board.getByRole('button', { name: 'Wettbewerber eintragen' }).click()
  await dialog.waitFor()
  await page.evaluate(() => window.scrollTo(0, 200))
  await page.route('**/keywords/search', () => undefined)
  // The bell trusts its answer for ten seconds, but not beyond the page it was read for.
  const asked = Promise.all([
    page.waitForRequest('**/keywords/search'),
    page.waitForRequest((request) => request.url().includes('/automation/notifications')),
  ])
  await page.goto(home)
  // Nothing of the old screen is left when goto() returns, whatever a check asks for.
  assert.equal(await volume.count(), 0)
  assert.equal(await dialog.count(), 0)
  await asked
  await page.getByRole('main').getByText('Wird geladen …').first().waitFor()
  assert.equal(await volume.count(), 0)
  assert.equal(await page.evaluate(() => window.scrollY), 0)
  await page.unroute('**/keywords/search')

  // An answer to a request of the page before arrives while the new one already stands.
  const held = Promise.withResolvers<Route>()
  await page.route('**/keywords/search', (route) => held.resolve(route), { times: 1 })
  await page.goto(home)
  const late = await held.promise
  const answer = await late.fetch()
  const figures = await answer.text()
  const foreign = figures.replaceAll('2400', '9999')
  assert.notEqual(foreign, figures)
  await page.goto(home)
  await volume.waitFor()
  await late.fulfill({ response: answer, body: foreign }).catch(() => undefined)
  await page.waitForLoadState('networkidle')
  assert.equal(await page.getByText('9.999').count(), 0)
  assert.ok(await volume.isVisible())

  // A server that no longer answers the session shows no earlier page either.
  await page.route('**/api/v1/dashboard', (route) => route.fulfill({ status: 503 }))
  await page.goto(home)
  await page.getByRole('button', { name: 'Erneut versuchen' }).waitFor()
  assert.equal(await board.count(), 0)
  await page.unroute('**/api/v1/dashboard')

  // The browser goes back over a visit as over any other page.
  await page.goto(home)
  await volume.waitFor()
  await page.goto(home + '/audit')
  await page.getByRole('heading', { name: 'Site Audit', exact: true }).waitFor()
  await page.goBack()
  await page.waitForURL(home)
  await volume.waitFor()

  // The session is read again as well.
  await context.clearCookies()
  await page.goto(home)
  await page.getByRole('combobox', { name: 'Testzugang wählen' }).waitFor()
  assert.equal(await board.count(), 0)
  assert.deepEqual(loaded, [])

  // These load the document.
  await page.reload()
  assert.deepEqual(loaded.splice(0), ['/o/studio-nord/w/garten-example'])
  await page.goto(home, { waitUntil: 'load' })
  assert.deepEqual(loaded.splice(0), ['/o/studio-nord/w/garten-example'])
  await page.goto(site.origin + '/invite')
  assert.deepEqual(loaded.splice(0), ['/invite'])
  await page.goto(home)
  assert.deepEqual(loaded.splice(0), ['/o/studio-nord/w/garten-example'])
  await page.addInitScript(() => sessionStorage.setItem('prepared', 'yes'))
  await page.goto(site.origin + '/account')
  assert.deepEqual(loaded.splice(0), ['/account'])
  assert.equal(await page.evaluate(() => sessionStorage.getItem('prepared')), 'yes')
})

await test('goto after a change of account shows nothing of the account before', async () => {
  await using p = await product()
  const { page, site, context } = p
  const loaded: string[] = []
  page.on('request', (request) => {
    if (request.resourceType() === 'document') loaded.push(request.url())
  })
  const main = page.getByRole('main')
  const website = (name: string) => main.getByRole('button', { name, exact: true })
  const account = (name: string) => page.getByRole('button', { name: 'Konto · ' + name, exact: true })
  await website('radhaus.example').waitFor()
  await account('RK').waitFor()
  const changed = await context.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'reader' },
  })
  assert.equal(changed.status(), 200)
  await page.goto(site.origin)
  assert.equal(await website('radhaus.example').count(), 0)
  assert.equal(await account('RK').count(), 0)
  await account('EB').waitFor()
  await website('garten.example').waitFor()
  assert.doesNotMatch(await page.locator('body').innerText(), /radhaus\.example/)
  assert.deepEqual(loaded, [])
  p.clean()
})

await test('a page in a context opened beside the test ends with the test', async () => {
  let left: Page
  {
    await using p = await product(undefined, undefined, undefined, { open: false })
    const { site, context } = p
    const browser = context.browser()
    assert.ok(browser)
    const guest = await browser.newContext({ viewport: { width: 1440, height: 940 } })
    const signedIn = await guest.request.post(site.origin + '/api/v1/demo', {
      headers: { origin: site.origin },
      data: { profile: 'editor' },
    })
    assert.equal(signedIn.status(), 200)
    left = await guest.newPage()
    left.setDefaultTimeout(20_000)
    await left.goto(site.origin)
    await left.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor()
    // It gets everything launch() gives a context, so nothing opens past it.
    assert.equal(await left.goto(site.origin + '/account'), null)
    await left.getByRole('heading', { name: 'Einstellungen', exact: true }).waitFor()
  }
  assert.ok(left.isClosed())
  // The next test has the same address and starts empty.
  await using next = await product(undefined, undefined, undefined, { open: false })
  assert.deepEqual(
    next.context.pages().map((page) => page.url()),
    ['about:blank'],
  )
})
