import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { local } from '../../tools/local.ts'
import { featureClient, ok } from '../features.ts'
import { areaFixture } from '../area-fixture.ts'
import { launch } from './browser.ts'

await test('a cloud map needs one priced confirmation per image and never sends search terms', async () => {
  const mapProfile = {
    provider: 'google' as const,
    browserKey: 'AIza' + 'B'.repeat(35),
    maximumUsd: '0.003',
  }
  await using site = await local({ web: true, worker: false, mapProfile })
  const owner = await featureClient(site, 'owner')
  const body = areaFixture(Date.now() - 60000)
  const id = randomUUID()
  await ok(
    await owner.call('documents/save', {
      id,
      title: 'Mitte',
      version: null,
      maximumCents: 0,
      body,
    }),
  )
  const browser = await launch({
    args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  })
  try {
    const page = await browser.newPage({
      serviceWorkers: 'block',
      viewport: { width: 1440, height: 940 },
    })
    page.setDefaultTimeout(20_000)
    const calls: URL[] = []
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url())
      if (url.origin === site.origin) return route.continue()
      calls.push(url)
      return route.fulfill(
        calls.length === 1
          ? { status: 403 }
          : {
              contentType: 'image/svg+xml',
              body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"/>',
            },
      )
    })
    const profile = await page.request.get(site.origin + '/api/v1/map-profile')
    assert.equal(profile.status(), 401)
    await page.goto(site.origin)
    await page.getByRole('button', { name: 'Demo öffnen' }).click()
    await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor()
    await page.goto(site.origin + '/#/gebiet?site=' + site.fixture.a + '&areaDoc=' + id)
    const load = page.getByRole('button', { name: 'Straßenkarte laden' })
    await load.waitFor()
    assert.match(await page.locator('.ar-consent').innerText(), /Maximal 0,01 USD/)
    assert.equal(calls.length, 0)
    await load.click()
    await page.locator('.ar-consent [role=status]').waitFor()
    assert.equal(calls.length, 1)
    const url = calls[0]!
    assert.equal(url.origin + url.pathname, 'https://maps.googleapis.com/maps/api/staticmap')
    assert.deepEqual([...url.searchParams.keys()].sort(), ['center', 'key', 'scale', 'size', 'zoom'])
    // What stands on the map covers a part of it, so the picture is centred a little beside the grid.
    const [lat = 0, lon = 0] = (url.searchParams.get('center') ?? '').split(',').map(Number)
    assert.ok(Math.abs(lat - 52.51) < 0.01 && Math.abs(lon - 13.4) < 0.01, `${lat},${lon}`)
    assert.equal(url.searchParams.get('key'), mapProfile.browserKey)
    await load.click()
    await page.locator('.ar-background img').waitFor()
    await page.setViewportSize({ width: 980, height: 940 })
    await load.waitFor()
    await page.setViewportSize({ width: 1440, height: 940 })
    await load.waitFor()
    assert.equal(calls.length, 2)
  } finally {
    await browser.close()
  }
})
