// Market data has one spelling of a domain. A www website buys, stores and reads under the
// same target as without www, and a missing offer never claims a missing right.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { BacklinkCheckRemoval, BacklinkQuery } from '@crawlfoundry/contracts/backlinks'
import { PriceQuery } from '@crawlfoundry/contracts/competitors'
import { ModulesQuery, OpenSurface, StatusQuery } from '@crawlfoundry/contracts/domain-profile'
import { marketDomain, marketNames } from '@crawlfoundry/contracts/market-domain'
import {
  MarketPlan,
  MarketSelection,
  QuoteMarket,
  marketObstacle,
} from '@crawlfoundry/contracts/market-library'
import { QuoteMarketSeries } from '@crawlfoundry/contracts/market-series'
import { RegisterSite } from '@crawlfoundry/contracts/settings'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'
import type { Scope } from '@crawlfoundry/database'
import { previewMarket } from '../../packages/core/src/market-orders.ts'
import { receiptKeys, terms, unavailable } from '../../packages/core/src/market-plan.ts'
import { linkTerms } from '../../packages/core/src/automation-links.ts'
import { blockNote, fetchBlock, priceBlock } from '../../apps/web/src/fetch-block.ts'
import { backlinkDomain } from '../../apps/web/src/backlinks-state.ts'
import { inScope } from '../../apps/web/src/market-data.ts'
import { sameTarget, selection as seriesSelection } from '../../apps/web/src/market-series-data.ts'

const day = new Date().toISOString().slice(0, 10)
const market = {
  engine: 'google',
  market: 'DE',
  language: 'de',
  device: 'desktop',
  location: null,
} as const
const config = productionSupplier.parse({
  provider: 'dataforseo',
  organizationId: randomUUID(),
  workspaceId: randomUUID(),
  customerId: randomUUID(),
  grantId: randomUUID(),
  keepCopy: true,
  validUntil: Date.now() + 3600000,
  priceVersion: 1,
  dailyBudgetCents: 500,
  eurPerUsd: '0.95',
  login: 'test@example.org',
  password: 'simulation-only',
  domainSnapshot: { rows: 50 },
  marketLinks: { rows: 50 },
})
const scope: Scope = {
  actor: 'owner',
  binding: 'session',
  stamp: 'a'.repeat(64),
  site: config.workspaceId,
  org: config.organizationId,
  customer: config.customerId,
  writable: true,
  revision: 1,
  domain: 'www.rad-werk1.example',
  organization: 'Shop',
}
const raw = (domain: string, kind: 'domainSnapshot' | 'marketLinks' = 'domainSnapshot') => ({
  kind,
  domain,
  from: day,
  to: day,
  page: 1,
  market,
})

await test('www is left out only when a website remains', () => {
  for (const [host, expected] of [
    ['www.rad-werk1.example', 'rad-werk1.example'],
    ['rad-werk1.example', 'rad-werk1.example'],
    ['www.shop.co.uk', 'shop.co.uk'],
    ['www.shop.rad-werk1.example', 'shop.rad-werk1.example'],
    ['shop.rad-werk1.example', 'shop.rad-werk1.example'],
    ['www.xn--bcher-kva.example', 'xn--bcher-kva.example'],
    ['www2.shop.example', 'www2.shop.example'],
    ['wwwshop.example', 'wwwshop.example'],
    // Nothing that is a website of its own would remain.
    ['www.de', 'www.de'],
    ['www.co.uk', 'www.co.uk'],
    ['www.github.io', 'www.github.io'],
  ] as const)
    assert.equal(marketDomain(host), expected, host)
})

await test('requests for market data share one target, the website keeps its name', () => {
  assert.equal(
    BacklinkQuery.parse({ domain: 'WWW.Rad-Werk1.example', span: 30 }).domain,
    'rad-werk1.example',
  )
  assert.equal(
    StatusQuery.parse({ domain: 'www.rad-werk1.example', group: 'keywords', market }).domain,
    'rad-werk1.example',
  )
  assert.equal(
    OpenSurface.parse({ domain: 'www.rad-werk1.example', surface: 'backlinks' }).domain,
    'rad-werk1.example',
  )
  assert.deepEqual(
    ModulesQuery.parse({ domains: ['www.rad-werk1.example'], group: 'keywords', market }).domains,
    ['rad-werk1.example'],
  )
  const prices = PriceQuery.parse({
    domains: ['www.rad-werk1.example'],
    gaps: [{ domain: 'www.rad-werk1.example', rival: 'www.rivale.example' }],
    market,
    from: day,
    to: day,
  })
  assert.deepEqual([prices.domains[0], prices.gaps[0]?.rival], ['rad-werk1.example', 'rivale.example'])
  const series = { cadence: 'weekly', maximumRuns: 2, firstAt: null }
  assert.equal(
    QuoteMarketSeries.parse({ selection: raw('www.rad-werk1.example'), ...series }).selection.domain,
    'rad-werk1.example',
  )
  // Saved plans, saved fetches and the website itself keep their spelling.
  assert.equal(MarketSelection.parse(raw('www.rad-werk1.example')).domain, 'www.rad-werk1.example')
  assert.equal(
    BacklinkCheckRemoval.parse({ domain: 'www.rad-werk1.example', date: day }).domain,
    'www.rad-werk1.example',
  )
  assert.equal(RegisterSite.shape.domain.parse('www.rad-werk1.example'), 'www.rad-werk1.example')
})

await test('both spellings get a price and the same purchase key', () => {
  const plan = (domain: string, report?: object) => {
    const request = QuoteMarket.parse({
      selection: raw(domain, 'domainSnapshot'),
      refresh: true,
      ...(report && { report }),
    })
    assert.ok(previewMarket(scope, request, config))
    return terms(request, config)
  }
  assert.deepEqual(plan('www.rad-werk1.example'), plan('rad-werk1.example'))
  assert.equal(
    plan('www.rad-werk1.example', { type: 'gap', rival: 'www.rivale.example' }).key,
    plan('rad-werk1.example', { type: 'gap', rival: 'rivale.example' }).key,
  )
  // A pool filter stays sorted and free of duplicates after www is left out.
  const filter = (domains: string[]) => plan('rad-werk1.example', { type: 'rivals', domains })
  assert.deepEqual(filter(['a.example', 'b.example', 'www.a.example']).report?.domains, [
    'a.example',
    'b.example',
  ])
  assert.equal(filter(['b.example', 'www.a.example']).key, filter(['a.example', 'b.example']).key)
  assert.notEqual(plan('shop.rad-werk1.example').key, plan('rad-werk1.example').key)
  // A saved plan is read as it was bought.
  const saved = { ...plan('rad-werk1.example'), selection: raw('www.rad-werk1.example') }
  assert.equal(MarketPlan.parse(saved).selection.domain, 'www.rad-werk1.example')
})

await test('data and purchases under the earlier www name stay reachable', () => {
  assert.deepEqual(marketNames('rad-werk1.example'), ['rad-werk1.example', 'www.rad-werk1.example'])
  assert.deepEqual(marketNames('www.rad-werk1.example'), ['rad-werk1.example', 'www.rad-werk1.example'])
  assert.deepEqual(marketNames('shop.rad-werk1.example'), [
    'shop.rad-werk1.example',
    'www.shop.rad-werk1.example',
  ])
  // www.de is a website itself and shares nothing with the registry behind it.
  assert.ok(!marketNames('www.de').includes('de'))
  const keys = (domain: string) => receiptKeys(MarketSelection.parse(raw(domain)), config)
  assert.deepEqual(keys('rad-werk1.example'), keys('www.rad-werk1.example'))
  const earlier = { selection: MarketSelection.parse(raw('www.rad-werk1.example')), refresh: true }
  assert.equal(keys('rad-werk1.example')[1], terms(earlier, config).key)
})

await test('a name without a website behind www stays refused with its own reason', () => {
  const selection = QuoteMarket.parse({ selection: raw('www.de'), refresh: true }).selection
  assert.equal(selection.domain, 'www.de')
  assert.equal(unavailable(selection, config), 'domain')
  assert.equal(previewMarket(scope, { selection, refresh: true }, config), undefined)
})

// The admission in SQL accepts the same name (jobs.admit_automation_links).
await test('scheduled link checks of a www website order the shared target', () => {
  const plan = (domain: string) =>
    linkTerms(scope, { domain, market: 'DE', language: 'de' }, () => config)
  assert.equal(plan('rad-werk1.example')?.selection.domain, 'rad-werk1.example')
  assert.deepEqual(plan('www.rad-werk1.example'), plan('rad-werk1.example'))
  // Nothing can be bought for a name without a website behind www.
  assert.equal(plan('www.de'), null)
})

await test('a missing first fetch names its real reason', () => {
  const price = { rows: 1, maximumCents: 5 }
  const view = {
    domain: 'rad-werk1.example',
    market,
    groups: ['keywords', 'backlinks'] as const,
    canBuy: false,
    blocked: null,
    modules: [
      { module: 'ranked', price: null },
      { module: 'linkTotals', price: null },
    ] as const,
  }
  const mobile = { ...market, device: 'mobile' } as const
  const place = { ...market, location: '1003854' } as const
  assert.equal(fetchBlock(view), 'offer')
  // An order without a confirmed result holds the offer back, not the selection.
  const failed = [{ module: 'ranked', price: null, state: 'failed' }] as const
  assert.equal(fetchBlock({ ...view, modules: failed }), undefined)
  assert.equal(fetchBlock({ ...view, modules: failed, market: mobile }), 'device')
  assert.equal(fetchBlock({ ...view, market: mobile }), 'device')
  assert.equal(fetchBlock({ ...view, market: place }), 'area')
  assert.equal(fetchBlock({ ...view, domain: 'www.de' }), 'domain')
  assert.equal(fetchBlock({ ...view, groups: ['backlinks'], market: mobile }), 'offer')
  // Only the server can report a missing right or provider.
  const blocked = { canSetUp: false, contact: null }
  assert.equal(fetchBlock({ ...view, blocked: { reason: 'rights', ...blocked } }), 'rights')
  assert.equal(fetchBlock({ ...view, blocked: { reason: 'provider', ...blocked } }), 'provider')
  // Links alone are offered on mobile: the fetch stays and the note names what is left out.
  const links = { ...view, canBuy: true, modules: [{ module: 'linkTotals', price }] as const }
  assert.equal(fetchBlock({ ...links, market: mobile }), 'device')
  assert.equal(fetchBlock(links), undefined)
  assert.equal(
    fetchBlock({ ...links, market: mobile, modules: [{ module: 'ranked', price }] }),
    undefined,
  )
  const offer = { canManage: true, offered: false }
  assert.equal(priceBlock({ ...offer, canManage: false }, 'rad-werk1.example', market), 'rights')
  assert.equal(priceBlock({ ...offer, offered: true }, 'rad-werk1.example', mobile), undefined)
  assert.equal(priceBlock(offer, 'rad-werk1.example', mobile), 'device')
  assert.equal(priceBlock(offer, 'rad-werk1.example', mobile, false), 'provider')
  assert.equal(marketObstacle(raw('rad-werk1.example')), undefined)
  assert.deepEqual(Object.keys(blockNote).sort(), ['area', 'device', 'domain', 'offer'])
})

await test('the pages ask for and recognize the same target', () => {
  assert.equal(backlinkDomain('https://www.rad-werk1.example/seite'), 'rad-werk1.example')
  assert.equal(backlinkDomain('kein name'), undefined)
  assert.equal(seriesSelection({ domain: 'www.rad-werk1.example', market }).domain, 'rad-werk1.example')
  assert.ok(
    sameTarget({ domain: 'www.rad-werk1.example', market }, { domain: 'rad-werk1.example', market }),
  )
  const info = {
    domain: 'www.rad-werk1.example',
    date: day,
    market,
    partial: false,
    source: 'Import',
    origin: 'snapshot' as const,
  }
  const target = { kind: 'domainSnapshot' as const, domain: 'rad-werk1.example', market }
  assert.ok(inScope(info, target, day, day))
  assert.ok(!inScope({ ...info, domain: 'shop.rad-werk1.example' }, target, day, day))
})
