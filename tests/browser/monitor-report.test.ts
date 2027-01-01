import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { SourceState } from '@crawlfoundry/contracts/sources'
import { accessibility, verifyLayout } from './checks.ts'
import { tools } from './export-pages.ts'
import { product } from './product.ts'
import { withComponent } from './component-page.ts'
import { connectedSources } from './connected-source.ts'
import { switchLanguage, switchTheme } from './language.ts'

await test('monitoring compares dated measurements, keeps empty days and sorts before paging', async () => {
  await using p = await product()
  const { page, site, visible, click } = p
  const website = site.origin + '/#/uebersicht?tab=google&site=' + site.fixture.a
  const table = page.locator('.measure-table')
  const plot = page.locator('.monitor-plot')
  const cursor = plot.getByRole('slider')
  const hover = plot.getByRole('tooltip')
  await connectedSources(page, site.fixture.a, 'garten.example')
  await page.goto(website + '&zeit=7')
  await visible('Dieser Zeitraum ist noch nicht geladen.')
  await click('Zurück zu 1 Monat')
  await visible('e-bike kaufen')
  await page.goto(website)
  await visible('e-bike kaufen')
  assert.deepEqual(await plot.locator('.daily-scale span').allInnerTexts(), [
    '800',
    '600',
    '400',
    '200',
    '0',
  ])
  assert.equal(await table.getByRole('columnheader', { name: 'Veränderung' }).count(), 3)
  await table.getByRole('button', { name: 'Veränderung · Klicks', exact: true }).click()
  await table
    .getByRole('columnheader', { name: 'Veränderung · Klicks' })
    .and(page.locator('[aria-sort=descending]'))
    .waitFor()
  assert.equal(
    await table.locator('tbody tr').first().locator('td').first().innerText(),
    'e-bike leasing rechner',
  )
  await cursor.focus()
  await cursor.press('Home')
  assert.match(await hover.innerText(), /16\. Nov\. 2026/)
  assert.match(await hover.innerText(), /19\. Okt\. 2026/)
  await cursor.press('ArrowRight')
  assert.match(await hover.innerText(), /17\. Nov\. 2026/)
  await cursor.press('Escape')
  await hover.waitFor({ state: 'hidden' })
  await click('Besucher')
  await page.getByRole('img', { name: 'Besuche je Tag' }).waitFor()
  assert.deepEqual(await plot.locator('.daily-scale span').allInnerTexts(), [
    '1.000',
    '750',
    '500',
    '250',
    '0',
  ])
  // Technology and region are cards of shares. Pages, channels and events share one card
  // with a bar in each row.
  const shares = page.locator('.mv-shares .mv-card')
  assert.equal(await shares.count(), 2)
  assert.equal((await shares.first().locator('.mv-stack i').count()) > 1, true)
  await click('Kanäle')
  await visible('Google, organisch')
  await page.locator('.mv-table').getByRole('button', { name: 'Exportieren' }).click()
  const csv = await tools(page).csv()
  assert.match(csv.name, /-visitors-channel-/)
  assert.ok(csv.lines.length > 1)
  assert.match(csv.lines[0] ?? '', /share_pct/)
  const origins = page.getByRole('table', { name: 'Kanäle', exact: true })
  assert.equal((await origins.locator('.mv-bar').count()) > 1, true)
  assert.equal(await page.getByRole('main').locator('details').count(), 0)
  await page.setViewportSize({ width: 375, height: 900 })
  await verifyLayout(page, 'Visitor cards mobile')
  await switchLanguage(page, 'EN')
  await switchTheme(page, 'dark')
  // Row names come from the source as measured, only the interface changes language.
  await visible('Daily Visits')
  await visible('Google, organisch')
  await verifyLayout(page, 'English visitor comparison')
  await accessibility(page)
  await switchTheme(page, 'light')
  await switchLanguage(page, 'DE')
  await page.setViewportSize({ width: 1440, height: 940 })

  const date = Date.UTC(2026, 1, 1)
  const zero = { clicks: 0, impressions: 0, position: null }
  const known = { clicks: 24, impressions: 100, position: 4 }
  const source = SourceState.parse({
    workspaceId: site.fixture.a,
    feature: 'googleSearch',
    canManage: false,
    canRefresh: false,
    providers: [],
    install: null,
    source: {
      id: randomUUID(),
      provider: 'gsc',
      target: 'sc-domain:garten.example',
      label: 'garten.example',
      restored: false,
      createdAt: date,
      attemptedAt: date + 1,
      fetchedAt: date,
      receivedAt: null,
      loading: false,
      failure: 'unavailable',
      snapshot: {
        kind: 'search',
        partial: true,
        current: {
          period: { from: '2026-01-29', to: '2026-01-31' },
          values: known,
          days: [
            { date: '2026-01-29', ...zero },
            { date: '2026-01-31', ...known },
          ],
        },
        previous: {
          period: { from: '2026-01-26', to: '2026-01-28' },
          values: zero,
          days: [{ date: '2026-01-26', ...zero }],
        },
        groups: {
          query: Array.from({ length: 12 }, (_, i) => ({
            name: 'phrase ' + i,
            clicks: i,
            impressions: 50,
            position: i + 1,
            previous: i === 0 ? null : { ...known, clicks: 4 },
          })),
          page: [],
        },
      },
    },
  })
  await page.route('**/sources/googleSearch', async (r) => {
    const response = await r.fetch()
    assert.ok(response.ok())
    await r.fulfill({ response, json: source })
  })
  await page.goto(website)
  await visible('Letzter Abruf fehlgeschlagen')
  await visible('phrase 11')
  assert.equal(await page.getByText(/Beispieldaten · alpenrad\./, { exact: true }).count(), 0)
  assert.equal(await page.locator('.measure-grid').getByText('Vorher 0').count(), 2)
  assert.equal(await plot.locator('svg .current circle').count(), 2)
  await cursor.focus()
  await cursor.press('Home')
  assert.match(await hover.innerText(), /29\. Jan\. 2026 · 0/)
  await cursor.press('ArrowRight')
  assert.match(await hover.innerText(), /30\. Jan\. 2026 · Nicht messbar/)
  // The days are the chart: nothing folds open below it.
  assert.equal(await page.getByRole('main').locator('details').count(), 0)
  const first = table.locator('tbody tr').first().locator('td').first()
  assert.equal(await first.innerText(), 'phrase 11')
  await table.getByRole('button', { name: 'Klicks', exact: true }).click()
  assert.equal(await first.innerText(), 'phrase 0')
  await table.getByRole('button', { name: 'Klicks gesunken', exact: true }).click()
  assert.equal(await table.locator('tbody tr').count(), 3)
  await table.getByRole('button', { name: 'Seiten', exact: true }).click()
  await visible('Keine Werte für diese Gruppe')
  assert.equal(await table.getByRole('button', { name: 'Exportieren' }).isDisabled(), true)
  await verifyLayout(page, 'Google partial period')
  await accessibility(page)

  p.clean()
})
await test('saved visits show their actual UTC date and expire the half-hour tile', async () => {
  await withComponent(
    `
    import {createRoot} from 'react-dom/client'
    import {PageContext} from './context.ts'
    import {VisitorLive, VisitorShares} from './visitor-breakdown.tsx'
    import {translator} from './messages.ts'
    const live={active:1,today:{visitors:3,visits:5,views:6},latest:[],last30:2}
    const data={current:{values:{visitors:10}},groupMetric:'visitors',groups:{
      device:[{name:'desktop',value:6,before:null,share:60}]}}
    createRoot(document.body).render(<PageContext.Provider value={{site:{domain:'a.example'},locale:'de',t:translator('de')}}>
      <VisitorLive live={live} stamp={Date.UTC(2020,11,27,3,10)} utc/>
      <VisitorShares data={data}/>
    </PageContext.Provider>)`,
    async (page, mount) => {
      await mount()
      const saved = page.locator('.mv-live')
      await saved.waitFor()
      const text = await saved.innerText()
      assert.match(text, /27\.12\.20.*03:10 UTC/)
      assert.doesNotMatch(text, /heute|30 Minuten/i)
      const shares = await page.locator('.mv-shares').innerText()
      assert.match(shares, /60,0/)
      assert.match(shares, /Unbekannt/)
      assert.match(shares, /40,0/)
    },
  )
})

await test('the event list separates failures, a missing period and an empty result', async () => {
  await withComponent(
    `
    import {createRoot} from 'react-dom/client'
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query'
    import {PageContext} from './context.ts'
    import {VisitorTables} from './visitor-tables.tsx'
    const sample=(id,goalEvents)=><section id={id}>
      <PageContext.Provider value={{site:{workspaceId:id},client:{goalEvents},search:{},locale:'de',t:key=>key}}>
        <VisitorTables data={{groups:{}}} google/>
      </PageContext.Provider></section>
    createRoot(document.body).render(<QueryClientProvider client={new QueryClient()}>
      {sample('missing',async()=>({period:null,events:[]}))}
      {sample('empty',async()=>({period:{},events:[]}))}
      {sample('fail',async()=>{throw new Error('failed')})}
      {sample('busy',()=>new Promise(()=>{}))}
    </QueryClientProvider>)`,
    async (page, mount) => {
      await mount()
      await page.locator('#missing').getByText('vsEventsMissing').waitFor()
      await page.locator('#empty').getByText('msEmptyGroup').waitFor()
      await page.locator('#fail').getByRole('alert').waitFor()
      await page.locator('#fail').getByRole('button').waitFor()
      assert.equal(await page.locator('#busy').getByText('msEmptyGroup').count(), 0)
    },
  )
})
