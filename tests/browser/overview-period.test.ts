import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { ConnectResult } from '@crawlfoundry/contracts/sources'
import { OAuthStart } from '@crawlfoundry/contracts/google'
import { googleFixture } from '../google.ts'
import { product } from './product.ts'
import { featureClient, ok } from '../features.ts'

await test('a longer period shows stored data at once and loads its missing days once, without a button', async () => {
  const google = googleFixture()
  google.state.daily = true
  await using p = await product(google.providers)
  const { page, site, visible } = p
  const owner = await featureClient(site, 'owner')
  const begin = OAuthStart.parse(
    await ok(await owner.call('google/begin', { provider: 'gsc', label: 'Search', shared: false })),
  )
  const state = new URL(begin.url).searchParams.get('state')
  assert.ok(state)
  const auth = await owner.callback(new URLSearchParams({ state, code: 'fixture-gsc' }))
  const account = new URLSearchParams(auth.headers.get('location')?.split('?')[1]).get('google')
  const connected = ConnectResult.parse(
    await ok(
      await owner.call('sources/connect', {
        request: randomUUID(),
        input: { login: { provider: 'gsc', account }, target: google.property },
      }),
    ),
  )
  assert.ok(connected.ok && connected.state.source)
  const endpoint = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/sources/period'
  const fetches: { span: number; refresh: boolean }[] = []
  page.on('request', (req) => {
    if (req.url() !== endpoint) return
    const body = JSON.parse(req.postData() ?? '{}') as { span: number; refresh?: boolean }
    if (body.refresh) fetches.push({ span: body.span, refresh: true })
  })
  const address = (tab: string, zeit: number) =>
    site.origin + '/#/uebersicht?' + tab + 'zeit=' + zeit + '&site=' + site.fixture.a
  const main = page.getByRole('main')
  const none = async () => {
    assert.equal(await page.getByRole('button', { name: 'Verlauf abrufen' }).count(), 0)
    assert.equal(await page.getByText(/noch kein Verlauf gespeichert/).count(), 0)
    assert.equal(await main.locator('details').count(), 0)
  }

  // Three months: the stored month is there, the rest arrives without a click.
  const before = google.calls.length
  const missing = page.waitForResponse(
    (response) =>
      response.url() === endpoint &&
      response.ok() &&
      !!response.request().postData()?.includes('"refresh":true'),
  )
  await page.goto(address('tab=google&', 90))
  await visible('rosen pflegen')
  await none()
  await page.locator('.monitor-chart').first().waitFor()
  await missing
  // Everything the arrived days set off is a request of its own and starts at once.
  await page.waitForLoadState('networkidle')
  assert.deepEqual(fetches, [{ span: 90, refresh: true }])
  const loaded = google.calls.length
  assert.ok(loaded > before, 'the missing days are requested from Google')
  await visible('rosen pflegen')
  await none()

  // The stored period answers a reload: no second request to Google.
  await page.reload()
  await visible('rosen pflegen')
  await page.waitForLoadState('networkidle')
  await none()
  assert.equal(google.calls.length, loaded)

  // The period sits in the page head and every longer span behaves alike.
  const picker = page.getByRole('group', { name: 'Zeitraum für den Verlauf' })
  await picker.waitFor()
  for (const span of [90, 480]) {
    await page.goto(address('tab=google&', span))
    await visible('rosen pflegen')
    await none()
  }

  // The overview tab draws the days as a chart on the page.
  await page.goto(address('', 90))
  const trend = main.locator('.ov-trends').getByRole('region', { name: 'Google-Suche' })
  await trend.waitFor()
  await none()
  // A window opened for the first time on this tab fills itself as well: the loaded
  // period brings its comparison, which the stored month alone never has.
  const ranges = async () => ((await trend.innerText()).match(/ bis /g) ?? []).length
  // The comparison follows shortly after the first picture.
  for (let i = 0; i < 80 && (await ranges()) < 2; i++) await page.waitForTimeout(100)
  assert.equal(await ranges(), 2)
  const sent = fetches.length
  await page.goto(address('', 180))
  await trend.waitFor()
  for (let i = 0; i < 80 && (await ranges()) < 2; i++) await page.waitForTimeout(100)
  assert.equal(await ranges(), 2, 'the six months loaded on their own')
  assert.deepEqual(fetches.slice(sent), [{ span: 180, refresh: true }])
  await none()
  assert.equal(await page.getByRole('heading', { name: 'Befunde' }).count(), 0)
})
