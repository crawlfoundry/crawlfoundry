import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { bingApp } from '../bing.ts'
import { searchEngines } from '../search-engines.ts'
import { pictures } from './browser.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { googled, guided } from './guide.ts'
import { product } from './product.ts'
import { steady } from './steady.ts'
import { switchLanguage, switchTheme } from './language.ts'

// Twelve queries, one of them known only to Google and one only to Bing.
const topics = 12

await test('Google and Bing stand side by side, and nothing moves whatever is chosen', async () => {
  const world = searchEngines('2026-12-25')
  await using p = await product(
    {
      ...world.google.providers,
      now: () => Date.parse('2026-12-25T09:00:00Z'),
      externalSend: world.send,
    },
    () => 'fixture-gsc',
  )
  const { site, page, context, click, dialog, visible } = p
  const { a, owner } = site.fixture
  await using admin = Object.assign(new Client({ connectionString: site.urls.migrate }), {
    async [Symbol.asyncDispose]() {
      await admin.end()
    },
  })
  await admin.connect()
  const shot = async (name: string) => {
    if (pictures)
      await page.screenshot({ path: `.agent-work/staging/browser/${name}.png`, fullPage: true })
  }
  const sizes = async (name: string) => {
    for (const width of [1440, 1024, 390]) {
      await page.setViewportSize({ width, height: 900 })
      await verifyLayout(page, name + ' ' + String(width))
      await shot(name + '-' + String(width))
    }
    await page.setViewportSize({ width: 1440, height: 940 })
    await accessibility(page)
  }
  const exported = async () => {
    const download = page.waitForEvent('download')
    await click('Exportieren')
    const file = await download
    const chunks: Buffer[] = []
    for await (const chunk of await file.createReadStream())
      chunks.push(Buffer.from(chunk as Uint8Array))
    const [head = '', ...lines] = Buffer.concat(chunks).toString('utf8').trim().split('\r\n')
    return { name: file.suggestedFilename(), head, lines }
  }
  // The sign-in at Bing never leaves the test. Only the local callback receives the code.
  await context.route('https://www.bing.com/webmasters/OAuth/authorize?**', async (route) => {
    const state = new URL(route.request().url()).searchParams.get('state') ?? ''
    const location =
      site.origin + '/api/v1/bing/callback?' + new URLSearchParams({ state, code: 'own' }).toString()
    await route.fulfill({ status: 303, headers: { location } })
  })
  const view = site.origin + '/#/uebersicht?tab=google&site=' + a
  const google = page.locator('.sb-engine').nth(0)
  const bing = page.locator('.sb-engine').nth(1)

  // Without the access of the operator the view shows Google alone.
  await page.goto(view)
  await visible('Noch keine Suchdaten')
  assert.equal(await page.locator('.sb-engine').count(), 0)
  await admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const { identity } = Dashboard.parse(
    await (await page.request.get(site.origin + '/api/v1/dashboard')).json(),
  )
  const saved = await page.request.post(site.origin + '/api/v1/operator/providers', {
    headers: { origin: site.origin, 'X-Crawl-Session': identity.session },
    data: {
      ...{ version: 0, kind: 'bing', settings: { clientId: bingApp.clientId } },
      secret: bingApp.clientSecret,
    },
  })
  assert.equal(saved.status(), 200, (await saved.text()).slice(0, 200))
  await page.reload()
  await visible('Zahlen aus Bing danebenstellen')
  await sizes('bing-beide-offen')

  await googled(page)
  await page.goto(view)
  await google.locator('.monitor-chart').waitFor()
  await bing.getByText('Zahlen aus Bing danebenstellen').waitFor()
  await sizes('bing-ohne')

  // Bing is connected in place, and the way back leads here again.
  await click('Bing verbinden')
  await shot('bing-verbinden-1440')
  const guide = guided(page, 'bing')
  await guide.press('Bei Bing anmelden')
  await guide.next()
  await guide.press('Fertig')
  await bing.locator('.monitor-chart').waitFor()
  await page.getByRole('button', { name: /^Bei Bing weiter vorn/ }).waitFor()
  assert.match(page.url(), /tab=google|\/search/)
  await sizes('bing-neben-google')

  // Both cards show the metric chosen in one of them.
  const table = page.locator('.sb-table')
  await table
    .getByText(/Bing liefert Suchanfragen und Seiten für ganze Wochen vom .+ bis einschließlich .+\./)
    .waitFor()
  const rows = table.locator('tbody tr')
  const names = () => rows.locator('td:first-child').allInnerTexts()
  const parts = '.page-bar, .sb-engine, .sb-engine .btn.row, .sb-engine .daily-frame, .sb-table'
  const still = steady(page, parts)
  for (const [card, other] of [
    [bing, google],
    [google, bing],
  ] as const)
    for (const name of ['Impressionen', 'Klickrate', 'Ø Position', 'Klicks'])
      await still(name, async () => {
        await card.locator('.btn.row', { hasText: name }).click()
        await other.locator('.btn.row[aria-pressed=true]', { hasText: name }).waitFor()
      })

  // The sides, the search and the kinds of rows change the rows below, never what stands above.
  const top = steady(
    page,
    '.sb-engine, .sb-table .toolbar, .sb-filters, .table-chip, .sb-fields .field, .sb-fields .select, .sb-table th',
  )
  const side = (name: string) => table.getByRole('button', { name: new RegExp('^' + name) })
  await top('ahead at Bing', async () => {
    await side('Bei Bing weiter vorn').click()
    await rows.getByText('hochbeet lärche').waitFor({ state: 'detached' })
  })
  assert.deepEqual(await names(), [
    'hochbeet bepflanzen',
    'rosen schneiden herbst',
    'gartenhaus streichen',
  ])
  await shot('bing-weiter-vorn-1440')
  await top('only at Bing', async () => {
    await side('Von Google nicht genannt').click()
    await rows.getByText('hochbeet bepflanzen').waitFor({ state: 'detached' })
  })
  assert.deepEqual(await names(), ['hochbeet bausatz lärche'])
  await side('Alle').click()
  const search = table.getByRole('searchbox')
  const both = await exported()
  assert.match(both.name, /^search-console-query-/)
  assert.equal(both.lines.length, topics)
  assert.match(both.head, /"Klicks","Impressionen".*"Klicks · Bing"/)
  // A query only Bing names has no figures at Google. Empty, never zero.
  const line = both.lines.find((one) => one.startsWith('"hochbeet bausatz lärche"')) ?? ''
  assert.match(line, /^"[^"]+","[\d-]+","[\d-]+",,,,,/)
  assert.match(line, /"Google Search Console, Bing Webmaster Tools"/)
  await top('search', async () => {
    await search.fill('hochbeet')
    await rows.getByText('kompost anlegen').waitFor({ state: 'detached' })
  })
  assert.equal((await names()).length, 3)
  await table.getByRole('button', { name: 'Filter zurücksetzen' }).click()
  await rows.getByText('kompost anlegen').waitFor()
  await table.getByRole('button', { name: 'Vorsprung bei Bing' }).click()
  await rows.first().getByText('gartenhaus streichen').waitFor()
  await table.getByRole('button', { name: 'Seiten', exact: true }).click()
  await rows.getByText('/ratgeber/hochbeete', { exact: false }).first().waitFor()
  await shot('bing-seiten-1440')
  await table.getByRole('button', { name: 'Suchanfragen', exact: true }).click()

  // One query at both, chart and figures next to each other.
  await rows.getByRole('button', { name: 'rosen schneiden herbst' }).click()
  await dialog.locator('.sb-side .monitor-chart').nth(1).waitFor()
  await shot('bing-anfrage-1440')
  const inside = steady(page, 'dialog[open], dialog .sb-side, dialog .sb-figure, dialog .sb-course')
  for (const name of ['Impressionen', 'Klickrate', 'Ø Position', 'Klicks'])
    await inside(name, () =>
      dialog.locator('.sb-side').nth(1).locator('.sb-figure', { hasText: name }).click(),
    )
  await page.setViewportSize({ width: 390, height: 844 })
  await verifyLayout(page, 'query 390')
  await shot('bing-anfrage-390')
  await page.setViewportSize({ width: 1440, height: 940 })
  await page.keyboard.press('Escape')
  await side('Von Google nicht genannt').click()
  await rows.getByRole('button', { name: 'hochbeet bausatz lärche' }).click()
  await dialog.getByText('Google nennt dazu in diesem Zeitraum keine Impressionen.').waitFor()
  await dialog.locator('.monitor-chart').waitFor()
  await shot('bing-nur-bing-1440')
  await page.keyboard.press('Escape')
  await side('Alle').click()

  await switchLanguage(page, 'EN')
  await switchTheme(page, 'dark')
  await visible('Index and links at Bing')
  await side('Not reported by Google').waitFor()
  await table.getByText(/Bing reports queries and pages in whole weeks from .+ through .+/).waitFor()
  await sizes('bing-en-dunkel')
  await switchLanguage(page, 'DE')
  await switchTheme(page, 'light')

  // The sign-in ends. The stored values stay, and the way out stands beside them.
  await admin.query("UPDATE data.bing_site SET failure='access'")
  await page.reload()
  await bing.getByText('Abgelaufen', { exact: true }).waitFor()
  await sizes('bing-abgelaufen')

  // Without Search Console the figures of Bing stand alone.
  await admin.query("DELETE FROM data.measurement_source WHERE feature='googleSearch'")
  await page.reload()
  await bing.locator('.monitor-chart').waitFor()
  await rows.getByText('hochbeet lärche').waitFor()
  assert.equal(await side('Von Google nicht genannt').count(), 0)
  await sizes('bing-allein')
  const alone = await exported()
  assert.match(alone.name, /^bing-query-/)
  assert.doesNotMatch(alone.head + alone.lines.join(''), /Search Console|Vorzeitraum/)
  assert.equal(alone.lines.length, topics - 1)
})
