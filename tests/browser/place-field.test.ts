import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { build } from 'esbuild'
import type { PlaceList, PlacePage } from '@crawlfoundry/contracts/market-places'
import { accessibility } from './checks.ts'
import { withComponent } from './component-page.ts'

const site = '00000000-0000-4000-8000-000000000001'
const component = `
  import {useState} from 'react'
  import {createRoot} from 'react-dom/client'
  import {QueryClient,QueryClientProvider} from '@tanstack/react-query'
  import {PageContext} from './context.ts'
  import {translator} from './messages.ts'
  import {PlaceField} from './place-field.tsx'
  const root=createRoot(document.getElementById('root'))
  let key=0
  function App({locale='de',theme='light',operator=false}) {
    const [place,setPlace]=useState(null)
    document.documentElement.lang=locale
    document.documentElement.dataset.theme=theme
    const ask=(url,init)=>fetch(url,init).then(r=>r.json())
    const client={places:(q)=>ask('/places?'+new URLSearchParams(q)),
      requestPlaces:(market)=>ask('/places',{method:'POST',body:market})}
    const page={locale,t:translator(locale),client,generation:1,data:{directory:{operator}},
      site:{workspaceId:'${site}',accessRevision:'a',domain:'example.org',canStart:true}}
    return <PageContext.Provider value={page}><main><h1>Test</h1>
      <PlaceField market="DE" service="volume" value={place} change={setPlace}/>
      <output>{place?place.code:'none'}</output></main></PageContext.Provider>
  }
  window.addEventListener('show',({detail})=>root.render(
    <QueryClientProvider client={new QueryClient()} key={++key}><App {...detail}/></QueryClientProvider>))
`
const list = (more: Partial<PlaceList> = {}): PlaceList => ({
  state: 'ready',
  reason: null,
  usable: true,
  edition: '2026-12-01',
  retryAt: Date.now() + 86_400_000,
  ...more,
})
const none = list({ state: 'none', usable: false, edition: null, retryAt: null })
const town = (code: number, name: string, kind: string, labelDe: string | null = null) => ({
  code,
  name: name + ',Bavaria,Germany',
  town: name,
  labelDe,
  region: 'Bavaria',
  kind,
})
const places = [
  town(1, 'Augsburg', 'City'),
  town(2, 'Augsburg', 'County'),
  town(3, 'Munich', 'City', 'München'),
]

await test('a place is found by keyboard and every reason for a missing list is named', async () => {
  const css = await build({
    entryPoints: [resolve('packages/ui/src/theme.css')],
    bundle: true,
    write: false,
    outdir: 'out',
    loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.png': 'dataurl' },
  })
  await withComponent(component, async (page, mount) => {
    page.setDefaultTimeout(20_000)
    let volume = list()
    let blocked: PlacePage['blocked'] = null
    let service: PlacePage['service'] = 'ready'
    let requests = 0
    await page.route('http://place.test/**', async (route) => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.pathname === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><title>Test</title><div id="root"></div>',
        })
      if (request.method() === 'POST') {
        requests++
        volume = list({ state: 'requested', usable: volume.usable })
      }
      const q = url.searchParams.get('q')?.toLowerCase()
      return route.fulfill({
        json: {
          workspaceId: site,
          market: 'DE',
          service,
          canLoad: blocked === null,
          blocked,
          lists: { volume, results: none },
          places: q ? places.filter((p) => (p.town + (p.labelDe ?? '')).toLowerCase().includes(q)) : [],
        },
      })
    })
    await page.goto('http://place.test/')
    for (const file of css.outputFiles) await page.addStyleTag({ content: file.text })
    await mount()
    const show = (detail: object = {}) =>
      page.evaluate((value) => window.dispatchEvent(new CustomEvent('show', { detail: value })), detail)
    const field = page.getByRole('combobox', { name: 'Stadt oder Region' })

    await show()
    await field.fill('augs')
    await page.getByRole('option', { name: 'Augsburg Stadt, Bayern' }).waitFor()
    await page.getByRole('option', { name: 'Augsburg Landkreis, Bayern' }).waitFor()
    await field.press('ArrowDown')
    await field.press('ArrowDown')
    await field.press('Enter')
    await page.getByText('2', { exact: true }).waitFor()
    // Typing again withdraws the choice, so the price never belongs to another place.
    await field.fill('münch')
    await page.getByText('none', { exact: true }).waitFor()
    await page.getByRole('option', { name: 'München Stadt, Bayern' }).click()
    await page.getByText('3', { exact: true }).waitFor()
    assert.equal(await field.inputValue(), 'München')
    await field.fill('xyz')
    await page.getByText('Kein Ort mit diesem Namen gefunden.').waitFor()
    assert.equal(requests, 0, 'a current list is not asked for')

    for (const width of [375, 1440]) {
      await page.setViewportSize({ width, height: 800 })
      await field.fill('augs')
      await page.getByRole('option').first().waitFor()
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    }
    for (const theme of ['light', 'dark']) {
      await show({ theme })
      await field.waitFor()
      await accessibility(page)
    }

    volume = none
    await show()
    await page.getByText('Ortsliste wird geladen').waitFor()
    await page.waitForFunction(() => true)
    volume = list()
    await field.waitFor()
    assert.equal(requests, 1, 'opening the choice asks once')

    volume = list({ state: 'failed', reason: 'unavailable', usable: false, retryAt: null })
    await show()
    await page.getByText('Der Datenanbieter hat nicht geantwortet.').waitFor()
    assert.equal(requests, 1, 'after a failure the person decides')
    await page.getByRole('button', { name: 'Erneut versuchen' }).click()
    await page.getByText('Ortsliste wird geladen').waitFor()
    assert.equal(requests, 2)

    // Refused by the supplier: only who runs the installation can settle it there.
    const access = page.getByRole('link', { name: 'Zugang beim Anbieter prüfen' })
    volume = list({ state: 'failed', reason: 'account', usable: false, retryAt: null })
    await show()
    await page.getByRole('button', { name: 'Erneut versuchen' }).waitFor()
    assert.equal(await access.count(), 0)
    await show({ operator: true })
    assert.equal(await access.getAttribute('href'), 'https://app.dataforseo.com/api-access')
    assert.equal(await access.getAttribute('title'), 'DataForSEO')
    await accessibility(page)

    service = 'stopped'
    volume = list({ state: 'requested', usable: false })
    await show()
    await page.getByText('Der Dienst für Marktdaten läuft nicht.').waitFor()
    volume = list({ state: 'requested' })
    await show()
    await field.waitFor()

    service = 'ready'
    volume = none
    for (const [reason, hint] of [
      ['permission', 'It loads as soon as someone who may edit opens this choice.'],
      ['account', /needs its own data access/],
      ['connect', /does not pass on this list/],
    ] as const) {
      blocked = reason
      await show({ locale: 'en' })
      await page.getByText('The list of places is not loaded yet.').waitFor()
      await page.getByText(hint).waitFor()
    }
    assert.equal(requests, 2)
  })
})
