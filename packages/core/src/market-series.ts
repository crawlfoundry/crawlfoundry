import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { ownerOf, sameMarket } from '@crawlfoundry/contracts/documents'
import { marketNames } from '@crawlfoundry/contracts/market-domain'
import {
  MarketSeriesCommand,
  MarketSeriesPage,
  QuoteMarketSeries,
} from '@crawlfoundry/contracts/market-series'
import {
  marketSeries,
  settings,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { digest, Fault } from './access.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { freshTerms, unavailable, validateMarketPlan } from './market-plan.ts'
import {
  supplierFor,
  supplierScope,
  type MarketSupplier,
  type SupplierSource,
} from './providers/market-supplier.ts'

const feature = ownerOf.domainSnapshot

// Credentials never leave the provider boundary. The worker independently
// checks the complete terms, including any per-request row limit, before I/O.
function profile(c: MarketSupplier) {
  return digest(
    JSON.stringify([
      supplierScope(c),
      c.domainSnapshot,
      c.dailyBudgetCents,
      c.dataforseo?.eurPerUsd,
      c.priceVersion,
      c.validUntil,
      c.origin,
    ]),
  )
}

// A live series under the www name of the target already buys the same data. Its own key
// would let a second one start beside it.
async function runsUnderWww(tx: Tx, s: Scope, { domain, market }: QuoteMarketSeries['selection']) {
  const earlier = marketNames(domain)[1]
  for (let page = 1, seen = 0; earlier; page++) {
    const { items, total } = await marketSeries.list(tx, s, page, null)
    if (
      items.some(
        (item) =>
          ['active', 'paused', 'blocked'].includes(item.state) &&
          item.selection.domain === earlier &&
          sameMarket(item.selection.market, market),
      )
    )
      return true
    seen += items.length
    if (!items.length || seen >= total) return false
  }
  return false
}

export function marketSeriesService(db: Database, source?: SupplierSource) {
  async function available(tx: Tx, s: Scope) {
    if (!(await settings.preferences(tx, s)).canManage) throw new Fault('forbidden')
    const supplier = supplierFor(source, s)
    if (
      supplier?.workspaceId === s.site &&
      supplier.organizationId === s.org &&
      supplier.customerId === s.customer &&
      supplier.domainSnapshot &&
      supplier.validUntil > Date.now()
    )
      return supplier
    return undefined
  }

  function list(actor: Principal, site: WorkspaceId, page = 1) {
    if (!Number.isInteger(page) || page < 1 || page > 9999) throw new Fault('invalid_request')
    return moduleQuery(feature, db, actor, site, MarketSeriesPage, async (tx, s) => {
      const c = await available(tx, s)
      return marketSeries.list(tx, s, page, c ? profile(c) : null)
    })
  }

  function preview(actor: Principal, site: WorkspaceId, input: QuoteMarketSeries) {
    const request = QuoteMarketSeries.parse(input)
    return moduleCommand(feature, db, actor, site, async (tx, s) => {
      const c = await available(tx, s)
      if (!c || unavailable(request.selection, c)) throw new Fault('unavailable')
      if (await runsUnderWww(tx, s, request.selection)) throw new Fault('conflict')
      const plan = freshTerms(
        {
          selection: request.selection,
          refresh: true,
          ...(request.rows !== undefined && { rows: request.rows }),
        },
        c,
      )
      if (!validateMarketPlan(plan, c)) throw new Fault('conflict')
      const result = await marketSeries.preview(tx, s, request, plan, profile(c))
      if (typeof result === 'string') throw new Fault(result)
      return result
    })
  }

  function change(actor: Principal, site: WorkspaceId, input: MarketSeriesCommand) {
    const cmd = MarketSeriesCommand.parse(input)
    return moduleCommand(feature, db, actor, site, async (tx, s) => {
      const c = await available(tx, s)
      if (!c && (cmd.action === 'start' || cmd.action === 'resume')) throw new Fault('unavailable')
      const result = await marketSeries.change(tx, s, cmd, c ? profile(c) : null)
      if (typeof result === 'string') throw new Fault(result)
      return result
    })
  }

  return { list, preview, change }
}

export function admitMarketSeries(db: Database, c: MarketSupplier) {
  return marketSeries.admitDue(db, c.workspaceId, c.organizationId, c.customerId, profile(c))
}
