// Offers for a folder, page or host name, and a supplier that answers them. Every answer is
// simulated. New offers are still closed in the service (openTargets), so the plans are made
// here the way it will make them.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { MarketSelection } from '@crawlfoundry/contracts/market-library'
import type { MarketTarget } from '@crawlfoundry/contracts/market-target'
import { buyMarket } from '@crawlfoundry/core'
import type { MarketSupplier } from '@crawlfoundry/core/market-supplier'
import type { Transport } from '@crawlfoundry/core/providers'
import { marketOrders } from '@crawlfoundry/database'
import { frozen, terms } from '../../packages/core/src/market-plan.ts'
import { marketOffer } from '../../packages/core/src/market-orders.ts'
import { moduleCommand } from '../../packages/core/src/modules.ts'
import { priceReply } from '../dataforseo-rates.ts'
import type { TestSystem } from '../setup.ts'
import { market } from './market-channel-fixture.ts'
import { today } from './market-dispatch-fixture.ts'
import { folder, isLinks, type TargetType } from './market-targets-fixture.ts'

export const domain = 'shop.example'
export const shop = folder('/shop')
export const selection = (kind: 'domainSnapshot' | 'marketLinks') =>
  MarketSelection.parse({ kind, domain, from: today(), to: today(), page: 1, market })
export async function offer(
  t: TestSystem,
  config: MarketSupplier,
  type: TargetType,
  target: MarketTarget = shop,
  refresh = false,
  site = t.fixture.a,
) {
  const links = isLinks(type)
  const request = {
    selection: selection(links ? 'marketLinks' : 'domainSnapshot'),
    refresh,
    report: { type, target },
  }
  const plan = terms({ ...request, ...frozen(request, config) }, config)
  return moduleCommand(links ? 'backlinks' : 'keywords', t.app, t.fixture.owner, site, async (tx, s) => {
    const quote = await marketOrders.offer(tx, s, plan)
    assert.ok(quote && typeof quote === 'object')
    // What the buyer sees. It names the amount in dollars the consent has to repeat.
    return marketOffer(s, plan, quote)
  })
}
export const buy = (t: TestSystem, config: MarketSupplier, q: Awaited<ReturnType<typeof offer>>) =>
  buyMarket(
    t.app,
    t.fixture.owner,
    t.fixture.a,
    {
      id: q.id,
      confirmed: true,
      maximumCents: q.maximumCents,
      priceVersion: q.priceVersion,
      externalUsd: q.pricing?.externalUsd,
    },
    config,
  )

const pathsOf = {
  targetKeywords: 'dataforseo_labs/google/ranked_keywords/live',
  targetPages: 'dataforseo_labs/google/relevant_pages/live',
  targetReferrers: 'backlinks/backlinks/live',
  targetLinks: 'backlinks/backlinks/live',
} as const
const place = { se_type: 'google', location_code: 2276, language_code: 'de' }
function itemOf(type: TargetType, path: string) {
  const url = 'https://' + domain + path
  if (isLinks(type))
    return {
      type: 'backlink',
      domain_from: 'quelle.example',
      domain_to: domain,
      url_from: 'https://quelle.example/post',
      url_to: url,
      is_lost: false,
    }
  if (type === 'targetPages')
    return { se_type: 'google', page_address: url, metrics: { organic: { count: 3, etv: 9 } } }
  return {
    se_type: 'google',
    keyword_data: { ...place, keyword: 'rosen' },
    ranked_serp_element: {
      se_type: 'google',
      is_lost: false,
      serp_item: { se_type: 'google', type: 'organic', rank_group: 4, domain, url },
    },
  }
}
// Answers one kind of list with a row for each path and counts every purchase.
export function targetSupplier(type: TargetType, paths: string[], cost = isLinks(type) ? 0.02 : 0.012) {
  const live: Record<string, unknown>[] = []
  let lookups = 0
  const send: Transport = ({ url, body }) => {
    if (url.endsWith('/appendix/user_data')) return Promise.resolve(priceReply())
    const [task] = JSON.parse(body ?? '[]') as [Record<string, unknown>]
    const path = new URL(url).pathname.slice(1).split('/')
    if (!url.endsWith('/v3/' + pathsOf[type])) {
      // The search for a receipt finds nothing.
      lookups++
      const empty = { status_code: 20000, cost: 0, path, result_count: 0, result: null }
      return Promise.resolve(
        JSON.stringify({ status_code: 20000, cost: 0, tasks_count: 1, tasks_error: 0, tasks: [empty] }),
      )
    }
    live.push(task)
    const links = isLinks(type)
    const items = paths.map((to) => itemOf(type, to))
    const result = {
      target: domain,
      ...(links ? { mode: task.mode } : place),
      total_count: items.length,
      items_count: items.length,
      items: items.length ? items : null,
    }
    const answer = {
      id: randomUUID(),
      cost,
      status_code: 20000,
      path,
      data: {
        api: path[1],
        function: path.at(-2),
        ...(!links && { se_type: 'google' }),
        ...task,
      },
      result_count: 1,
      result: [result],
    }
    return Promise.resolve(
      JSON.stringify({ status_code: 20000, cost, tasks_count: 1, tasks_error: 0, tasks: [answer] }),
    )
  }
  return { live, send, lookups: () => lookups }
}
