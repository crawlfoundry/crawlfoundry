import assert from 'node:assert/strict'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { discoveryRunner, finishPurchases, type DiscoveryDeps } from '@crawlfoundry/core'
import { installationMeter, providerHub } from '@crawlfoundry/core/provider-settings'
import type { ProviderRequest, Transport } from '@crawlfoundry/core/providers'
import type { Program } from './agent.ts'
import { priceReply } from './dataforseo-rates.ts'
import { buying, hosted, type Buying } from './purchases.ts'
import { decoded, monthsAgo, pastPages, resultPage, usualHits, type Sent } from './serp-supplier.ts'

// A Cloud whose result pages come from a simulated supplier. reply answers everything else.
export async function serpShop(
  resources: AsyncDisposableStack,
  reply?: (request: ProviderRequest) => string | undefined,
) {
  const { installation, profile, hosted: supplier, paid, agree: permit } = await hosted(resources)
  assert.ok(supplier)
  const requests: { path: string; keyword: string }[] = []
  const { rows } = await installation.admin.query<{ domain: string }>(
    'SELECT domain FROM app.workspace WHERE id=$1',
    [installation.fixture.a],
  )
  const domain = rows[0]?.domain ?? assert.fail()
  let ending: { at: string; db: typeof installation.worker } | undefined
  const dataforseo: Transport = (request) => {
    if (request.url.endsWith('/appendix/user_data')) return Promise.resolve(priceReply())
    const path = new URL(request.url).pathname
    if (ending && path.includes(ending.at)) finishPurchases(ending.db).catch(() => undefined)
    if (path.endsWith('id_list')) return Promise.reject(new Error('Kein Beleg'))
    const [sent] = JSON.parse(request.body ?? '[]') as Sent[]
    requests.push({ path, keyword: decoded(sent?.keyword ?? '') })
    const own = reply?.(request)
    if (own !== undefined) return Promise.resolve(own)
    const now = new Date()
    return Promise.resolve(
      path.includes('historical_serps')
        ? pastPages(
            request,
            Array.from({ length: 12 }, (_, n) => ({
              at: monthsAgo(n + 1, now),
              hits:
                n < 6 ? usualHits(domain) : [{ domain: 'www.rival.example' }, { domain: 'alt.example' }],
            })),
          )
        : resultPage(request, usualHits(domain)),
    )
  }
  const send = { dataforseo }
  const t = await buying(resources, {
    ...installation,
    options: { ...installation.options, discovery: { send } },
  })
  const hub = providerHub(t.worker, undefined, { hosted: { scope: profile, supplier: paid } })
  // What the server hands to the services a person uses in the browser.
  const research: DiscoveryDeps = {
    profile: () => hub.profile(),
    autocomplete: () => undefined,
    meter: installationMeter(t.app),
    hosted: hub.hosted,
    channel: () => 'cloud',
    send,
  }
  const runnerOf = (db: typeof t.worker) =>
    discoveryRunner(db, {
      profile: () => hub.profile(),
      supplier: hub.supplier,
      autocomplete: () => undefined,
      meter: installationMeter(db),
      receiptDelays: [],
      laterDelays: [0, 0],
      send,
    })
  const runner = runnerOf(t.worker)
  const drain = async () => {
    for (let i = 0; i < 60; i++) if (!(await runner.step())) return
    throw new Error('Result pages did not settle')
  }
  // A worker that is told to end as soon as it asks for this address.
  const stopAt = async (at: string) => {
    ending = { at, db: { ...t.worker } }
    await runnerOf(ending.db).step()
    ending = undefined
  }
  return { ...t, permit, domain, requests, research, drain, stopAt, ...asking(t) }
}
export function asking(t: Pick<Buying, 'server' | 'send' | 'data'>) {
  const ask = (program: Program, action: 'pages' | 'history', body: object, site?: string) =>
    program.channel === 'mcp'
      ? t.server.call(program, 'research_preview', {
          ...{ action: `serp_${action}`, ...body },
          ...(site && { site }),
        })
      : t.send(
          program,
          action === 'pages' ? '/serp-lookups/preview' : '/serp-history/preview',
          body,
          site,
        )
  const price = async (program: Program, action: 'pages' | 'history', body: object) =>
    t.data(PurchasePreview, await ask(program, action, body))
  return { ask, price }
}
