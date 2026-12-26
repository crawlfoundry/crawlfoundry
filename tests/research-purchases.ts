import assert from 'node:assert/strict'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { discoveryRunner } from '@crawlfoundry/core'
import { installationMeter, providerHub } from '@crawlfoundry/core/provider-settings'
import type { ProviderRequest, Transport } from '@crawlfoundry/core/providers'
import type { Program } from './agent.ts'
import { priceReply } from './dataforseo-rates.ts'
import { overview } from './db/keyword-discovery-fixture.ts'
import { buying, hosted } from './purchases.ts'

// A Cloud with one finished research (number 1), whose supplier is simulated.
export const autocomplete = { direct: 'google-web' as const }
export async function researchShop(resources: AsyncDisposableStack) {
  const { installation, profile, hosted: supplier, paid, scope, agree: permit } = await hosted(resources)
  const requests: string[] = []
  const dataforseo: Transport = (request: ProviderRequest) => {
    if (request.url.endsWith('/appendix/user_data')) return Promise.resolve(priceReply())
    requests.push(new URL(request.url).pathname.split('/').at(-2) ?? '')
    return Promise.resolve(overview(request))
  }
  const send = {
    dataforseo,
    autocomplete: (request: ProviderRequest) => {
      const q = new URL(request.url).searchParams.get('q') ?? ''
      return Promise.resolve(JSON.stringify([q, [q + ' test', q + ' 2026', q + ' kaufen']]))
    },
  }
  assert.ok(supplier)
  const t = await buying(resources, {
    ...installation,
    options: { ...installation.options, discovery: { autocomplete, send } },
  })
  const hub = providerHub(t.worker, undefined, { hosted: { scope: profile, supplier: paid } })
  const runner = discoveryRunner(t.worker, {
    profile: () => hub.profile(),
    supplier: hub.supplier,
    autocomplete: () => autocomplete,
    meter: installationMeter(t.worker),
    send,
  })
  const drain = async () => {
    for (let i = 0; i < 60; i++) if (!(await runner.step())) return
    throw new Error('Research did not settle')
  }
  const started = await t.server.call(await t.server.connect('mcp'), 'research_start', {
    ...{ action: 'start', seeds: ['Kaffeemaschine'], market: 'DE', language: 'de' },
  })
  assert.equal(started.status, 200, started.text)
  await drain()
  const ask = (program: Program, body: object) =>
    program.channel === 'mcp'
      ? t.server.call(program, 'research_preview', { action: 'research', run: 1, ...body })
      : t.send(program, '/research-runs/1/orders/preview', body)
  const price = async (program: Program, body: object) =>
    t.data(PurchasePreview, await ask(program, body))
  // The account of the Cloud as this website uses it.
  const account = paid(scope)
  return { ...t, permit, account, requests, drain, ask, price }
}
