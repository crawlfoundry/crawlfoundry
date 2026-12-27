// An installation that buys through Connect and its programs, with a simulated supplier.
import assert from 'node:assert/strict'
import { discoveryRunner, keywordOrderService } from '@crawlfoundry/core'
import { keywordSource } from '@crawlfoundry/core/dataforseo'
import { installationMeter, providerHub } from '@crawlfoundry/core/provider-settings'
import type { ProviderRequest, Transport } from '@crawlfoundry/core/providers'
import type { Channel, Program, Reply } from './agent.ts'
import { linkedInstallation } from './db/connect-linked-fixture.ts'
import { overview } from './db/keyword-discovery-fixture.ts'
import { retry, run, supplier } from './db/market-dispatch-fixture.ts'
import { confirmation } from './keyword-orders.ts'
import { metrics, rankings } from './keyword-supplier.ts'
import { buying } from './purchases.ts'

// What Crawl Foundry agreed on in any case.
export const base = ['wallet', 'connect', 'app', 'export']
const sold = ['keywordMetrics', 'organic', 'area', 'keywordDiscovery', 'domainSnapshot', 'marketLinks']
export const refused = ({ status, body }: Reply) => [status, body.error]
export const closed = [403, 'not_shared']
const autocomplete = { direct: 'google-web' as const }

export async function connectShop(stack: AsyncDisposableStack, ways: string[], metricDate?: string) {
  const market = supplier()
  const search = rankings()
  const asked: string[] = []
  const answer: Transport = async (request) => {
    if (request.url.endsWith('/keyword_overview/live')) {
      asked.push('metrics')
      return metrics(request, { cost: 0.01212, ...(metricDate && { at: metricDate }) })
    }
    if (request.url.includes('/related_keywords/')) {
      asked.push('related')
      return overview(request, ['blumen online', 'blumen verschicken'])
    }
    if (!request.url.includes('/serp/')) return market.send(request)
    if (request.method === 'POST') asked.push('positions')
    return (await search.simulate(request)).replaceAll('"cost":0.01', '"cost":0.0006')
  }
  const linked = await linkedInstallation(stack, sold, answer, [...base, ...ways])
  const { own, worker, profile, connectionKey } = linked
  const send = {
    autocomplete: (request: ProviderRequest) => {
      const q = new URL(request.url).searchParams.get('q') ?? ''
      return Promise.resolve(JSON.stringify([q, [q + ' test', q + ' kaufen']]))
    },
  }
  const live = keywordSource(profile) ?? assert.fail()
  // The server finds the connection in its settings, as in a real installation.
  const t = await buying(stack, {
    ...{ app: own.app, worker, admin: own.admin, fixture: own.fixture },
    options: { connectionKey, discovery: { autocomplete, send } },
    source: () => live,
  })
  const { a, owner } = own.fixture
  const program = async (channel: Channel) => {
    const made = await t.server.connect(channel)
    await t.agree(made)
    return made
  }
  const ask = (who: Program, area: 'domains' | 'backlinks', body: object = {}) =>
    who.channel === 'mcp'
      ? t.server.call(who, area + '_preview', { action: 'data', domain: 'blumen.example', ...body })
      : area === 'domains'
        ? t.send(who, '/domains/blumen.example/previews', body)
        : t.send(who, '/backlinks/previews', { domain: 'blumen.example', ...body })
  const figures = (who: Program, ids: string[], more: object = {}) =>
    t.ask(who, '/keywords/data/preview', 'keyword_data_preview', { keywordIds: ids, ...more })
  // The monthly searches a program sees, null where it is not told.
  const volumes = async (who: Program) => {
    const { status, body, text } =
      who.channel === 'mcp'
        ? await t.server.call(who, 'keywords_list', {})
        : await t.server.rest(who, 'GET', `/api/v1/sites/${a}/keywords`)
    assert.equal(status, 200, text)
    const { items } = body.data as { items: { phrase: string; volume?: number | null }[] }
    return items
      .sort((one, two) => one.phrase.localeCompare(two.phrase))
      .map(({ volume }) => volume ?? null)
  }
  // A person buys in the app.
  const personal = async (ids: string[]) => {
    const service = keywordOrderService(own.app, live.rates)
    const targets = ids.map((id) => ({ id, version: 0 }))
    const quote = await service.quote(owner, a, {
      ...{ kind: 'metrics', depth: null, fresh: true },
      targets: targets as never,
    })
    const order = await service.admit(owner, a, quote.id, confirmation(quote))
    assert.equal(await t.deliver(order.id), 'completed')
  }
  const deliverList = async (id: string) => {
    await retry(own)
    await run(worker, profile, () => assert.fail('no direct access to the supplier')).processOrder(id)
  }
  // Works off a research with the account that the settings of the installation name.
  const hub = providerHub(worker, connectionKey)
  await hub.refresh()
  const runner = discoveryRunner(worker, {
    ...{ profile: () => hub.profile(), supplier: hub.supplier, autocomplete: () => autocomplete },
    ...{ meter: installationMeter(worker), send },
  })
  const research = async () => {
    for (let i = 0; i < 60; i++) if (!(await runner.step())) return
    throw new Error('Research did not settle')
  }
  return {
    ...{ ...t, linked, asked, bought: market.bought, program, area: ask, figures, volumes },
    ...{ personal, deliverList, research },
  }
}
