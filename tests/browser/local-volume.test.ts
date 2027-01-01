// The purchase window for search volume of one town, with played answers.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { build } from 'esbuild'
import { LocalVolumeOrder, LocalVolumeQuote } from '@crawlfoundry/contracts/local-volume'
import { problemBody } from '@crawlfoundry/contracts/errors'
import { PaymentView } from '@crawlfoundry/contracts/payments'
import { accessibility } from './checks.ts'
import { withComponent } from './component-page.ts'

const site = '00000000-0000-4000-8000-000000000001'
const organization = {
  organizationId: site,
  name: 'Praxis',
  accessRevision: 'a'.repeat(64),
  revision: 1,
  role: 'owner',
  scope: 'all',
  level: 'manage',
  billing: true,
  solo: false,
}
const component = `
  import {useState} from 'react'
  import {createRoot} from 'react-dom/client'
  import {QueryClient,QueryClientProvider} from '@tanstack/react-query'
  import {RequestError} from './api.ts'
  import {PageContext,SessionContext} from './context.ts'
  import {translator} from './messages.ts'
  import {LocalVolumeDialog,LocalVolumeNotice,PlaceDialog} from './local-volume.tsx'
  const root=createRoot(document.getElementById('root'))
  let key=0
  function App({place,order,theme='light',choice}) {
    const [open,setOpen]=useState(!order)
    const [bought,setBought]=useState('')
    document.documentElement.lang='de'
    document.documentElement.dataset.theme=theme
    const ask=(url,body)=>fetch(url,{method:'POST',body:JSON.stringify(body)}).then(async r=>{
      const answer=await r.json()
      if(!r.ok) throw new RequestError(answer.error,answer.requestId)
      return answer
    })
    const client={localVolumeQuote:(body)=>ask('/quote',body),buyLocalVolume:(body)=>ask('/buy',body)}
    const page={locale:'de',t:translator('de'),client,generation:1,path:'/datenbank',search:{},
      go:()=>undefined,feed:{getSnapshot:()=>({generation:1}),refresh:()=>undefined,fail:()=>undefined},
      data:{identity:{session:'test'},directory:{operator:true,organizations:[${JSON.stringify(organization)}]}},
      site:{workspaceId:'${site}',organizationId:'${site}',accessRevision:'a',domain:'example.org',canStart:true}}
    return <SessionContext.Provider value={page}><PageContext.Provider value={page}><main><h1>Test</h1>
      {order&&<LocalVolumeNotice order={order}/>}
      <output>{bought}</output>
      {choice&&<PlaceDialog {...choice} close={()=>undefined}
        choose={(town)=>setBought([town.market,town.language,town.place?.code??'ohne'].join(' '))}/>}
      {open&&!choice&&<LocalVolumeDialog fixed start={{market:'DE',language:'de',place}}
        source={{kind:'phrases',phrases:['zahnarzt']}} close={()=>setOpen(false)}
        done={(o)=>{setOpen(false);setBought(o.id)}}/>}
    </main></PageContext.Provider></SessionContext.Provider>
  }
  window.addEventListener('show',({detail})=>root.render(
    <QueryClientProvider client={new QueryClient()} key={++key}><App {...detail}/></QueryClientProvider>))
`
const now = Date.now()
const payments = PaymentView.parse({
  organizationId: site,
  asOf: now,
  accounts: [
    { id: '40000000-0000-4000-8000-000000000001', provider: 'stripe', mode: 'live', seller: 'operator' },
  ],
  ...{
    quotes: [],
    quoteBlock: null,
    privateBuyer: false,
    confirmed: false,
    availableCents: 5,
    debtCents: 0,
  },
  ...{ items: [], total: 0 },
})
const place = {
  code: 1004234,
  name: 'Munich,Bavaria,Germany',
  town: 'Munich',
  labelDe: 'München',
  region: 'Bavaria',
  kind: 'City',
}
const target = { market: 'DE', language: 'de', place }
const offer = {
  id: '20000000-0000-4000-8000-000000000001',
  payer: 'operator',
  maximumCents: 9,
  availableCents: 500,
  short: null,
  busy: false,
  simulated: false,
  priceVersion: 1,
  pricing: { externalUsd: '0.09', eurPerUsd: '0.95' },
  expiresAt: now + 600_000,
}
const base = {
  ...target,
  ordered: 700,
  stored: 40,
  storedSince: now - 86_400_000,
  waiting: 0,
  waitingPhrases: [],
  refused: 1,
  refusedPhrases: ['a, b'],
  other: 0,
  rest: 0,
  closed: null,
  offer,
}
const order = {
  id: '30000000-0000-4000-8000-000000000001',
  state: 'queued',
  ...target,
  ordered: 700,
  delivered: 0,
  undelivered: 0,
  withoutValue: 0,
  onlySimilar: 0,
  failure: null,
  acceptedAt: now,
  sentAt: null,
  settledAt: null,
  searching: false,
  kept: false,
  simulated: false,
  priceVersion: 1,
  mine: true,
  cancellable: true,
  maximumCents: 9,
  chargedCents: null,
  externalUsd: '0.09',
  actualUsd: null,
}

await test('the Cloud town preview shows who pays and closes without buying', async () => {
  await withComponent(component, async (page, mount) => {
    const expiresAt = Date.now() + 300_000
    const quote = LocalVolumeQuote.parse({
      ...base,
      ordered: 1,
      stored: 0,
      storedSince: null,
      refused: 0,
      refusedPhrases: [],
      offer: { ...offer, payer: 'wallet', pricing: null, maximumCents: 14, expiresAt },
    })
    const requests: string[] = []
    await page.route('http://volume.test/**', (route) => {
      const { pathname } = new URL(route.request().url())
      if (pathname === '/')
        return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
      if (route.request().method() === 'POST') requests.push(pathname)
      return route.fulfill({ json: quote })
    })
    await page.goto('http://volume.test/')
    await page.setViewportSize({ width: 1440, height: 1400 })
    await mount()
    await page.evaluate(
      (place) => window.dispatchEvent(new CustomEvent('show', { detail: { place } })),
      place,
    )
    const dialog = page.getByRole('dialog')
    await dialog.getByText(/ein Keyword in München/).waitFor()
    await dialog.getByText('Guthaben von Praxis').waitFor()
    await dialog.getByText(/^5,00\s€$/).waitFor()
    await dialog.getByText('Preis gültig bis').waitFor()
    const validity = dialog.locator('time').filter({ hasText: /Uhr/ })
    await validity.waitFor()
    assert.equal(await validity.getAttribute('datetime'), new Date(expiresAt).toISOString())
    // The button opens half a second after the price stands there.
    await dialog.getByRole('button', { name: /^Für 0,14/, disabled: false }).waitFor()
    await dialog.getByRole('button', { name: 'Abbrechen' }).click()
    await dialog.waitFor({ state: 'detached' })
    assert.deepEqual(requests, ['/quote'])
  })
})

await test('the purchase names price and gaps, buys once and explains every other end', async () => {
  // The played answers are the ones the server may give.
  LocalVolumeQuote.parse(base)
  LocalVolumeOrder.parse(order)
  const css = await build({
    entryPoints: [resolve('packages/ui/src/theme.css')],
    bundle: true,
    write: false,
    outdir: 'out',
    loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.png': 'dataurl' },
  })
  await withComponent(component, async (page, mount) => {
    page.setDefaultTimeout(20_000)
    let quote: object = base
    let refuse: object | undefined
    const bought: unknown[] = []
    await page.route('http://volume.test/**', (route) => {
      const { pathname } = new URL(route.request().url())
      if (pathname === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><title>Test</title><div id="root"></div>',
        })
      if (pathname === '/quote') return route.fulfill({ json: quote })
      if (pathname.includes('/payments/')) return route.fulfill({ json: payments })
      bought.push(route.request().postDataJSON())
      return refuse ? route.fulfill({ json: refuse, status: 409 }) : route.fulfill({ json: order })
    })
    await page.goto('http://volume.test/')
    for (const file of css.outputFiles) await page.addStyleTag({ content: file.text })
    await mount()
    const show = (detail: object = {}) =>
      page.evaluate((value) => window.dispatchEvent(new CustomEvent('show', { detail: value })), {
        place,
        ...detail,
      })
    const buy = page.getByRole('button', { name: /^Für 0,09/ })

    for (const [width, theme] of [
      [1440, 'light'],
      [375, 'dark'],
    ] as const) {
      await page.setViewportSize({ width, height: 900 })
      await show({ theme })
      await buy.waitFor()
      await page.getByText(/700 Keywords in München/).waitFor()
      await page.getByText(/nicht abrufbar: a, b/).waitFor()
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        true,
      )
      await accessibility(page)
    }
    await buy.click()
    await page.getByText(order.id).waitFor()
    assert.deepEqual(bought, [
      { id: offer.id, confirmed: true, priceVersion: 1, maximumCents: 9, externalUsd: '0.09' },
    ])

    // Paid without values, said before the purchase. A lost answer costs only the own account.
    for (const [more, lost] of [
      [{}, 1],
      [{ payer: 'wallet', pricing: null }, 0],
    ] as const) {
      quote = LocalVolumeQuote.parse({ ...base, offer: { ...offer, ...more } })
      await show()
      await page.getByText(/auch berechnet, wenn Google für den Ort keine oder nur teilweise/).waitFor()
      assert.equal(await page.getByText(/Geht die Antwort verloren/).count(), lost)
    }

    // A dead button always names its reason. A low balance can be topped up right there.
    const low = { ...offer, availableCents: 5 }
    for (const [more, reason] of [
      [{ offer: { ...low, short: 'limit' } }, /Ein Ausgabenlimit lässt diesen Abruf gerade nicht zu/],
      [{ offer: { ...low, payer: 'wallet', pricing: null, short: 'balance' } }, /Das Guthaben reicht/],
      [{ offer: { ...offer, busy: true } }, /Für München läuft schon ein Abruf/],
    ] as const) {
      quote = LocalVolumeQuote.parse({ ...base, ...more })
      await show()
      await page.getByText(reason).waitFor()
      assert.equal(await buy.isDisabled(), true)
      const top = page.getByRole('button', { name: 'Guthaben aufladen' })
      if ('short' in more.offer && more.offer.short === 'balance') await top.waitFor()
      else assert.equal(await top.count(), 0)
    }

    // Refused because something changed: the way on is a new price, not the same button.
    // A small window shares one place between its parts instead of scrolling.
    await page.setViewportSize({ width: 375, height: 600 })
    quote = { ...base, rest: 250 }
    const renew = page.getByRole('button', { name: 'Preis neu berechnen' })
    for (const code of ['conflict', 'limit_reached'] as const) {
      refuse = problemBody(code, order.id)
      await show()
      await page.getByRole('button', { name: 'Nicht dabei' }).click()
      await page.getByText(/250 weitere Keywords bleiben danach offen/).waitFor()
      await buy.click()
      // The offer stays used up after its message is closed.
      await page.getByRole('alert').getByRole('button', { name: 'Schließen' }).click()
      await renew.waitFor()
      assert.equal(await buy.count(), 0)
      await renew.click()
      refuse = undefined
      await buy.waitFor()
    }

    for (const [closed, reason] of [
      ['account', /kein Datenzugang eingerichtet/],
      ['sale', /derzeit nicht verkauft/],
    ] as const) {
      quote = LocalVolumeQuote.parse({ ...base, ordered: 0, offer: null, closed })
      await show()
      await page.getByText(reason).waitFor()
      assert.equal(await buy.count(), 0)
    }

    // An address with an unknown town can still be left. The button says what remains.
    const start = { market: 'AT', language: 'de', place: null }
    for (const [market, language, label] of [
      ['AT', 'de', 'Ohne Ort'],
      ['DE', 'de', 'Nur Österreich'],
      ['AT', 'en', 'Nur Deutsch'],
    ] as const) {
      await show({ choice: { start, named: true, home: { market, language } } })
      await page.getByRole('button', { name: label, exact: true }).click()
      await page.getByText('AT de ohne').waitFor()
    }

    quote = { ...base, ordered: 0, offer: null }
    await show()
    await page.getByText('Es ist nichts zu laden.').waitFor()
    assert.equal(await buy.count(), 0)
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({ state: 'detached' })

    for (const [more, title] of [
      [{ state: 'failed', failure: 'account' }, /München/],
      [{ state: 'unresolved', sentAt: now, searching: true }, /bleiben bis dahin reserviert/],
      [
        { state: 'unresolved', sentAt: now, settledAt: now, searching: true, externalUsd: null },
        /es ist nichts mehr reserviert/,
      ],
      [{ state: 'lost', sentAt: now, settledAt: now, chargedCents: 9 }, /hat den Abruf berechnet/],
      [
        { state: 'lost', sentAt: now, settledAt: now, chargedCents: 0, externalUsd: null },
        /Dir wurde nichts berechnet/,
      ],
      [
        { state: 'complete', settledAt: now, delivered: 690, undelivered: 10, chargedCents: 9 },
        /10 nicht geliefert\. .*gelten weiter als nicht abgerufen/,
      ],
      [
        {
          ...{ state: 'complete', settledAt: now, delivered: 690, undelivered: 10, chargedCents: 9 },
          ...{ withoutValue: 25, onlySimilar: 5 },
        },
        /40 Keywords ohne eigenen Wert in München/,
      ],
      [
        { state: 'complete', settledAt: now, delivered: 700, withoutValue: 25, onlySimilar: 5 },
        /25 ohne lokalen Wert, 5 nur mit ähnlicher Schreibweise\./,
      ],
    ] as const) {
      await show({ order: { ...order, ...more } })
      await page.getByText(title).first().waitFor()
      await page.getByText(/30000000/).waitFor()
    }
    // Whoever runs the installation settles a refused access or an empty account there.
    for (const [failure, name] of [
      ['account', 'Zugang beim Anbieter prüfen'],
      ['balance', 'Konto beim Anbieter öffnen'],
    ] as const) {
      await show({ order: { ...order, state: 'failed', failure } })
      const link = page.getByRole('link', { name })
      assert.equal(await link.getAttribute('href'), 'https://app.dataforseo.com/api-access')
    }
    // The search has ended: only the details of the order still tell.
    await show({ order: { ...order, state: 'unresolved', sentAt: now, settledAt: now } })
    await page.getByText(/30000000/).waitFor({ state: 'detached' })
  })
})
