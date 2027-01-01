import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { z } from 'zod'
import { withComponent } from './component-page.ts'
import {
  BacklinkConsent,
  BacklinkOffer,
  BacklinkPackageQuery,
  BacklinkPurchased,
} from '@crawlfoundry/contracts/agent/market-data'
import { BacklinkPrices } from '@crawlfoundry/contracts/backlinks'

type Offer = z.infer<typeof BacklinkOffer>
const workspaceId = randomUUID()
const domain = 'rosen.example'
const referrer = 'garten.example'
const market = { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null }

const pack = (id: string, module: string, maximumCents: number, selected: boolean) => ({
  ...{ id, date: null, state: 'never', selected, running: false, maximumCents, unavailable: null },
  parts: [
    {
      ...{ domain, rival: null, module, date: null, state: 'never', running: false },
      ...{ failure: null, rows: 100, maximumCents },
    },
  ],
})
const prices = BacklinkPrices.parse({
  ...{ workspaceId, domain, market, canBuy: true, direct: false, withheld: [], sources: [] },
  packages: [
    pack('overview', 'linkHistory', 12, true),
    pack('links', 'links', 9, true),
    pack('competition', 'linkGap', 27, false),
  ],
})

function offer(cents: number[], change: Partial<z.input<typeof BacklinkOffer>> = {}) {
  const maximumCents = cents.reduce((sum, c) => sum + c, 0)
  return BacklinkOffer.parse({
    payer: 'wallet',
    currency: 'EUR',
    items: cents.map((c) => ({
      item: 'links',
      quantity: 1,
      unitPrice: String(c / 100),
      fee: null,
      cents: c,
    })),
    reused: { count: 0, oldestAt: null, newestAt: null },
    running: [],
    maximumCents,
    supplierUsd: null,
    availableCents: 1000,
    budgetCents: null,
    state: 'ready',
    expiresAt: Date.now() + 300_000,
    orders: cents.map((c) => ({ id: randomUUID(), priceVersion: 1, maximumCents: c })),
    ...change,
  })
}

// Exercise the actual window and the one-click fetch of a row. All requests end in local
// fixtures, including the opened-surface acknowledgement.
await test('backlink purchases bind every order to the displayed offer and spending limit', async (suite) => {
  const component = `
      import {useState} from 'react'
      import {createRoot} from 'react-dom/client'
      import {QueryClient,QueryClientProvider} from '@tanstack/react-query'
      import {SharedWordsProvider} from '@crawlfoundry/ui'
      import {PageContext} from './context.ts'
      import {translator} from './messages.ts'
      import {workspaceApi} from './api.ts'
      import {FetchDialog,useReferrerFetch} from './backlinks-fetch.tsx'
      const root=createRoot(document.body)
      const site={workspaceId:'${workspaceId}',accessRevision:'one',revision:1,domain:'${domain}',organization:'Test'}
      const target={domain:site.domain,own:true,span:30,at:undefined,part:undefined}
      const feed={getSnapshot:()=>({generation:1}),refresh(){},restart(){document.body.dataset.restarted='yes'}}
      const page={client:workspaceApi('test',site),feed,generation:1,data:{identity:{session:'test'}},site,
        locale:'de',t:translator('de'),path:'/backlinks',search:{},go(){}}
      function Packages({prices,round,first}){
        const [open,setOpen]=useState(true)
        const [done,setDone]=useState(0)
        return <main data-round={round} data-open={open} data-done={done}>
          {open && <FetchDialog target={target} prices={prices} first={first}
            close={()=>setOpen(false)} done={()=>setDone(done+1)}/>}
        </main>
      }
      function Row({shown,round}){
        const [done,setDone]=useState(0)
        const fetch=useReferrerFetch(target,()=>setDone((n)=>n+1))
        return <main data-round={round} data-pending={fetch.pending??''} data-done={done}>
          <button onClick={()=>fetch.start('${referrer}',shown)}>Zeile</button>{fetch.dialog}
        </main>
      }
      const words={more:'Mehr',discard:{title:'Eingaben verwerfen?',text:'Weg.',stay:'Weiter bearbeiten',leave:'Verwerfen'},
        steps:{back:'Zurück',next:'Weiter',cancel:'Abbrechen',at:(at,of)=>'Schritt '+at+' von '+of}}
      window.addEventListener('play',({detail})=>{
        const cache=new QueryClient({defaultOptions:{queries:{staleTime:Infinity}}})
        const key=['account','test',1]
        // A first read still has no data. The display default must not authorize a purchase.
        if(detail.preference) cache.setQueryData(key,{purchases:detail.preference})
        else cache.setQueryDefaults(key,{enabled:false})
        window.quiet=(quiet)=>cache.setQueryData(key,{purchases:{quiet,limitCents:10}})
        const View=detail.prices?Packages:Row
        root.render(<QueryClientProvider client={cache} key={detail.round}><PageContext.Provider value={page}>
          <SharedWordsProvider value={words}><View {...detail}/></SharedWordsProvider>
        </PageContext.Provider></QueryClientProvider>)
      })
  `
  await withComponent(component, async (page, mount, errors) => {
    page.setDefaultTimeout(20_000)
    let offers: Offer[] = []
    let replies: (string | undefined)[] = []
    let delayed: Promise<void> | undefined
    const asked: BacklinkPackageQuery[] = []
    const bought: z.infer<typeof BacklinkConsent>[] = []
    const quiet: (string | undefined)[] = []
    await page.route('**/*', async (route) => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      if (path === '/')
        return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' })
      if (path.endsWith('/domain-profile/opened'))
        return route.fulfill({
          json: {
            workspaceId,
            domain,
            opened: {
              backlinks: { first: 1, last: 1 },
              domainOverview: null,
              competitors: null,
              keywordResearch: null,
            },
          },
        })
      const headers = request.headers()
      if (headers['x-crawl-session'] !== 'test' || headers['x-crawl-access'] !== 'one')
        errors.push('missing workspace headers: ' + path)
      if (path.endsWith('/workspaces/' + workspaceId + '/backlinks/preview')) {
        const value = offers[Math.min(asked.length, offers.length - 1)]
        asked.push(BacklinkPackageQuery.parse(request.postDataJSON()))
        await delayed
        return route.fulfill({ json: value })
      }
      if (path.endsWith('/workspaces/' + workspaceId + '/backlinks/buy')) {
        const consent = BacklinkConsent.parse(request.postDataJSON())
        const error = replies[bought.length]
        quiet.push(headers['x-crawl-quiet-cents'])
        bought.push(consent)
        if (error === 'network') return route.abort()
        if (error) return route.fulfill({ status: 409, json: { error, requestId: randomUUID() } })
        return route.fulfill({
          json: BacklinkPurchased.parse({
            orders: consent.orders.map(({ id }) => id),
            maximumCents: consent.maximumCents,
          }),
        })
      }
      errors.push(path)
      await route.abort()
    })
    // Purchases need crypto.randomUUID, which browsers offer on secure origins only.
    await page.goto('http://backlinks.localhost/')
    await mount()
    let round = 0
    const play = async (next: Offer[], detail: Record<string, unknown>) => {
      offers = next
      replies = []
      delayed = undefined
      for (const list of [asked, bought, quiet]) list.length = 0
      const preference = { quiet: true, limitCents: 10 }
      await page.evaluate(
        (value) => {
          window.dispatchEvent(new CustomEvent('play', { detail: value }))
        },
        { preference, ...detail, round: ++round },
      )
      await page.locator('main[data-round="' + round + '"]').waitFor({ state: 'attached' })
    }
    const dialog = page.getByRole('dialog')
    const row = page.getByRole('button', { name: 'Zeile' })
    const next = dialog.getByRole('button', { name: 'Weiter', exact: true })
    const confirm = dialog.getByRole('button', { name: /^Holen · / })
    // A refused order counts as well, because the page reads its data again.
    const finished = (times = 1) =>
      page.locator('main[data-done="' + times + '"]').waitFor({ state: 'attached' })
    const consentOf = ({ maximumCents, orders }: Offer) => ({
      confirmed: true,
      maximumCents,
      orders,
    })
    const openRow = async (value: Offer, detail: Record<string, unknown> = {}) => {
      await play([value], { shown: 9, ...detail })
      await row.click()
      await confirm.waitFor()
      assert.deepEqual(bought, [])
    }

    await suite.test('the links of one domain start with one click for the shown price', async () => {
      const value = offer([9])
      await play([value], { shown: 9 })
      await row.click()
      await finished()
      assert.deepEqual(asked, [{ domain, packages: ['links'], referrer }])
      assert.deepEqual(bought, [consentOf(value)])
      assert.deepEqual(quiet, ['9'])
      assert.equal(await dialog.count(), 0)
      // A lower price than shown needs no question either. The header names what was shown.
      await play([offer([4])], { shown: 9 })
      await row.click()
      await finished()
      assert.deepEqual(quiet, ['9'])
    })
    await suite.test('a refused quiet start asks once and sends the same orders again', async () => {
      const value = offer([9])
      await play([value], { shown: 9 })
      replies[0] = 'conflict'
      await row.click()
      await confirm.waitFor()
      assert.match(await confirm.innerText(), /0,09\s€/)
      await confirm.click()
      await finished(2)
      assert.deepEqual(quiet, ['9', undefined])
      assert.deepEqual(bought, [consentOf(value), consentOf(value)])
    })
    await suite.test('a higher price, 10 cents or another preference need a confirmation', async () => {
      await openRow(offer([10]))
      assert.match(await confirm.innerText(), /0,10\s€/)
      await confirm.click()
      await finished()
      assert.deepEqual(quiet, [undefined])
      const wide = { quiet: true, limitCents: 100 }
      await openRow(offer([10]), { shown: 10, preference: wide })
      await openRow(offer([9]), { preference: { quiet: false, limitCents: 10 } })
      await openRow(offer([9]), { preference: { quiet: true, limitCents: 9 } })
      await openRow(offer([9]), { preference: null })
      // Switched off between the click and the offer.
      const pause = Promise.withResolvers<void>()
      await play([offer([9])], { shown: 9 })
      delayed = pause.promise
      await row.click()
      await page.locator('main[data-pending="' + referrer + '"]').waitFor()
      await page.evaluate('window.quiet(false)')
      pause.resolve()
      await confirm.waitFor()
      assert.deepEqual(bought, [])
    })
    await suite.test(
      'an own supplier account confirms euros and finds its invoice in the tip',
      async () => {
        await openRow(
          offer([12], { payer: 'supplier', currency: 'EUR', supplierUsd: '0.13', availableCents: null }),
        )
        assert.match(await confirm.innerText(), /0,12\s€/)
        await dialog.locator('[aria-description*="0,13 USD"]').first().waitFor()
      },
    )
    await suite.test('expiry, missing balance or a spent limit disable the purchase', async () => {
      const fresh = offer([12])
      await play([offer([12], { expiresAt: 5 }), fresh], { shown: 12 })
      await row.click()
      await dialog.getByText('Der Preis ist abgelaufen.').waitFor()
      assert.ok(await confirm.isDisabled())
      await dialog.getByRole('button', { name: 'Preis neu berechnen' }).click()
      await dialog.getByText('Der Preis ist abgelaufen.').waitFor({ state: 'detached' })
      await confirm.click()
      await finished()
      assert.deepEqual(bought, [consentOf(fresh)])
      await openRow(offer([12], { state: 'insufficient_funds', availableCents: 5, orders: [] }), {
        shown: 12,
      })
      await dialog.getByText(/^Es fehlen 0,07\s€ Guthaben\.$/).waitFor()
      assert.ok(await confirm.isDisabled())
      await openRow(offer([12], { state: 'limit_reached', orders: [] }), { shown: 12 })
      await dialog.getByText('Dein Limit reicht dafür nicht.').waitFor()
      assert.ok(await confirm.isDisabled())
    })
    await suite.test('nothing is ordered when everything is there already', async () => {
      const nothing = offer([], {
        ...{ state: 'nothing_to_buy', expiresAt: null },
        reused: { count: 1, oldestAt: null, newestAt: null },
      })
      await play([nothing], { shown: 9 })
      await row.click()
      await finished()
      assert.equal(await dialog.count(), 0)
      await play([nothing], { prices })
      await next.click()
      await dialog.getByText('Alles ist frisch. Es kostet nichts.').waitFor()
      await dialog.getByRole('button', { name: 'Fertig' }).click()
      await finished()
      assert.deepEqual(bought, [])
    })
    await suite.test('packages are bought in one order with exactly the displayed offer', async () => {
      const value = offer([12, 9])
      await play([value], { prices })
      assert.match(await dialog.locator('.ln-sum').innerText(), /0,21\s€/)
      assert.deepEqual(asked, [])
      await next.click()
      await confirm.waitFor()
      assert.match(await confirm.innerText(), /0,21\s€/)
      await confirm.click()
      await finished()
      assert.deepEqual(asked, [{ domain, packages: ['overview', 'links'] }])
      assert.deepEqual(bought, [consentOf(value)])
      assert.deepEqual(quiet, [undefined])
      assert.equal(await page.locator('main').getAttribute('data-open'), 'false')
      // Below 10 cents the window still asks, because it was opened to choose.
      await play([offer([9])], { prices, first: 'links' })
      await next.click()
      await confirm.waitFor()
      assert.deepEqual(asked, [{ domain, packages: ['links'] }])
      assert.deepEqual(bought, [])
    })
    await suite.test('a changed choice never buys the offer of the previous one', async () => {
      const [before, after] = [offer([12, 9]), offer([12])]
      const pause = Promise.withResolvers<void>()
      await play([before, after], { prices })
      delayed = pause.promise
      await next.click()
      await dialog.getByText('Preis wird berechnet').waitFor()
      assert.ok(await dialog.getByRole('button', { name: /^(Daten holen|Holen)/ }).isDisabled())
      await dialog.getByRole('button', { name: 'Zurück' }).click()
      await dialog.locator('.ln-pack').filter({ hasText: 'Links' }).last().waitFor()
      const links = dialog.locator('.ln-pack').nth(1).getByRole('checkbox')
      assert.ok(await links.isChecked())
      await links.uncheck()
      await next.click()
      pause.resolve()
      await confirm.waitFor()
      assert.match(await confirm.innerText(), /0,12\s€/)
      assert.deepEqual(
        asked.map((wish) => wish.packages),
        [['overview', 'links'], ['overview']],
      )
      await confirm.click()
      await finished()
      assert.deepEqual(bought, [consentOf(after)])
    })
    await suite.test('a lost reply repeats the same orders and never asks for new ones', async () => {
      const value = offer([12, 9])
      await play([value], { prices })
      replies[0] = 'network'
      await next.click()
      await confirm.click()
      await dialog.getByRole('alert').first().waitFor()
      await confirm.click()
      await page.locator('main[data-open="false"]').waitFor({ state: 'attached' })
      assert.deepEqual(bought, [consentOf(value), consentOf(value)])
      assert.equal(asked.length, 1)
    })
    await suite.test(
      'a refusal after the confirmation is explained and orders nothing else',
      async () => {
        const value = offer([12, 9])
        await play([value], { prices })
        replies[0] = 'limit_reached'
        await next.click()
        await confirm.click()
        await dialog.getByRole('button', { name: 'Grenzen unter Guthaben' }).waitFor()
        assert.ok(await confirm.isDisabled())
        await play([value], { prices })
        replies[0] = 'forbidden'
        await next.click()
        await confirm.click()
        // The right is gone, so the whole page reads the access again.
        await page.locator('body[data-restarted]').waitFor({ state: 'attached' })
        assert.equal(bought.length, 1)
      },
    )
  })
})
