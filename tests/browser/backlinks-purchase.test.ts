import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { withComponent } from './component-page.ts'
import { BacklinkPrices } from '@crawlfoundry/contracts/backlinks'
import { QuoteMarket } from '@crawlfoundry/contracts/market-library'
import { SuppliedData, type DataSources } from '@crawlfoundry/contracts/data-suppliers'
import { ConfirmMarket, MarketOrder, MarketQuote } from '@crawlfoundry/contracts/market-orders'

const workspaceId = randomUUID()
const domain = 'rosen.example'
const market = { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null }

function preview(cents = [1, 2, 3], direct = true) {
  const part = (module: string, i: number) => ({
    module,
    domain,
    rows: 100,
    maximumCents: cents[i],
    previewId: String(i).repeat(64),
  })
  return BacklinkPrices.parse({
    workspaceId,
    domain,
    market,
    canBuy: true,
    direct,
    withheld: [],
    sources: [
      {
        id: 'profile',
        parts: [part('linkDays', 0), part('linkChanges', 1)],
        rows: null,
        maximumCents: cents[0]! + cents[1]!,
        detail: [],
      },
      { id: 'links', parts: [part('links', 2)], rows: 100, maximumCents: cents[2], detail: [] },
    ],
  })
}
// Only one supplier is connected, so nothing here offers a second one.
const sources: DataSources = {
  second: false,
  kinds: SuppliedData.options.map((kind) => ({ kind, leading: 'dataforseo', own: null })),
}
function invoice(cents: number) {
  const externalUsd = String(cents / 100)
  return { baseUsd: externalUsd, rowUsd: '0', externalUsd, eurPerUsd: '1' }
}

// Exercise the actual entry, partial-fetch and confirmation controls. All
// requests end in local fixtures, including the opened-surface acknowledgement.
await test('backlink purchases bind every order to the displayed scope and spending limit', async (suite) => {
  const component = `
      import {useState} from 'react'
      import {createRoot} from 'react-dom/client'
      import {QueryClient,QueryClientProvider} from '@tanstack/react-query'
      import {PageContext} from './context.ts'
      import {translator} from './messages.ts'
      import {workspaceApi} from './api.ts'
      import {BacklinkEntry} from './backlinks-entry.tsx'
      import {useFetch,FetchButton,FillLine,ReviewDialog,dailyParts} from './backlinks-purchase.tsx'
      const root=createRoot(document.body)
      const cache=new QueryClient({defaultOptions:{queries:{staleTime:Infinity}}})
      cache.setQueryData(['account','test',1],{purchases:{quiet:true,limitCents:10}})
      const site={workspaceId:'${workspaceId}',accessRevision:'one',revision:1,domain:'${domain}',organization:'Test'}
      const base=['feature',1,site.workspaceId,site.accessRevision,site.revision]
      for (const key of ['backlinks-view','backlinks-merged'])cache.setQueryDefaults([...base,key],{initialData:null})
      cache.setQueryDefaults([...base,'backlinks-checks'],{initialData:{checks:[],rivals:[]}})
      const feed={getSnapshot:()=>({generation:1}),refresh(){},restart(){}}
      const client={...workspaceApi('test',site),quoteMarket:window.quote}
      const page={client,feed,generation:1,data:{identity:{session:'test'}},site,locale:'de',t:translator('de'),path:'/backlinks',search:{}}
      function Controls({prices,round}){
        const [draft,setDraft]=useState(site.domain)
        const fetch=useFetch({domain:site.domain,draft},prices,()=>{})
        const view={domain:site.domain,course:{unit:'month'},modules:{},failed:[]}
        return <main data-round={round} data-pending={fetch.pending} data-wait={fetch.waiting}>
          <input value={draft} onChange={event=>setDraft(event.target.value)} />
          <FetchButton fetch={fetch}/>
          <FillLine view={view} parts={dailyParts(view,prices)} fetch={fetch} daily/>
          {!fetch.review && fetch.origin==='page' && fetch.problem}
          <ReviewDialog fetch={fetch}/>
        </main>
      }
      window.addEventListener('preview',({detail})=>{
        sessionStorage.clear()
        if(detail.entry)cache.removeQueries({queryKey:[...base,'backlinks-prices']})
        root.render(<QueryClientProvider client={cache}><PageContext.Provider value={page}>
          {detail.entry ? <BacklinkEntry key={detail.round}/> : <Controls key={detail.round} {...detail}/>}
        </PageContext.Provider></QueryClientProvider>)
      })
  `
  await withComponent(component, async (page, mount, errors) => {
    page.setDefaultTimeout(20_000)
    let advertised = preview()
    await page.route('**/*', async (route) => {
      const path = new URL(route.request().url()).pathname
      if (path === '/')
        return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' })
      if (path.endsWith('/backlinks/prices')) {
        const headers = route.request().headers()
        if (
          headers['x-crawl-preview'] !== '1' ||
          headers['x-crawl-session'] !== 'test' ||
          headers['x-crawl-access'] !== 'one'
        )
          errors.push('missing preview or workspace headers')
        return route.fulfill({ json: advertised })
      }
      if (path.endsWith('/data-sources')) return route.fulfill({ json: sources })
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
      errors.push(path)
      await route.abort()
    })
    let offers: MarketQuote[] = []
    let replies: string[] = []
    let delayed: Promise<void> | undefined
    let renew = 0
    const requests: QuoteMarket[] = []
    const bought: ConfirmMarket[] = []
    const quiet: (string | undefined)[] = []
    await page.exposeFunction('quote', async (input: unknown) => {
      const request = QuoteMarket.parse(input)
      const index =
        request.report?.type === 'linkDays' ? 0 : request.report?.type === 'linkChanges' ? 1 : 2
      requests.push(request)
      await delayed
      return MarketQuote.parse(offers[index + renew])
    })
    await page.route('**/documents/buy-market', (route) => {
      const consent = ConfirmMarket.parse(route.request().postDataJSON())
      quiet.push(route.request().headers()['x-crawl-quiet-cents'])
      bought.push(consent)
      const q = offers.find((o) => o.id === consent.id)!
      const error = replies[bought.length - 1]
      if (error === 'network') return route.abort()
      if (error) return route.fulfill({ status: 409, json: { error, requestId: randomUUID() } })
      return route.fulfill({
        json: MarketOrder.parse({
          id: q.id,
          kind: q.kind,
          domain: q.domain,
          simulated: q.simulated,
          state: 'queued',
          maximumCents: q.maximumCents,
          chargedCents: null,
          acceptedAt: Date.now(),
          report: q.report,
          documentId: null,
          externalUsd: q.pricing?.externalUsd,
        }),
      })
    })
    // Purchases need crypto.randomUUID, which browsers offer on secure origins only.
    await page.goto('http://backlinks.localhost/')
    await mount()
    let round = 0
    const setup = async (prices = preview(), entry = false) => {
      advertised = prices
      requests.length = 0
      bought.length = 0
      quiet.length = 0
      replies = []
      delayed = undefined
      renew = 0
      offers = prices.sources
        .flatMap((s) => s.parts)
        .map((p) =>
          MarketQuote.parse({
            domain: p.domain,
            id: randomUUID(),
            rows: p.rows,
            priceVersion: 1,
            matchesPreview: true,
            maximumCents: p.maximumCents,
            kind: 'marketLinks',
            host: 'supplier.example',
            pending: false,
            simulated: !prices.direct,
            documentId: null,
            expiresAt: Date.now() + 60000,
            availableCents: 100,
            ...(prices.direct && { pricing: invoice(p.maximumCents) }),
            ...(p.module !== 'links' && { report: { type: p.module } }),
          }),
        )
      await page.evaluate(
        (detail) => {
          window.dispatchEvent(new CustomEvent('preview', { detail }))
        },
        { prices, entry, round: ++round },
      )
      if (!entry) await page.locator('main[data-round="' + round + '"]').waitFor()
    }
    const start = page.getByRole('button', { name: /^Abrufen ·/ })
    const partial = page.getByRole('button', { name: /^Tagesverlauf abrufen ·/ })
    const dialog = page.getByRole('dialog')
    const confirm = dialog.getByRole('button', { name: /^Für .* abrufen$/ })
    const done = () => page.locator('main[data-pending="false"]').waitFor()
    const wait = () => page.locator('main[data-wait="true"]').waitFor()
    const repriced = (index: number, cents: number) =>
      Object.assign(offers[index]!, { maximumCents: cents, pricing: invoice(cents) })
    await suite.test('the original 3-cent entry still starts without a dialog', async () => {
      await setup(preview([1, 1, 1]), true)
      const check = page.getByRole('button', { name: /^Prüfen · 0,03/ })
      await check.click()
      await page.waitForFunction((d) => sessionStorage.getItem('cf-backlinks-wait:' + d), domain)
      assert.ok(await check.isDisabled())
      assert.deepEqual(quiet, ['3', '3', '3'])
      assert.deepEqual(
        bought.map((o) => o.maximumCents),
        [1, 1, 1],
      )
      assert.equal(await dialog.count(), 0)
    })
    await suite.test(
      'a quiet refusal offers only unaccepted parts without a second charge',
      async () => {
        await setup()
        replies[1] = 'conflict'
        await start.click()
        assert.match(await confirm.innerText(), /0,05/)
        assert.deepEqual(quiet, ['6', '6'])
        await confirm.click()
        await dialog.waitFor({ state: 'hidden' })
        assert.deepEqual(quiet, ['6', '6', undefined, undefined])
        assert.deepEqual(
          bought.map((b) => b.id),
          [offers[0]!.id, offers[1]!.id, offers[1]!.id, offers[2]!.id],
        )
        const saved = await page.evaluate(
          (d) => sessionStorage.getItem('cf-backlinks-wait:' + d),
          domain,
        )
        assert.match(saved ?? '', /"modules":\["linkDays","linkChanges","links"\]/)
      },
    )
    await suite.test('the same entry cannot silently order 4 cents after displaying 3', async () => {
      await setup(preview([1, 1, 1]), true)
      repriced(0, 2)
      await page.getByRole('button', { name: /^Prüfen · 0,03/ }).click()
      assert.match(await confirm.innerText(), /0,04/)
      assert.deepEqual(bought, [])
      await page.keyboard.press('Escape')
    })
    await suite.test('unchanged 3-cent partial fetch starts only the displayed modules', async () => {
      await setup()
      assert.match(await partial.innerText(), /0,03/)
      await partial.click()
      await wait()
      assert.deepEqual(
        requests.map((r) => r.report?.type),
        ['linkDays', 'linkChanges'],
      )
      assert.ok(requests.every((r) => r.selection.domain === domain && r.rows === 100))
      assert.deepEqual(
        requests.map((r) => r.previewId),
        ['0'.repeat(64), '1'.repeat(64)],
      )
      assert.deepEqual(
        bought,
        offers.slice(0, 2).map((q) => ({
          id: q.id,
          priceVersion: 1,
          maximumCents: q.maximumCents,
          confirmed: true,
          externalUsd: q.pricing!.externalUsd,
          // Both parts belong to one purchase.
          bundle: { id: bought[0]!.bundle!.id, kind: 'links' },
        })),
      )
      assert.equal(await dialog.count(), 0)
    })
    await suite.test(
      'unchanged EUR cents still require consent for changed terms or legacy previews',
      async () => {
        for (const change of ['usd', 'rate', 'version', 'simulation', 'old prices', 'old quote']) {
          const prices = preview([1, 2, 3], change !== 'simulation')
          if (change === 'old prices') delete prices.sources[0]!.parts[0]!.previewId
          await setup(prices)
          for (const q of offers) {
            if (change === 'old quote') delete q.matchesPreview
            else if (change !== 'old prices') q.matchesPreview = false
            if (change === 'usd') {
              const usd = q.maximumCents === 1 ? '0.009' : '0.019'
              q.pricing = { ...q.pricing!, baseUsd: usd, externalUsd: usd }
            }
            if (change === 'rate') q.pricing!.eurPerUsd = '0.99'
            if (change === 'version') q.priceVersion++
            if (change === 'simulation') q.simulated = false
          }
          await partial.click()
          await dialog.getByText(/Menge oder Preis/).waitFor()
          assert.equal(bought.length, 0, change)
          if (change === 'usd') {
            assert.match(await confirm.innerText(), /0,03 USD/)
            await confirm.click()
            await wait()
            assert.deepEqual(
              bought.map((b) => b.externalUsd),
              ['0.009', '0.019'],
            )
          } else await page.keyboard.press('Escape')
        }
      },
    )
    await suite.test('a higher price below the threshold needs the new confirmation', async () => {
      await setup()
      repriced(0, 2)
      await partial.click()
      await dialog.getByText(/Menge oder Preis/).waitFor()
      assert.match(await confirm.innerText(), /0,04 USD/)
      assert.match(await dialog.innerText(), /Reservierung im Tagesbudget 0,04\s*€/)
      assert.equal(bought.length, 0)
      await confirm.click()
      await wait()
      assert.deepEqual(
        bought.map((b) => b.maximumCents),
        [2, 2],
      )
    })
    await suite.test(
      'equal total with new line prices, rows, payer or exactly 10 cents cannot auto-start',
      async () => {
        for (const change of ['lines', 'rows', 'payer', 'threshold']) {
          await setup(change === 'threshold' ? preview([2, 3, 5]) : preview())
          if (change === 'lines') {
            repriced(0, 2)
            repriced(1, 1)
          }
          if (change === 'rows') offers[1]!.rows = 50
          if (change === 'payer')
            for (const q of offers) {
              delete q.pricing
              q.simulated = true
            }
          await start.click()
          await confirm.waitFor()
          if (change === 'rows') assert.match(await dialog.innerText(), /50 Zeilen/)
          if (change === 'payer') assert.match(await dialog.innerText(), /Testabruf/)
          assert.equal(bought.length, 0)
          await page.keyboard.press('Escape')
        }
      },
    )
    await suite.test(
      'expiry or daily budget below the combined hold disables confirmation',
      async () => {
        for (const field of ['expiresAt', 'availableCents'] as const) {
          await setup()
          offers[1]![field] = 5
          await start.click()
          await confirm.waitFor()
          assert.ok(await confirm.isDisabled())
          assert.equal(bought.length, 0)
        }
      },
    )
    await suite.test(
      'different workspace, report, domain or a new draft invalidate the selection',
      async () => {
        await setup({ ...preview(), workspaceId: randomUUID() as BacklinkPrices['workspaceId'] })
        assert.ok(await start.isDisabled())
        for (const wrong of ['domain', 'module', 'draft']) {
          await setup()
          const pause = Promise.withResolvers<void>()
          if (wrong === 'domain') offers[0]!.domain = 'foreign.example'
          if (wrong === 'module') offers[0]!.report = { type: 'anchors' }
          if (wrong === 'draft') delayed = pause.promise
          await start.click()
          if (delayed) {
            await page.locator('main[data-pending="true"]').waitFor()
            await page.getByRole('textbox').fill('other.example')
            pause.resolve()
          }
          await done()
          assert.equal(bought.length, 0)
          assert.equal(await dialog.count(), 0)
        }
      },
    )
    await suite.test(
      'no duplicate purchase for cached or pending parts and no next purchase after a lost reply',
      async () => {
        await setup()
        for (const q of offers) {
          q.maximumCents = 0
          delete q.pricing
          if (q.report) q.pending = true
          else q.documentId = randomUUID() as MarketQuote['documentId']
        }
        await start.click()
        await wait()
        assert.equal(bought.length, 0)
        // The reused and already running parts need no new daily allowance.
        await setup()
        for (const q of offers.slice(0, 2)) {
          q.maximumCents = 0
          q.availableCents = 0
          q.pending = true
          delete q.pricing
        }
        await start.click()
        await confirm.click()
        await wait()
        assert.deepEqual(
          bought.map((o) => o.id),
          [offers[2]!.id],
        )
        for (const issue of ['network', 'limit_reached']) {
          await setup()
          replies[1] = issue
          await start.click()
          await wait()
          assert.equal(bought.length, 2)
          assert.ok(await page.getByRole('button', { name: /Wird abgerufen/ }).isDisabled())
          assert.match(
            await page.locator('main').innerText(),
            issue === 'network' ? /Bestätigung ist unklar/ : /Grenzen unter Guthaben/,
          )
        }
      },
    )
    await suite.test(
      'a refusal after confirmation leaves the previous order intact and prevents replay',
      async () => {
        await setup(preview([2, 3, 5]))
        replies[1] = 'limit_reached'
        await start.click()
        await confirm.click()
        await dialog.getByRole('button', { name: 'Grenzen unter Guthaben' }).waitFor()
        assert.ok(await confirm.isDisabled())
        assert.deepEqual(
          bought.map((o) => o.id),
          offers.slice(0, 2).map((o) => o.id),
        )
        const saved = await page.evaluate(
          (d) => sessionStorage.getItem('cf-backlinks-wait:' + d),
          domain,
        )
        assert.match(saved ?? '', /"modules":\["linkDays"\]/)
      },
    )
    await suite.test('a right refused after the first part stops the rest with a notice', async () => {
      await setup(preview([2, 3, 5]))
      replies[1] = 'forbidden'
      await start.click()
      await confirm.click()
      await page.getByText('Die weiteren Bereiche wurden nicht bestellt').waitFor()
      assert.deepEqual(
        bought.map((o) => o.id),
        offers.slice(0, 2).map((o) => o.id),
      )
      // Only the accepted part keeps running, and it stays locked against a second purchase.
      const saved = await page.evaluate((d) => sessionStorage.getItem('cf-backlinks-wait:' + d), domain)
      assert.match(saved ?? '', /"modules":\["linkDays"\]/)
      await wait()
    })
    await suite.test(
      'a price that moves after the first part needs a new confirmation and never buys that part again',
      async () => {
        await setup(preview([2, 3, 5]))
        const [first, ...open] = offers.map((o) => o.id)
        replies[1] = 'conflict'
        await start.click()
        await confirm.waitFor()
        // The new price list applies from here on. The open review keeps its own prices.
        const shown = offers
        offers = offers.map((o, i) => {
          const cents = i ? o.maximumCents + 1 : o.maximumCents
          return { ...o, id: randomUUID(), maximumCents: cents, pricing: invoice(cents) }
        })
        const renewed = offers
        offers = [...shown, ...renewed]
        const answer = requests.length
        renew = 3
        await confirm.click()
        await dialog.getByText(/Menge oder Preis/).waitFor()
        assert.match(await confirm.innerText(), /0,10 USD/)
        assert.ok(await confirm.isEnabled())
        assert.deepEqual(
          bought.map((o) => o.id),
          [first, open[0]],
        )
        assert.deepEqual(
          requests.slice(answer).map((r) => r.report?.type),
          ['linkChanges', undefined],
        )
        await confirm.click()
        await dialog.waitFor({ state: 'hidden' })
        assert.deepEqual(
          bought.slice(2).map((o) => [o.id, o.maximumCents]),
          renewed.slice(1).map((o) => [o.id, o.maximumCents]),
        )
        assert.ok(quiet.every((q) => q === undefined))
      },
    )
  })
})
