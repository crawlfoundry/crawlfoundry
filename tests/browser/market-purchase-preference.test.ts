import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { withComponent } from './component-page.ts'
import { ConfirmMarket } from '@crawlfoundry/contracts/market-orders'

// Both paths can buy these two modules. Update the account cache at the quote
// or receipt boundary to exercise a change between the click and the next order.
await test('small competitor and backlink purchases honor the current account preference', async (t) => {
  const workspaceId = randomUUID()
  const domain = 'shop.example'
  const component = `
        import {createRoot} from 'react-dom/client'
        import {QueryClient,QueryClientProvider} from '@tanstack/react-query'
        import {PageContext} from './context.ts'
        import {translator} from './messages.ts'
        import {accountKey} from './purchase-preference.ts'
        import {sideOf} from './competitors-data.ts'
        import {useBuy} from './competitors-buy.tsx'
        import {useFetch,FetchButton,ReviewDialog} from './backlinks-purchase.tsx'
        const root = createRoot(document.body)
        const workspaceId = '${workspaceId}', domain = '${domain}'
        const site = {workspaceId,domain,accessRevision:'one',organization:'Test'}
        const market = {engine:'google',market:'DE',language:'de',device:'desktop',location:null}
        const feed = {getSnapshot:()=>({generation:1}),refresh(){},restart(){}}
        function Competitors({parts}) {
          const prices={workspaceId,canManage:true,canBuy:true,items:parts}
          const buyer=useBuy({prices,market,period:{from:new Date().toISOString().slice(0,10)},
            sides:[sideOf({host:domain,own:true,label:null},0)],gapDomain:domain,stored:()=>undefined,done(){}})
          return <main data-busy={buyer.busy}>
            <button onClick={()=>buyer.start(parts)}>Buy</button>{buyer.notice}{buyer.dialog}
          </main>
        }
        function Backlinks({parts}) {
          const maximumCents=parts.reduce((sum,p)=>sum+p.maximumCents,0)
          const prices={workspaceId,market,domain,canBuy:true,direct:false,withheld:[],
            sources:[{id:'profile',parts,maximumCents,rows:null,detail:[]}]}
          const fetch=useFetch({domain},prices,()=>{})
          return <main data-busy={fetch.pending}>
            <FetchButton fetch={fetch}/>{fetch.problem}<ReviewDialog fetch={fetch}/>
          </main>
        }
        window.addEventListener('scenario',({detail:{path,reason,index}})=>{
          sessionStorage.clear()
          const cache=new QueryClient()
          const key=accountKey('test',1)
          const set=(quiet,limitCents=10)=>cache.setQueryData(key,{purchases:{quiet,limitCents}})
          // A first read still has no data. The display default must not authorize a purchase.
          if(reason==='pending') cache.setQueryDefaults(key,{enabled:false})
          else set(reason!=='off',reason==='limit'?6:reason==='cap'?100:10)
          const parts=['linkHistory','linkTotals'].map((module,i)=>({
            domain,module,maximumCents:reason==='cap'?5:3,rows:100,previewId:String(i).repeat(64),
          }))
          const quotes=new Map()
          const client={
            async quoteMarket(request) {
              const {rows,maximumCents}=parts.find(p=>p.module===request.report.type)
              const quote={id:crypto.randomUUID(),kind:'marketLinks',host:'supplier.example',domain,
                report:request.report,simulated:true,rows,maximumCents,priceVersion:1,matchesPreview:true,
                availableCents:100,expiresAt:Date.now()+60000,documentId:null,pending:false}
              quotes.set(quote.id,quote)
              if(reason==='offer') set(false)
              return quote
            },
            async buyMarket(consent, quietCents) {
              const quote = quotes.get(consent.id)
              await window.record(consent, quote.report.type, quietCents)
              if(reason==='receipt') set(false)
              return {...quote,state:'queued',chargedCents:null,acceptedAt:Date.now()}
            },
          }
          const page={client,feed,generation:1,data:{identity:{session:'test'}},site,locale:'de',t:translator('de'),path,search:{}}
          const Controls=path==='competitors'?Competitors:Backlinks
          root.render(<QueryClientProvider client={cache} key={index}><PageContext.Provider value={page}>
            <div data-index={index}><Controls parts={parts}/></div>
          </PageContext.Provider></QueryClientProvider>)
        })
  `
  await withComponent(component, async (page, mount, errors) => {
    page.setDefaultTimeout(20_000)
    await page.route('**/*', async (route) => {
      const path = new URL(route.request().url()).pathname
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
      errors.push(path)
      await route.abort()
    })
    const bought: { order: ConfirmMarket; module: string; quietCents: number | undefined }[] = []
    await page.exposeFunction('record', (input: unknown, module: string, quietCents?: number) =>
      bought.push({ order: ConfirmMarket.parse(input), module, quietCents }),
    )
    await page.goto('http://127.0.0.1/')
    await mount()
    let index = 0
    for (const path of ['competitors', 'backlinks']) {
      for (const reason of ['off', 'pending', 'limit', 'cap', 'offer', 'receipt', 'allowed']) {
        await t.test(path + ' / ' + reason, async () => {
          bought.length = 0
          await page.evaluate(
            (detail) => {
              window.dispatchEvent(new CustomEvent('scenario', { detail }))
            },
            { path, reason, index: ++index },
          )
          const main = page.locator('[data-index="' + index + '"] main')
          await main.getByRole('button', { name: /^(Buy|Abrufen ·)/ }).click()
          const dialog = page.getByRole('dialog')
          if (reason !== 'allowed') {
            await dialog.waitFor()
            const partial = reason === 'receipt'
            assert.deepEqual(
              bought.map((o) => o.order.maximumCents),
              partial ? [3] : [],
            )
            const name = partial ? /^Für 0,03\s*€ (abrufen|kaufen)$/ : /^Für .* (abrufen|kaufen)$/
            await dialog.getByRole('button', { name }).click()
          }
          await page.locator('[data-index="' + index + '"] main[data-busy="false"]').waitFor()
          assert.equal(await dialog.count(), 0)
          assert.deepEqual(bought.map((o) => o.module).sort(), ['linkHistory', 'linkTotals'])
          assert.deepEqual(
            bought.map((o) => o.order.maximumCents),
            reason === 'cap' ? [5, 5] : [3, 3],
          )
          assert.deepEqual(
            bought.map((o) => o.quietCents),
            reason === 'allowed'
              ? [6, 6]
              : reason === 'receipt'
                ? [6, undefined]
                : [undefined, undefined],
          )
        })
      }
    }
  })
})
