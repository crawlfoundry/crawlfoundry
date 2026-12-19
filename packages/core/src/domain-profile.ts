import { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  DomainEntities,
  DomainModules,
  DomainObservations,
  DomainProfileLatest,
  DomainTimeline,
  EntityQuery,
  ModulesQuery,
  ObservationQuery,
  type OverviewModule,
  ProfileModule,
  ProfilePriceQuery,
  ProfilePrices,
  ProfileQuery,
  TimelineQuery,
  groupOf,
  isLinkModule,
  marketKey,
} from '@crawlfoundry/contracts/domain-profile'
import { domainProfile, settings, type Database, type Principal } from '@crawlfoundry/database'
import { previewMarket } from './market-orders.ts'
import { moduleQuery } from './modules.ts'
import { supplierFor, type SupplierSource } from './providers/market-supplier.ts'

const today = () => new Date().toISOString().slice(0, 10)
const linkKinds = new Set(['anchor', 'referrer', 'linkPage', 'linkGap', 'link'])

// The enriching domain profile of the customer (docs/domain-profile.md). Every
// website of the customer reads the same profile. Search figures need keyword
// research on the website, link figures backlinks.
export function domainProfileService(db: Database, supplier?: SupplierSource) {
  return {
    // The newest known value of every figure with its day and origin.
    latest(actor: Principal, id: WorkspaceId, input: ProfileQuery) {
      const query = ProfileQuery.parse(input)
      return moduleQuery(
        query.group,
        db,
        actor,
        WorkspaceId.parse(id),
        DomainProfileLatest,
        async (tx, s) => ({
          workspaceId: s.site,
          domain: query.domain,
          figures: (await domainProfile.latest(tx, s, query.domain)).flatMap((row) => {
            const module = ProfileModule.safeParse(row.module).data
            if (!module || groupOf(module) !== query.group) return []
            return [
              {
                metric: row.metric,
                market: row.market_key,
                day: row.day,
                value: row.value,
                module,
                source: row.source as 'purchase' | 'library',
                observedDay: row.observed_day,
                fetchedAt: row.fetched_at,
                own: row.own,
              },
            ]
          }),
        }),
      )
    },
    // Time series of named figures, one value per day, the newest fetch wins.
    timeline(actor: Principal, id: WorkspaceId, input: TimelineQuery) {
      const query = TimelineQuery.parse(input)
      return moduleQuery(
        query.group,
        db,
        actor,
        WorkspaceId.parse(id),
        DomainTimeline,
        async (tx, s) => ({
          workspaceId: s.site,
          domain: query.domain,
          points: (
            await domainProfile.series(tx, s, query.domain, query.metrics, query.market ?? null)
          ).flatMap((row) => {
            const module = ProfileModule.safeParse(row.module).data
            if (!module || groupOf(module) !== query.group) return []
            return [
              { metric: row.metric, market: row.market_key, day: row.day, value: row.value, module },
            ]
          }),
        }),
      )
    },
    // One page of a merged list with first and last sighting and its state.
    entities(actor: Principal, id: WorkspaceId, input: EntityQuery) {
      const query = EntityQuery.parse(input)
      const group = linkKinds.has(query.kind) ? 'backlinks' : 'keywords'
      return moduleQuery(group, db, actor, WorkspaceId.parse(id), DomainEntities, async (tx, s) => {
        const rows = await domainProfile.entities(tx, s, {
          domain: query.domain,
          kind: query.kind,
          market: query.market ?? null,
          scope: query.scope ?? null,
          size: query.pageSize,
          skip: (query.page - 1) * query.pageSize,
        })
        return {
          workspaceId: s.site,
          domain: query.domain,
          kind: query.kind,
          total: rows[0]?.total ?? 0,
          rows: rows.map((row) => ({
            market: row.market_key,
            scope: row.scope,
            key: row.key,
            firstSeen: row.first_seen,
            lastSeen: row.last_seen,
            seen: row.seen_count,
            state: row.state as 'current' | 'outside_latest_sample' | 'lost',
            lostDay: row.lost_day,
            value: row.value,
          })),
        }
      })
    },
    // Dated fetches with source, rows, partial flag and cost for managers.
    observations(actor: Principal, id: WorkspaceId, input: ObservationQuery) {
      const query = ObservationQuery.parse(input)
      return moduleQuery(
        query.group,
        db,
        actor,
        WorkspaceId.parse(id),
        DomainObservations,
        async (tx, s) => ({
          workspaceId: s.site,
          observations: (await domainProfile.observations(tx, s, query.domain ?? null, 2000))
            .flatMap((row) => {
              const module = ProfileModule.safeParse(row.module).data
              if (!module || groupOf(module) !== query.group) return []
              return [
                {
                  id: row.id,
                  domain: row.domain,
                  module,
                  market: row.market_key,
                  rival: row.rival,
                  day: row.observed_day,
                  fetchedAt: row.fetched_at,
                  source: row.source as 'purchase' | 'library',
                  rows: row.rows,
                  total: row.total,
                  partial: row.partial,
                  costCents: row.charged_cents,
                  own: row.own,
                  documentId: row.document_id,
                  erased: row.erased,
                  compacted: row.compacted,
                },
              ]
            })
            .slice(0, 500),
        }),
      )
    },
    // Binding maximum of every module the domain overview buys, as a fresh
    // quote would state it for today. Creates no offer.
    prices(actor: Principal, id: WorkspaceId, input: ProfilePriceQuery) {
      const query = ProfilePriceQuery.parse(input)
      return moduleQuery(query.group, db, actor, WorkspaceId.parse(id), ProfilePrices, async (tx, s) => {
        const { canManage } = await settings.preferences(tx, s)
        const day = today()
        const config = supplierFor(supplier, s)
        const preview = (module: OverviewModule, rival?: string) =>
          previewMarket(
            s,
            {
              selection: {
                kind: isLinkModule(module) ? 'marketLinks' : 'domainSnapshot',
                domain: query.domain,
                market: query.market,
                from: day,
                to: day,
                page: 1,
              },
              refresh: true,
              ...(module !== 'ranked' && { report: { type: module, ...(rival && { rival }) } }),
            },
            supplier,
          )
        const modules: OverviewModule[] =
          query.group === 'backlinks'
            ? [
                'linkTotals',
                'anchors',
                'referrers',
                'linkPages',
                'linkHistory',
                'linkDays',
                'linkChanges',
              ]
            : ['ranked', 'totals', 'history', 'pages', 'rivals']
        const items = !canManage
          ? []
          : [
              ...modules.flatMap((module) => {
                const price = preview(module)
                return price ? [{ module, rows: price.rows, maximumCents: price.maximumCents }] : []
              }),
              ...(query.group === 'keywords' ? query.rivals : []).flatMap((rival) => {
                if (rival === query.domain) return []
                const price = preview('gap', rival)
                return price
                  ? [
                      {
                        module: 'gap' as const,
                        rival,
                        rows: price.rows,
                        maximumCents: price.maximumCents,
                      },
                    ]
                  : []
              }),
            ]
        return {
          workspaceId: s.site,
          canBuy: canManage && items.length > 0,
          eurPerUsd: config?.dataforseo?.eurPerUsd ?? config?.eurPerUsd ?? null,
          items,
        }
      })
    },
    // The newest saved document per module of each domain in the market, link
    // modules from the worldwide index. Replaces reading one website's period.
    modules(actor: Principal, id: WorkspaceId, input: ModulesQuery) {
      const query = ModulesQuery.parse(input)
      const key = marketKey(query.market)
      const kinds = query.group === 'backlinks' ? ['linkReport'] : ['domainReport', 'domainSnapshot']
      return moduleQuery(query.group, db, actor, WorkspaceId.parse(id), DomainModules, async (tx, s) => {
        const rows = await domainProfile.documents(tx, s, query.domains, kinds, today(), 1)
        return {
          workspaceId: s.site,
          documents: rows
            .filter((row) => {
              const body = row.body as { market?: Parameters<typeof marketKey>[0] }
              return row.kind === 'linkReport' || (body.market && marketKey(body.market) === key)
            })
            .slice(0, 400)
            .map((row) => ({
              id: row.id,
              kind: row.kind as 'domainSnapshot' | 'domainReport' | 'linkReport' | 'marketLinks',
              body: row.body as Record<string, unknown>,
            })),
        }
      })
    },
  }
}
