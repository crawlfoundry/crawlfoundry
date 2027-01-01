import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { withComponent } from './component-page.ts'
import {
  ConfirmDiscovery,
  DiscoveryPreview,
  DiscoveryPrice,
  DiscoveryQuote,
  FanoutModels,
  QuoteDiscovery,
} from '@crawlfoundry/contracts/keyword-discovery'

// The browser uses the actual query hooks, HTTP client, purchase and confirmation
// controls. Every request is intercepted, including the discovery price reads.
await test('Discovery charges only the reviewed price after an explicit click', async (t) => {
  const component = `
        import {createRoot} from 'react-dom/client'
        import {QueryClient,QueryClientProvider} from '@tanstack/react-query'
        import {PageContext} from './context.ts'
        import {translator} from './messages.ts'
        import {useDiscovery,usePrice} from './keyword-discovery-data.ts'
        import {usePurchases} from './keyword-discovery-buy.tsx'
        import {SharedWordsProvider} from '@crawlfoundry/ui'
        import {ActionBar} from './keyword-discovery-actions.tsx'
        const page={data:{identity:{session:'test'}},site:{workspaceId:'${randomUUID()}',accessRevision:'one',canStart:true},generation:1,locale:'de',path:'/keywords',search:{},t:translator('de'),feed:{getSnapshot:()=>({generation:1})}}
        const run={id:'${randomUUID()}',number:7,state:'ready',candidates:1,measured:0,market:'DE',language:'de',seeds:['Rosen'],name:null,pinned:false}
        const town={place:undefined,shown:undefined,choice:null,button:null,note:null,notice:null,dialog:null,buy:undefined}
        const root=createRoot(document.body)
        const key=['account','test',1]
        function Controls({request,index,filtered}) {
          const discovery=useDiscovery(), purchases=usePurchases(discovery,run)
          const price=usePrice(discovery,run,filtered||request.kind==='competitor'?undefined:request)
          return <main data-busy={purchases.busy} data-index={index}>
            {filtered?<ActionBar discovery={discovery} run={run} purchases={purchases} known={new Map()} town={town}
              query={{exact:'Rosen',page:3}} selection={{all:true,keys:[],except:[]}} total={1} />:
              <button onClick={()=>purchases.start(request,price.data)}>Buy {price.data?.maximumCents}</button>}
            {purchases.elements}
          </main>
        }
        window.addEventListener('scenario',({detail})=>{
          const cache=new QueryClient()
          window.preference=quiet=>cache.setQueryData(key,{purchases:{quiet,limitCents:10}})
          window.invalidate=()=>cache.invalidateQueries({queryKey:key,refetchType:'none'})
          window.refetch=()=>{void cache.fetchQuery({queryKey:key,queryFn:()=>new Promise(()=>{})})}
          window.preference(detail.quiet)
          root.render(<QueryClientProvider client={cache} key={detail.index}><PageContext.Provider value={page}>
            <SharedWordsProvider value={{steps:{back:'Zurück',next:'Weiter',cancel:'Abbrechen',at:(at,of)=>'Schritt '+at+' von '+of}}}><Controls {...detail}/></SharedWordsProvider>
          </PageContext.Provider></QueryClientProvider>)
        })
  `
  await withComponent(component, async (page, mount, errors) => {
    page.setDefaultTimeout(20_000)
    let cents = 3,
      index = 0,
      reads = 0,
      quotes = 0
    let remaining = 100,
      changed = false,
      free = false,
      pending = false,
      lost = false
    let paused: Promise<void> | undefined
    let refused = false
    // What the server answers instead of a price.
    let refusal: 'not_configured' | 'unavailable' | undefined
    const orders: { id: string; cents: number; key: string | undefined; quiet: string | undefined }[] =
      []
    let kind: QuoteDiscovery['kind'] = 'metrics'
    const selections: QuoteDiscovery[] = []
    function preview() {
      const paid = !free && !pending
      const cost = paid ? cents : 0
      const externalUsd = String(cost / 100)
      const short = remaining < cost
      const daily = {
        scope: 'organization',
        period: 'daily',
        maximumCents: remaining,
        usedCents: 0,
        canRaise: false,
        resetsAt: null,
      }
      return DiscoveryPreview.parse({
        previewId: String(cost).padStart(64, '0'),
        run: 7,
        kind,
        reused: free ? 1 : 0,
        purchased: paid ? 1 : 0,
        subjects: kind === 'related' ? ['Rosen'] : [],
        lines: paid ? [{ id: kind, quantity: 1, unitPrice: externalUsd, currency: 'USD' }] : [],
        maximumCents: cost,
        payer: 'operator',
        walletCents: 0,
        externalUsd: paid ? externalUsd : null,
        eurPerUsd: paid ? '1' : null,
        priceVersion: 1,
        createdAt: Date.now(),
        expiresAt: Date.now() + 600000,
        budget: { remainingCents: remaining, limits: [daily] },
        blocked: pending ? 'pending' : short ? 'budget' : null,
        blocking: short ? daily : null,
      })
    }
    await page.route('**/*', async (route) => {
      const req = route.request()
      const path = new URL(req.url()).pathname
      if (path === '/')
        return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' })
      // The dialog names the highest price before a domain is chosen.
      if (path.endsWith('/price')) {
        const { kind, lines, budget, blocked, blocking, ...rest } = preview()
        const { maximumCents, externalUsd, eurPerUsd, priceVersion } = rest
        return route.fulfill({
          json: DiscoveryPrice.parse({
            ...{ kind, maximumCents, lines, externalUsd, eurPerUsd, priceVersion },
            ...{ budget, blocked, blocking },
          }),
        })
      }
      if (path.endsWith('/competitors'))
        return route.fulfill({ json: { domain: 'rosen.example', competitors: [] } })
      if (path.endsWith('/fanout-models') && req.method() === 'GET')
        return route.fulfill({ json: FanoutModels.parse({ models: [] }) })
      if (path.endsWith('/orders')) {
        if (req.method() === 'GET') return route.fulfill({ json: { run: 7, orders: [] } })
        const order = ConfirmDiscovery.parse(req.postDataJSON())
        const quiet = req.headers()['x-crawl-quiet-cents']
        orders.push({
          id: order.id,
          cents: order.maximumCents,
          key: req.headers()['idempotency-key'],
          quiet,
        })
        if (refused && quiet)
          return route.fulfill({ status: 409, json: { error: 'conflict', requestId: randomUUID() } })
        if (lost) return route.abort()
        return route.fulfill({
          json: {
            id: order.id,
            run: 7,
            kind,
            state: 'queued',
            maximumCents: order.maximumCents,
            chargedCents: null,
            heldCents: 0,
            heldUntil: null,
            found: 0,
            createdAt: Date.now(),
            acceptedAt: Date.now(),
            finishedAt: null,
            issue: null,
          },
        })
      }
      if (path.endsWith('/preview')) {
        selections.push(QuoteDiscovery.parse(req.postDataJSON()))
        reads++
        return route.fulfill({ json: preview() })
      }
      if (path.endsWith('/quotes')) {
        selections.push(QuoteDiscovery.parse(req.postDataJSON()))
        quotes++
        await paused
        if (refusal)
          return route.fulfill({
            status: refusal === 'unavailable' ? 503 : 409,
            json: { error: refusal, requestId: randomUUID() },
          })
        const value = preview()
        if (!free && (req.headers()['x-crawl-discovery-preview'] !== value.previewId || value.blocked))
          return route.fulfill({ status: 409, json: { error: 'conflict', requestId: randomUUID() } })
        return route.fulfill({
          json: DiscoveryQuote.parse({ ...value, id: randomUUID(), priceVersion: changed ? 2 : 1 }),
        })
      }
      errors.push(path)
      await route.abort()
    })
    await page.goto('http://localhost/')
    await mount()
    const start = page.getByRole('button', { name: 'Buy 3' })
    const dialog = page.getByRole('dialog')
    const confirm = dialog.getByRole('button', { name: /Für .* laden/ })
    const ready = () => page.locator('main[data-busy="false"]').waitFor()
    const setup = async (next: QuoteDiscovery['kind'] = 'metrics', quiet = true, filtered = false) => {
      reads = quotes = 0
      orders.length = 0
      selections.length = 0
      remaining = 100
      changed = free = pending = lost = refused = false
      refusal = undefined
      paused = undefined
      cents = 3
      kind = next
      const request = next === 'related' ? { kind: next, modes: ['ideas'] } : { kind: next }
      await page.evaluate((detail) => window.dispatchEvent(new CustomEvent('scenario', { detail })), {
        index: ++index,
        request,
        quiet,
        filtered,
      })
      await page.locator('main[data-index="' + index + '"]').waitFor()
      if (next !== 'competitor' && !filtered) await start.waitFor()
    }
    await t.test('3 cents on load create no quote, a jump to 4 cents needs new consent', async () => {
      await setup()
      assert.deepEqual([reads, quotes, orders.length], [1, 0, 0])
      cents = 4
      await start.click()
      assert.match(await confirm.innerText(), /0,04/)
      await dialog.locator('[aria-description*="1 USD = 1 EUR"]').first().waitFor()
      assert.doesNotMatch(await dialog.innerText(), /USD/)
      assert.equal(orders.length, 0)
      await confirm.click()
      await dialog.waitFor({ state: 'detached' })
      assert.deepEqual(
        orders.map((o) => o.cents),
        [4],
      )
    })
    await t.test('a competing purchase replaces the stale price with a loading message', async () => {
      await setup('metrics', false)
      await start.click()
      await confirm.waitFor()
      pending = true
      await confirm.click()
      await dialog.getByText('Kennzahlen werden bereits geladen').waitFor()
      assert.equal(await confirm.count(), 0)
      assert.equal(await dialog.getByRole('button', { name: 'Kostenlos laden' }).count(), 0)
      assert.deepEqual([quotes, orders.length], [1, 0])
    })
    await t.test('unchanged metrics and related keywords still start directly', async () => {
      for (const product of ['metrics', 'related'] as const) {
        await setup(product)
        await start.click()
        await ready()
        assert.deepEqual([quotes, orders.length, orders[0]?.cents], [1, 1, 3])
        assert.equal(orders[0]?.quiet, '3')
        assert.equal(await dialog.count(), 0)
      }
    })
    await t.test(
      'a refusal from another session asks for manual approval without a quiet header',
      async () => {
        await setup()
        refused = true
        await start.click()
        await confirm.waitFor()
        assert.deepEqual(
          orders.map((order) => order.quiet),
          ['3'],
        )
        await confirm.click()
        await dialog.waitFor({ state: 'detached' })
        assert.deepEqual(
          orders.map((order) => order.quiet),
          ['3', undefined],
        )
      },
    )
    await t.test('a missing data source opens its hint, an outage only offers another try', async () => {
      const hint = page.getByRole('dialog', { name: 'Käufe nicht verfügbar' })
      for (const quiet of [true, false]) {
        await setup('metrics', quiet)
        refusal = 'not_configured'
        await start.click()
        if (!quiet) await confirm.click()
        await hint.getByText(/keine Marktdaten gekauft werden/).waitFor()
        assert.equal(await page.getByRole('alert').count(), 0)
        assert.equal(await dialog.count(), 1)
        await hint.getByRole('button', { name: 'Schließen' }).last().click()
        await hint.waitFor({ state: 'detached' })
        assert.equal(orders.length, 0)
      }
      await setup()
      refusal = 'unavailable'
      await start.click()
      await page
        .getByRole('alert')
        .getByText(/antwortet nicht/)
        .waitFor()
      assert.equal(await dialog.count(), 0)
      assert.equal(orders.length, 0)
      const refreshed = page.waitForResponse('**/preview')
      await page.getByRole('button', { name: 'Preis kostenlos erneut prüfen' }).click()
      await refreshed
      await start.waitFor()
      assert.deepEqual([reads, quotes, orders.length], [2, 1, 0])

      await setup('metrics', false)
      refusal = 'unavailable'
      await start.click()
      await confirm.click()
      const retry = dialog.getByRole('button', { name: 'Preis kostenlos erneut prüfen' })
      await retry.waitFor()
      assert.ok(await confirm.isDisabled())
      const rechecked = page.waitForResponse('**/preview')
      await retry.click()
      await rechecked
      await confirm.and(page.locator(':enabled')).waitFor()
      assert.deepEqual([reads, quotes, orders.length], [2, 1, 0])
      await page.keyboard.press('Escape')
    })
    await t.test('invalidated and refreshing account data cannot grant permission', async () => {
      for (const action of ['invalidate', 'refetch'] as const) {
        await setup()
        await page.evaluate((name) => {
          const controls = window as Window & typeof globalThis & Record<typeof name, () => void>
          controls[name]()
        }, action)
        await start.click()
        await confirm.waitFor()
        assert.equal(quotes, 0)
        assert.equal(orders.length, 0)
        await page.keyboard.press('Escape')
      }
    })
    await t.test('all filtered results bind both reads and purchases to the active filter', async () => {
      await setup('metrics', true, true)
      const more = page.getByRole('button', { name: 'Weitere Aktionen' })
      if (await more.isVisible()) await more.click()
      await page
        .getByRole('button', { name: /Kennzahlen.*0,03/ })
        .or(page.getByRole('menuitem', { name: /Kennzahlen.*0,03/ }))
        .click()
      await ready()
      const request = QuoteDiscovery.parse({ kind: 'metrics', filter: { exact: 'Rosen', page: 1 } })
      const related = QuoteDiscovery.parse({
        kind: 'related',
        modes: ['related', 'suggestions', 'ideas'],
        filter: { exact: 'Rosen', page: 1 },
      })
      // The finished purchase reads the prices again for free. It buys once.
      for (const [kind, wanted] of [
        ['metrics', request],
        ['related', related],
      ] as const) {
        const read = selections.filter((s) => s.kind === kind)
        assert.ok(read.length > 0)
        for (const one of read) assert.deepEqual(one, wanted)
      }
      assert.equal(quotes, 1)
      assert.equal(orders.length, 1)
    })
    await t.test(
      'changed version, newly exhausted daily limit and revoked quiet preference prevent payment',
      async () => {
        for (const reason of ['version', 'budget', 'preference']) {
          await setup()
          if (reason === 'version') changed = true
          if (reason === 'budget') remaining = 2
          const hold = Promise.withResolvers<void>()
          paused = hold.promise
          await start.click()
          if (reason === 'preference')
            await page.evaluate(() =>
              (
                window as Window & typeof globalThis & { preference: (quiet: boolean) => void }
              ).preference(false),
            )
          hold.resolve()
          await dialog.waitFor()
          await dialog.locator('.kd-price').waitFor()
          // The price stays in view, but nothing can be bought before the limit is raised.
          if (reason === 'budget') assert.ok(await confirm.isDisabled())
          assert.equal(orders.length, 0, reason)
          await page.keyboard.press('Escape')
        }
      },
    )
    await t.test('an unavailable competitor price can only be checked again', async () => {
      await setup('competitor')
      await page.route('**/preview', (route) => route.abort(), { times: 1 })
      await page.getByRole('button', { name: 'Buy', exact: true }).click()
      await dialog.getByLabel('Domain des Wettbewerbers').fill('other.example')
      await dialog.getByRole('button', { name: 'Weiter' }).click()
      const retry = dialog.getByRole('button', { name: 'Preis kostenlos erneut prüfen' })
      await retry.waitFor()
      assert.ok(await dialog.getByRole('button', { name: 'Keywords laden' }).isDisabled())
      await retry.click()
      await confirm.waitFor()
      assert.deepEqual([reads, quotes, orders.length], [1, 0, 0])
      await confirm.click()
      await dialog.waitFor({ state: 'detached' })
      assert.deepEqual([quotes, orders.length], [1, 1])
    })
    await t.test('newly free results cost nothing and a competitor preview only reads', async () => {
      await setup()
      free = true
      await start.click()
      await ready()
      assert.equal(orders.length, 0)
      await setup('competitor')
      free = true
      await page.getByRole('button', { name: 'Buy', exact: true }).click()
      await dialog.getByLabel('Domain des Wettbewerbers').fill('other.example')
      await dialog.getByRole('button', { name: 'Weiter' }).click()
      const load = dialog.getByRole('button', { name: 'Kostenlos laden' })
      await load.waitFor()
      assert.equal(quotes, 0)
      await load.click()
      await dialog.waitFor({ state: 'detached' })
      assert.deepEqual([quotes, orders.length], [1, 0])
    })
    await t.test('loss of confirmation reuses the same order and idempotency key', async () => {
      await setup('metrics', false)
      await start.click()
      await confirm.waitFor()
      assert.equal(quotes, 0)
      lost = true
      await confirm.click()
      await dialog.getByRole('alert').waitFor()
      lost = false
      await confirm.click()
      await dialog.waitFor({ state: 'detached' })
      assert.equal(quotes, 1)
      assert.equal(orders.length, 2)
      assert.ok(orders[0]?.key)
      assert.equal(orders[0].quiet, undefined)
      assert.deepEqual(orders[0], orders[1])
    })
    await t.test(
      'manual review after a lost direct receipt keeps the same idempotency key',
      async () => {
        await setup()
        lost = true
        await start.click()
        await page.getByRole('alert').waitFor()
        await page.evaluate(() =>
          (window as Window & typeof globalThis & { preference: (quiet: boolean) => void }).preference(
            false,
          ),
        )
        lost = false
        await start.click()
        await confirm.click()
        await dialog.waitFor({ state: 'detached' })
        assert.equal(quotes, 1)
        assert.ok(orders[0]?.key)
        assert.deepEqual(orders[1], { ...orders[0], quiet: undefined })
      },
    )
  })
})
