import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { ConnectResult } from '@crawlfoundry/contracts/sources'
import { OAuthStart } from '@crawlfoundry/contracts/google'
import { googleFixture } from '../google.ts'
import { product } from './product.ts'
import { featureClient, ok } from '../features.ts'

// Readable addresses carry the workspace slug in the path (ADR 0010). Only the
// rest of the address must stay free of search terms and domains.
const shown = (address: string) => {
  const url = new URL(address)
  return url.pathname.replace(/^\/o\/[^/]+\/w\/[^/]+/, '') + url.search + url.hash
}

await test('only an explicit refresh loads Google trends and a reader can reopen the saved exact query', async () => {
  const google = googleFixture()
  google.state.daily = true
  await using p = await product(google.providers)
  const { page, context, site, visible, dialog, click, screens } = p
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
  const report = site.origin + '/#/uebersicht?tab=google&site=' + site.fixture.a
  const endpoint = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/sources/period'
  const posts: string[] = []
  page.on('request', (req) => {
    if (req.url() === endpoint) posts.push(req.postData() ?? '')
  })
  const prior = google.calls.length
  await page.goto(report)
  await page.reload()
  await visible('rosen pflegen')
  const period = page.getByRole('combobox', { name: 'Zeitraum für den Verlauf', exact: true })
  const season = 'rosen im sommer'
  const open = (name = 'rosen pflegen') =>
    page.locator('.measure-table').getByRole('button', { name, exact: true }).click()
  const trend = dialog.locator('.gp-history')
  const detailPicker = dialog.getByRole('combobox', { name: /Zeitraum/ })
  const pull = trend.getByRole('button', { name: 'Verlauf abrufen' })
  const value = trend.locator('.monitor-value .figure').first()
  await open()
  await pull.waitFor()
  assert.equal(await detailPicker.count(), 0)
  await page.keyboard.press('Escape')
  assert.equal(google.calls.length, prior)
  assert.equal(await page.locator('#period-header select').count(), 1)
  assert.deepEqual(await period.locator('option').allTextContents(), [
    '7 Tage',
    '1 Monat',
    '2 Monate',
    '3 Monate',
    '6 Monate',
    '12 Monate',
    '16 Monate',
  ])
  await period.selectOption('7')
  await page.getByText(/^Aus gespeicherten Tageswerten/).waitFor()
  await page.locator('.monitor-metrics .figure').getByText('19', { exact: true }).first().waitFor()
  assert.equal(await page.locator('.measure-table').count(), 0)
  assert.equal(google.calls.length, prior)
  await period.selectOption('180')
  await visible('Verlauf abrufen')
  assert.equal(await page.locator('.measure-table').count(), 0)
  assert.equal(await page.locator('.monitor-metrics').count(), 0)
  assert.equal(google.calls.length, prior)
  google.state.query = season
  await click('Verlauf abrufen')
  await page.locator('.monitor-metrics .figure').getByText('19', { exact: true }).first().waitFor()
  await page.getByText(/^Aufschlüsselung · /).waitFor()
  assert.equal(await period.inputValue(), '180')
  const beforeExport = google.calls.length
  const postCount = posts.length
  async function exported() {
    const file = page.waitForEvent('download')
    await click('Exportieren')
    const rows: Buffer[] = []
    for await (const chunk of await (await file).createReadStream()) rows.push(chunk as Buffer)
    return Buffer.concat(rows).toString('utf8')
  }
  const csv = await exported()
  assert.ok(csv.includes(season))
  assert.doesNotMatch(csv, /rosen pflegen|private|fixture/)
  assert.equal(google.calls.length, beforeExport)
  assert.ok(
    posts
      .slice(postCount)
      .some((item) => item.includes('"refresh":false') && item.includes('"span":180')),
  )
  await open(season)
  await pull.waitFor()
  await pull.press('Enter')
  await trend.locator('.monitor-chart').waitFor()
  assert.equal(await value.innerText(), '7')
  assert.equal(google.filters.at(-1)?.at(-1)?.expression, season)
  await trend.locator('.monitor-days summary').click()
  const days = trend.getByRole('table', { name: 'Tageswerte' })
  await days.waitFor()
  assert.ok((await days.locator('tbody tr').count()) > 175)
  await trend.locator('.monitor-days summary').click()
  await screens('google-query-trend')
  await page.keyboard.press('Escape')
  assert.doesNotMatch(shown(page.url()), /rosen|query|garten/)
  let saved = google.calls.length
  assert.ok(saved > prior)
  await page.reload()
  await page.locator('.monitor-chart').waitFor()
  assert.equal(google.calls.length, saved)
  await screens('google-site-trend')
  // Navigation entries are links now.
  await page.getByRole('link', { name: 'Domain-Übersicht', exact: true }).first().click()
  await page.getByRole('heading', { name: 'Domain-Übersicht', exact: true }).waitFor()
  await visible('Alle Google-Daten')
  await page
    .getByRole('table', { name: 'Seiten mit den meisten Google-Klicks' })
    .getByText(/garten.example/)
    .waitFor()
  assert.equal(await page.locator('#period-header select').inputValue(), '180')
  await screens('domain-overview')
  await click('Alle Google-Daten')
  await visible(season)
  assert.equal(await period.inputValue(), '180')
  assert.equal(google.calls.length, saved)
  await open(season)
  assert.equal(await detailPicker.count(), 0)
  await trend.locator('.monitor-chart').waitFor()
  assert.equal(await value.innerText(), '7')
  await dialog.getByRole('button', { name: 'In der Keyword-Recherche öffnen' }).click()
  const phrase = page.getByRole('combobox', { name: 'Suchbegriff' })
  await phrase.waitFor()
  assert.equal(await phrase.inputValue(), season)
  assert.doesNotMatch(shown(page.url()), /rosen|query|garten/)
  await page.goto(report)
  await visible('rosen pflegen')
  assert.equal(google.calls.length, saved)
  // The actual 16-month horizon is shorter than the requested window when
  // final search dates lag today. Exports must start at the first available day.
  google.state.queryClicks = 19
  await period.selectOption('480')
  await visible('Verlauf abrufen')
  await click('Verlauf abrufen')
  await visible(season)
  await page
    .getByText(/^Messwerte sind erst ab dem 19\. Juli? 2025/)
    .first()
    .waitFor()
  const record = (await exported())
    .split('\r\n')[1]!
    .split(',')
    .map((s) => s.slice(1, -1))
  assert.deepEqual(record.slice(0, 5), [season, '2025-07-19', '2026-11-15', '19', '210'])
  assert.ok(Math.abs(Number(record[5]) - (100 * 19) / 210) < 0.001)
  assert.equal(Number(record[6]), 4.7)
  await open(season)
  await pull.click()
  await trend.locator('.monitor-chart').waitFor()
  const metrics = await trend.locator('.monitor-metrics .figure').allTextContents()
  assert.deepEqual(
    metrics.map((m) => m.replace(/\s/g, '')),
    ['19', '210', '9,05%', '4,7'],
  )
  await page.keyboard.press('Escape')
  saved = google.calls.length
  assert.equal(
    (
      await context.request.post(site.origin + '/api/v1/demo', {
        headers: { origin: site.origin },
        data: { profile: 'reader' },
      })
    ).status(),
    200,
  )
  await page.reload()
  await period.selectOption('180')
  await visible(season)
  await open(season)
  await trend.locator('.monitor-chart').waitFor()
  assert.equal(await value.innerText(), '7')
  await page.keyboard.press('Escape')
  await period.selectOption('30')
  await visible('rosen pflegen')
  await open()
  await trend.getByText(/Für diese Auswahl ist noch kein Verlauf/).waitFor()
  assert.equal(await pull.count(), 0)
  assert.equal(await value.count(), 0)
  assert.equal(google.calls.length, saved)
  assert.ok(posts.some((item) => item.includes('selection')))
  assert.doesNotMatch(posts.join(''), /rosen|garten|example|fixture|private/)
  await ok(
    await owner.call('sources/disconnect', { feature: 'googleSearch', id: connected.state.source.id }),
  )
  await dialog.waitFor({ state: 'hidden' })
  await visible('Beispieldaten · alpenrad.de')
  p.clean()
})
