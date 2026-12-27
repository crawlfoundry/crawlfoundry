import assert from 'node:assert/strict'
import { Client } from 'pg'
import { setTimeout as delay } from 'node:timers/promises'
import { policy } from '@crawlfoundry/core'
import { openDatabase } from '@crawlfoundry/database'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { runWorker } from '@crawlfoundry/worker/run'
import { startTracking } from '../../tools/monitoring.ts'
import { guided } from '../browser/guide.ts'
import { product } from '../browser/product.ts'
import { featureClient, ok } from '../features.ts'
import { SourceState, PeriodResult } from '@crawlfoundry/contracts/sources'

const directory = process.argv[2]
if (!directory) throw new Error('Provide the path to a built standalone Umami checkout')
await import('./tracking-vitals.ts')
await using service = await startTracking(directory)
await using p = await product({ tracking: service.tracking })
const { site, visible, screens, click, dialog, accept, page, context } = p
const owner = await featureClient(site, 'owner')
const status = async () => SourceState.parse(await ok(await owner.call('sources/monitoring')))
await page.goto(site.origin + '/#/uebersicht?tab=besucher&site=' + site.fixture.a)
await visible('Noch keine Besucherdaten')
await click('Monitoring einrichten')
const guide = guided(page, 'visitors')
await guide.window.getByRole('radio', { name: /Crawl Foundry/ }).check({ force: true })
await guide.next()
await visible('Skript kopieren')
const markup = await dialog.locator('code').first().innerText()
const initial = (await status()).source
assert.ok(initial?.snapshot?.kind === 'traffic')
assert.equal(initial.snapshot.current.values.visitors, 0)
assert.equal(initial.receivedAt, null)
const testOrigin = 'https://' + initial.label
await context.grantPermissions(['local-network-access'], { origin: testOrigin })
const web = await context.newPage()
const operations: string[] = [],
  errors: string[] = []
web.on('pageerror', (e) => errors.push(e.name))
web.on('request', (req) => {
  if (req.method() !== 'POST') return
  operations.push(req.postData() ?? '')
})
await web.route('**/*', async (r) => {
  const url = new URL(r.request().url())
  if (url.origin === testOrigin)
    return r.fulfill({
      contentType: 'text/html',
      body:
        '<!doctype html><html lang="de"><head><script>window.crawlFoundryConsent="false"</script>' +
        markup +
        '</head><body style="height:3000px"><h1>Test</h1><a id="link" href="/touren?private=value" onclick="event.preventDefault()">Route</a></body></html>',
    })
  if (url.origin === site.origin && url.pathname.startsWith('/api/website-analytics/'))
    return r.continue()
  errors.push('Unapproved destination')
  return r.abort()
})
const consent = (detail: boolean) =>
  web.evaluate(
    (value) => window.dispatchEvent(new CustomEvent('crawl-foundry-consent', { detail: value })),
    detail,
  )
const visit = () =>
  web.waitForResponse(
    (r) => r.url().endsWith('/api/send') && r.request().postData()?.includes('"type":"event"') === true,
    { timeout: 10000 },
  )
await web.goto(testOrigin + '/ratgeber?private=value#secret')
assert.equal(operations.length, 0)
assert.equal(await web.locator('script[src$="umami.js"]').count(), 0)
const first = visit()
await consent(true)
assert.equal((await first).status(), 200)
await web.locator('#link').click()
await web.evaluate(() => window.scrollTo(0, 3000))
await web.waitForFunction(() => window.scrollY > 1000)
const behavior = web.waitForResponse((r) => r.url().endsWith('/behavior'))
const next = visit()
await web.evaluate(() => history.pushState(null, '', '/touren?private=value'))
assert.equal((await next).status(), 200)
assert.equal((await behavior).status(), 204)
const before = operations.length
await consent(false)
await consent(true)
await consent(false)
await web.evaluate(() => history.pushState(null, '', '/disabled'))
await web.close()
assert.equal(operations.length, before)
assert.ok(!operations.join('').match(/private|secret|disabled/))
assert.deepEqual(errors, [])
await accept('Installation prüfen')
await dialog.getByText('Seitenaufruf empfangen', { exact: true }).waitFor()
await accept('Besucher ansehen')
await visible('Scrolltiefe und Klicks')
await visible('Letzte Besuche')
const snapshot = (await status()).source?.snapshot
assert.ok(snapshot?.kind === 'traffic')
assert.equal(snapshot.current.values.visitors, 1)
assert.equal(snapshot.current.values.views, 2)
assert.equal(snapshot.current.values.visits, 1)
assert.equal(snapshot.live?.active, 1)
assert.deepEqual(snapshot.groups.page?.map((r) => r.name).sort(), ['/ratgeber', '/touren'])
assert.equal(await page.getByText('Beispieldaten · alpenrad.de').count(), 0)
await page.getByRole('combobox', { name: 'Seite', exact: true }).selectOption('/ratgeber')
await page.locator('.behavior-grid').getByText('/touren', { exact: true }).waitFor()
const historyInfo = (await owner.dashboard()).sites.find((s) => s.workspaceId === site.fixture.a)
  ?.indicators?.traffic?.history
assert.ok(historyInfo?.canRefresh)
const period = PeriodResult.parse(
  await ok(
    await owner.call('sources/period', {
      feature: 'monitoring',
      key: historyInfo.key,
      span: 480,
      refresh: true,
    }),
  ),
)
assert.equal(period.issue, null)
assert.ok(period.series?.kind === 'traffic')
assert.equal(period.series.current.values.visitors, 1)
assert.equal(period.series.current.values.views, 2)
assert.equal(period.series.current.days.at(-1)?.views, 2)
assert.equal(period.series.current.days.at(0)?.views, null)
assert.equal(period.series.previous, null)
await screens('tracking-verified')
// Advance only the isolated database's deadline. No dashboard tab or page
// timer is running when the worker restarts and delivers the overdue job.
await page.getByRole('button', { name: /^Verbindung · / }).click()
await accept('Tagesabruf aktivieren')
await visible('Täglich · 00:30 UTC')
await visible('Eingeschaltet')
await page.keyboard.press('Escape')
const reportUrl = page.url()
await page.goto('about:blank')
const admin = new Client({ connectionString: site.urls.migrate })
await admin.connect()
try {
  const before = (await status()).source?.fetchedAt
  assert.ok(before)
  await admin.query('UPDATE data.measurement_source SET attempted_at=1 WHERE id=$1', [initial.id])
  await admin.query('UPDATE data.daily_report SET next_at=1 WHERE source=$1', [initial.id])
  const db = await openDatabase({ role: 'worker', url: site.urls.worker, epoch: site.epoch, policy })
  const workerErrors: unknown[] = []
  const stop = await runWorker(db, sampleSource, (error) => workerErrors.push(error)).catch(
    async (error: unknown) => {
      await db.close()
      throw error
    },
  )
  try {
    for (let n = 0; n < 150; n++) {
      if (
        (
          await admin.query(
            'SELECT FROM data.daily_report WHERE source=$1 AND finished_at IS NOT NULL',
            [initial.id],
          )
        ).rowCount
      )
        break
      await delay(200)
    }
    const measured = (await status()).source
    assert.ok(
      measured?.fetchedAt && measured.fetchedAt > before && measured.snapshot?.kind === 'traffic',
    )
    assert.equal(measured.snapshot.current.values.visitors, 1)
    assert.equal(measured.snapshot.current.values.views, 2)
    assert.equal(measured.failure, null)
    assert.deepEqual(workerErrors, [])
  } finally {
    await stop()
  }
} finally {
  await admin.end()
}
await page.goto(reportUrl)
await click('Täglich · 00:30 UTC')
await dialog.getByText(/^Erfolgreich ·/).waitFor()
await page.keyboard.press('Escape')
await page.getByRole('button', { name: /^Verbindung · Crawl Foundry Tracking/ }).click()
await accept('Verwalten')
await guide.press('Trennen')
await dialog.last().getByRole('button', { name: 'Verbindung trennen', exact: true }).click()
await visible('Noch keine Besucherdaten')
assert.equal((await status()).source, null)
p.clean()
console.log(
  'Real Umami, independent PostgreSQL, consent, two views, private paths, click, scroll, live totals, site report, scheduled worker refresh without an open tab and disconnect passed.',
)
