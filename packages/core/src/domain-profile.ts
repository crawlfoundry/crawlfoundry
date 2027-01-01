import type { z } from 'zod'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { platformHosts, poolHost } from '@crawlfoundry/contracts/competitors'
import { MarketFailure } from '@crawlfoundry/contracts/backlinks'
import { kpis, rankedRows, readDocs } from '@crawlfoundry/contracts/domain-view'
import { AnyLinkReportDocument, DomainReportDocument } from '@crawlfoundry/contracts/market-reports'
import { DomainSnapshot, belongsTo } from '@crawlfoundry/contracts/market-snapshots'
import { fetchable, MarketTarget, targetKey } from '@crawlfoundry/contracts/market-target'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import {
  ComparisonQuery,
  DomainComparison,
  DomainEntities,
  DomainStatus,
  DomainTarget,
  DomainTrends,
  MarketExport,
  MarketExportDecision,
  OpenSurface,
  SurfaceOpened,
  StatusQuery,
  Surface,
  TargetQuery,
  TrendQuery,
  entitySorts,
  surfaceGroup,
  type ComparisonDomain,
  type ModuleStatus,
  type SurfacesOpened,
  DomainModules,
  domainLimit,
  RecentDomains,
  RecentQuery,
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
  isFresh,
  isLinkModule,
  marketKey,
} from '@crawlfoundry/contracts/domain-profile'
import {
  competitors,
  marketMarks,
  domainProfile,
  settings,
  type Database,
  type Principal,
  type Tx,
  type Scope,
} from '@crawlfoundry/database'
import {
  linkFigures,
  moduleState,
  pickTrend,
  trendMetrics,
  type MetricDays,
} from './domain-profile-states.ts'
import { blockedState, previewMarket, storedMonths, supplierReady } from './market-orders.ts'
import { lossesUnavailable, openTargets } from './market-plan.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { displayRate, supplierFor, type SupplierSource } from './providers/market-supplier.ts'

const today = () => new Date().toISOString().slice(0, 10)
const linkKinds = new Set(['anchor', 'referrer', 'linkPage', 'linkGap', 'link'])
const exportFeature = {
  links: 'backlinks',
  backlinks: 'backlinks',
  linkGaps: 'backlinks',
  report: 'reports',
  keywords: 'keywords',
  visibility: 'visibility',
  discovery: 'keywords',
  area: 'keywords',
  domainKeywords: 'keywords',
  suppliedKeywords: 'keywords',
} as const
const targetModules = {
  keywords: { kind: 'targetReport', modules: ['targetKeywords', 'targetPages'] },
  backlinks: { kind: 'targetLinkReport', modules: ['targetReferrers', 'targetLinks'] },
} as const
// The list of the whole domain that already holds every row of its parts once it is complete.
const wholeOf = {
  targetKeywords: 'ranked',
  targetPages: 'pages',
  targetReferrers: 'links',
  targetLinks: 'links',
} as const

export { supplierDomainService } from './supplier-domains.ts'

// The enriching domain profile of the customer (docs/domain-profile.md). Every
// website of the customer reads the same profile. Search figures need keyword
// research on the website, link figures backlinks.
export function domainProfileService(db: Database, supplier?: SupplierSource) {
  return {
    exportDecision(actor: Principal, id: WorkspaceId, input: MarketExport) {
      const query = MarketExport.parse(input)
      return moduleQuery(
        query.kind === 'targetList' ? query.group : exportFeature[query.kind],
        db,
        actor,
        WorkspaceId.parse(id),
        MarketExportDecision,
        (tx, s) =>
          query.kind === 'suppliedKeywords' && actor.kind !== 'session'
            ? Promise.resolve({ allowed: false })
            : domainProfile.exportDecision(tx, s, query),
      )
    },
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
          ...(query.group === 'keywords' && actor.kind === 'session'
            ? await domainProfile.supplied.overview(tx, s, query.domain)
            : {}),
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
    // One page of a merged list with first and last sighting and its state,
    // sorted and filtered on the server.
    entities(actor: Principal, id: WorkspaceId, input: EntityQuery) {
      const query = EntityQuery.parse(input)
      const group = linkKinds.has(query.kind) ? 'backlinks' : 'keywords'
      const sorts: Record<string, readonly string[] | null> = entitySorts[query.kind]
      const path = query.sort ? sorts[query.sort] : null
      const direction =
        query.direction ?? (query.sort === 'position' || query.sort === 'key' ? 'asc' : 'desc')
      return moduleQuery(group, db, actor, WorkspaceId.parse(id), DomainEntities, async (tx, s) => {
        const page = await domainProfile.entityPage(tx, s, {
          domain: query.domain,
          kind: query.kind,
          market: query.market ?? null,
          scope: query.scope ?? null,
          search: query.search ?? null,
          state: query.state ?? null,
          field: query.sort && path === null ? (query.sort as 'key' | 'first' | 'last') : null,
          path: path ?? null,
          descending: direction === 'desc',
          size: query.pageSize,
          skip: (query.page - 1) * query.pageSize,
        })
        return {
          workspaceId: s.site,
          domain: query.domain,
          kind: query.kind,
          total: page.total,
          page: query.page,
          pageSize: query.pageSize,
          sort: query.sort ?? null,
          direction,
          rows: page.rows.map((row) => ({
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
                  ...(row.target_key !== null && { target: targetOfKey(row.target_key) }),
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
        const { canBuy } = await settings.preferences(tx, s)
        const day = today()
        const preview = await modulePreview(tx, s, query, day, canBuy ? supplier : undefined)
        const modules = query.group === 'backlinks' ? backlinkModules : keywordModules
        const items = !canBuy
          ? []
          : [
              ...modules.flatMap((module) => {
                const price = preview(module)
                return price ? [{ module, rows: price.rows, maximumCents: price.maximumCents }] : []
              }),
              ...(query.group === 'keywords'
                ? (await comparisonOf(tx, s, query.domain, query.rivals)).domains
                : []
              ).flatMap((rival) => {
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
        const kind = query.group === 'backlinks' ? 'marketLinks' : 'domainSnapshot'
        return {
          workspaceId: s.site,
          canBuy: canBuy && items.length > 0,
          blocked: await blockedState(tx, s, canBuy, supplierReady(s, kind, supplier)),
          eurPerUsd: displayRate(supplier, s) ?? null,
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
        if (query.summaryOnly)
          return { workspaceId: s.site, items: suggestions(s, query, rows), documents: [] }
        if (query.competitionGaps) await filterCompetitionGaps(tx, s, query, rows)
        const failures =
          query.watch?.length && query.domains.length === 1
            ? (await domainProfile.orders(tx, s, query.domains[0]!)).flatMap((order) =>
                order.own &&
                order.id &&
                query.watch?.includes(order.id) &&
                order.market_key === (query.group === 'backlinks' ? 'global' : key) &&
                (order.state === 'failed' || order.state === 'cancelled')
                  ? [
                      {
                        id: order.id,
                        reason: MarketFailure.safeParse(order.failure).data ?? ('unknown' as const),
                      },
                    ]
                  : [],
              )
            : undefined
        return {
          workspaceId: s.site,
          ...(failures && { failures }),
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
    // One clear state per module of the overview: ready, running, failed with its
    // reason or missing with its price. Gaps compare with the confirmed pool, else
    // with the chosen rivals, else they report no_competitors.
    status(actor: Principal, id: WorkspaceId, input: StatusQuery) {
      const query = StatusQuery.parse(input)
      const person = actor.kind === 'session'
      return moduleQuery(query.group, db, actor, WorkspaceId.parse(id), DomainStatus, async (tx, s) => {
        // Prices belong to people. A program asks for its own preview.
        const canBuy = person && (await settings.preferences(tx, s)).canBuy
        const day = today()
        const now = Date.now()
        const own = poolHost(query.domain) === poolHost(s.domain)
        const key = marketKey(query.market)
        const comparison =
          query.group === 'keywords'
            ? await comparisonOf(tx, s, query.domain, query.rivals)
            : { source: 'none' as const, domains: [] }
        const marketOf = (module: string) => (isLinkModule(module as OverviewModule) ? 'global' : key)
        const copies = new Map<string, domainProfile.Observation>()
        for (const o of await domainProfile.observations(tx, s, query.domain, 2000)) {
          const module = ProfileModule.safeParse(o.module).data
          if (
            !module ||
            o.erased ||
            o.target_key !== null ||
            groupOf(module) !== query.group ||
            o.market_key !== marketOf(module)
          )
            continue
          const name = module + ':' + (o.rival ?? '')
          if (!copies.has(name)) copies.set(name, o)
        }
        const orders = new Map<string, domainProfile.Order>()
        for (const o of await domainProfile.orders(tx, s, query.domain))
          if (o.market_key === marketOf(o.module)) orders.set(o.module + ':' + (o.rival ?? ''), o)
        const preview = await modulePreview(tx, s, query, day, canBuy ? supplier : undefined)
        const config = canBuy && query.group === 'keywords' ? supplierFor(supplier, s) : undefined
        const noLosses = lossesUnavailable(config) && supplierReady(s, 'domainSnapshot', config)
        const lines: { module: OverviewModule; rival: string | null }[] = [
          ...(query.group === 'backlinks' ? backlinkModules : keywordModules).map((module) => ({
            module,
            rival: null,
          })),
          ...comparison.domains.map((rival) => ({ module: 'gap' as const, rival })),
        ]
        let reused = 0
        let saved = 0
        let due = 0
        const count = (module: OverviewModule, fresh: boolean, maximumCents = 0) => {
          if (module === 'paid' || module === 'lostKeywords') return
          if (fresh) {
            reused++
            saved += maximumCents
          } else due += maximumCents
        }
        const modules: ModuleStatus[] = lines.map(({ module, rival }) => {
          const key = module + ':' + (rival ?? '')
          const copy = copies.get(key)
          const order = orders.get(key)
          const decided = moduleState(
            module,
            own,
            copy && {
              day: copy.observed_day,
              fetchedAt: copy.fetched_at,
              partial: copy.partial,
              rows: copy.rows,
              total: copy.total,
            },
            order && orderState(order),
            day,
            now,
          )
          // Pending orders cannot be bought again, even if a stalled order
          // already has a failure reason on its card.
          const pending = order && blocks(order)
          const quote = pending ? undefined : preview(module, rival ?? undefined)
          count(module, decided.fresh, quote?.maximumCents)
          const ended = decided.state === 'failed' || decided.state === 'cancelled'
          const mine = order?.own ? order : undefined
          // A failed or cancelled refresh does not invalidate the saved copy.
          const price =
            !decided.fresh && quote ? { rows: quote.rows, maximumCents: quote.maximumCents } : null
          return {
            module,
            rival,
            state: decided.state,
            day: copy?.observed_day ?? null,
            origin: copy ? (copy.source as 'purchase' | 'library') : null,
            own: copy ? copy.own : null,
            fresh: decided.fresh,
            partial: copy?.partial ?? null,
            rows: copy?.rows ?? null,
            total: copy?.total ?? null,
            since: decided.since,
            reason:
              module === 'lostKeywords' && noLosses && decided.state === 'missing'
                ? 'not_configured'
                : decided.reason,
            ...(decided.reason && order?.supplier && { supplier: order.supplier }),
            price,
            orderId: mine?.id ?? null,
            chargedCents: canBuy && ended ? (mine?.charged ?? null) : null,
            retryCents: ended && price ? price.maximumCents : null,
            canCancel: canBuy && decided.state === 'running' && mine?.cancellable === true,
          }
        })
        if (query.group === 'keywords' && !comparison.domains.length)
          modules.push({
            module: 'gap',
            rival: null,
            state: 'missing',
            day: null,
            origin: null,
            own: null,
            fresh: false,
            partial: null,
            rows: null,
            total: null,
            since: null,
            reason: 'no_competitors',
            price: null,
            orderId: null,
            chargedCents: null,
            retryCents: null,
          })
        return {
          workspaceId: s.site,
          domain: query.domain,
          group: query.group,
          canBuy: canBuy && modules.some((m) => m.price !== null),
          blocked: person
            ? await blockedState(
                tx,
                s,
                canBuy,
                supplierReady(
                  s,
                  query.group === 'backlinks' ? 'marketLinks' : 'domainSnapshot',
                  supplier,
                ),
              )
            : null,
          opened: await openedOf(tx, s, query.domain),
          reuse: { modules: reused, savedCents: canBuy ? saved : null },
          dueCents: canBuy ? due : null,
          running: modules.some((m) => m.state === 'running'),
          comparison,
          modules,
        }
      })
    },
    // The lists of one folder, page or host name with the state of their newest order.
    target(actor: Principal, id: WorkspaceId, input: TargetQuery) {
      const query = TargetQuery.parse(input)
      const { kind, modules } = targetModules[query.group]
      return moduleQuery(query.group, db, actor, WorkspaceId.parse(id), DomainTarget, async (tx, s) => {
        const { canBuy } = await settings.preferences(tx, s)
        const day = today()
        const now = Date.now()
        const own = poolHost(query.domain) === poolHost(s.domain)
        const market = query.group === 'backlinks' ? 'global' : marketKey(query.market)
        const key = targetKey(query.target)
        const saved = (
          await domainProfile.targetDocuments(tx, s, { domain: query.domain, kind, key, to: day })
        ).filter((row) => row.market_key === market)
        const orders = (await domainProfile.orders(tx, s, query.domain, key)).filter(
          (row) => row.market_key === market,
        )
        const closed = await domainProfile.targetWithheld(tx, s, { domain: query.domain, key })
        const complete = new Set(
          (await domainProfile.observations(tx, s, query.domain, 2000)).flatMap((o) => {
            const module = ProfileModule.safeParse(o.module).data
            return module &&
              o.document_id !== null &&
              !o.erased &&
              !o.compacted &&
              !o.partial &&
              (o.total === null || o.total <= o.rows) &&
              o.market_key === market &&
              isFresh(module, own, o.observed_day, day)
              ? [o.module]
              : []
          }),
        )
        const blocked = await blockedState(
          tx,
          s,
          canBuy,
          supplierReady(s, query.group === 'backlinks' ? 'marketLinks' : 'domainSnapshot', supplier),
        )
        return {
          workspaceId: s.site,
          domain: query.domain,
          target: query.target,
          canBuy: canBuy && blocked === null,
          blocked,
          documents: saved.map(({ id, kind, body }) => ({
            id,
            kind,
            body: body as Record<string, unknown>,
          })),
          modules: modules
            // One page has no list of pages.
            .filter((module) => module !== 'targetPages' || query.target.scope !== 'page')
            .map((module) => {
              const copy = saved.find((row) => row.module === module)
              const order = orders.find((row) => row.module === module)
              const mine = order?.own ? order : undefined
              const decided = moduleState(
                module,
                own,
                copy && { day: copy.day, fetchedAt: copy.fetched_at },
                order && orderState(order),
                day,
                now,
              )
              const ended = decided.state === 'failed' || decided.state === 'cancelled'
              return {
                module,
                state: decided.state,
                day: copy?.day ?? null,
                own: copy ? copy.own : null,
                fresh: decided.fresh,
                since: decided.since,
                reason: decided.reason,
                ...(decided.reason && order?.supplier && { supplier: order.supplier }),
                orderId: mine?.id ?? null,
                chargedCents: canBuy && ended ? (mine?.charged ?? null) : null,
                canCancel: canBuy && decided.state === 'running' && mine?.cancellable === true,
                offered:
                  canBuy &&
                  blocked === null &&
                  openTargets.has(module) &&
                  fetchable(query.target) &&
                  !complete.has(wholeOf[module]) &&
                  // An open or unclear order cannot be bought again.
                  !(order && blocks(order)),
                withheld:
                  !copy && closed.some((row) => row.module === module && row.market_key === market),
              }
            }),
        }
      })
    },
    recent(actor: Principal, id: WorkspaceId, input: RecentQuery) {
      const { market } = RecentQuery.parse(input)
      return moduleQuery('keywords', db, actor, WorkspaceId.parse(id), RecentDomains, async (tx, s) => {
        const visits = await domainProfile.recent(tx, s, domainLimit)
        const domains = visits.map((v) => v.domain)
        const docs = await domainProfile.documents(
          tx,
          s,
          domains,
          ['domainReport', 'domainSnapshot'],
          today(),
          1,
        )
        const rows = suggestions(s, { domains, market, group: 'keywords' }, docs)
        return {
          workspaceId: s.site,
          items: rows.map((row, i) => ({ ...row, opened: visits[i]!.last_at })),
        }
      })
    },
    // Records that a surface started its own fetch of the domain.
    open(actor: Principal, id: WorkspaceId, input: OpenSurface) {
      const query = OpenSurface.parse(input)
      return moduleCommand(
        surfaceGroup[query.surface],
        db,
        actor,
        WorkspaceId.parse(id),
        async (tx, s) => {
          await domainProfile.open(tx, s, query.domain, query.surface)
          return SurfaceOpened.parse({
            workspaceId: s.site,
            domain: query.domain,
            opened: await openedOf(tx, s, query.domain),
          })
        },
      )
    },
    // The compared domains: confirmed pool, else the strongest organic competitors
    // without hidden hosts, platforms and the own domain.
    comparison(actor: Principal, id: WorkspaceId, input: ComparisonQuery) {
      const query = ComparisonQuery.parse(input)
      return moduleQuery('keywords', db, actor, WorkspaceId.parse(id), DomainComparison, (tx, s) =>
        readComparison(tx, s, query),
      )
    },
    // Courses of figures over a period from the finest series the profile holds.
    trends(actor: Principal, id: WorkspaceId, input: TrendQuery) {
      const query = TrendQuery.parse(input)
      const links = query.figures.filter((f) => linkFigures.has(f))
      const words = query.figures.filter((f) => !linkFigures.has(f))
      const groups = [
        ...(words.length ? (['keywords'] as const) : []),
        ...(links.length ? (['backlinks'] as const) : []),
      ]
      return moduleQuery(
        groups as ['keywords' | 'backlinks', ...('keywords' | 'backlinks')[]],
        db,
        actor,
        WorkspaceId.parse(id),
        DomainTrends,
        (tx, s) => readTrends(tx, s, query),
      )
    },
  }
}

export async function readComparison(tx: Tx, s: Scope, query: z.output<typeof ComparisonQuery>) {
  const key = marketKey(query.market)
  const pool = await poolOf(tx, s)
  const page = await domainProfile.entityPage(tx, s, {
    domain: query.domain,
    kind: 'rival',
    market: key,
    scope: null,
    search: null,
    state: null,
    field: null,
    path: ['intersections'],
    descending: true,
    size: 100,
    skip: 0,
  })
  const metrics = new Map(page.rows.map((row) => [poolHost(row.key), row.value]))
  const entry = (domain: string): ComparisonDomain => {
    const value = metrics.get(poolHost(domain)) as RivalValue | undefined
    const organic = value?.full?.organic
    return {
      domain,
      pool: pool.state.get(poolHost(domain)) ?? null,
      shared: whole(value?.intersections),
      keywords: whole(organic?.keywords),
      traffic: positive(organic?.traffic),
      averagePosition: positive(value?.averagePosition),
    }
  }
  const foreign = (domain: string) =>
    !belongsTo(domain, query.domain) &&
    !belongsTo(query.domain, domain) &&
    !platformHosts.some((p) => belongsTo(domain, p))
  const confirmed = pool.confirmed.filter(foreign)
  const suggested = page.rows
    .map((row) => row.key)
    .filter((domain) => foreign(domain) && pool.state.get(poolHost(domain)) !== 'hidden')
  const chosen = (confirmed.length ? confirmed : suggested).slice(0, query.size)
  return {
    workspaceId: s.site,
    domain: query.domain,
    source: confirmed.length
      ? ('pool' as const)
      : suggested.length
        ? ('suggested' as const)
        : ('none' as const),
    canManage: s.writable,
    domains: chosen.flatMap((domain) => {
      const parsed = WebsiteDomain.safeParse(domain).data
      return parsed ? [entry(parsed)] : []
    }),
  }
}
export async function readTrends(tx: Tx, s: Scope, query: TrendQuery) {
  const values: MetricDays = new Map()
  const market = query.market ? marketKey(query.market) : null
  for (const row of await domainProfile.series(tx, s, query.domain, trendMetrics(query.figures), null)) {
    if (row.market_key !== 'global' && market !== null && row.market_key !== market) continue
    const days = values.get(row.metric) ?? new Map<string, number>()
    if (!days.has(row.day)) days.set(row.day, row.value)
    values.set(row.metric, days)
  }
  return {
    workspaceId: s.site,
    domain: query.domain,
    from: query.from,
    to: query.to,
    trends: query.figures.map((figure) => pickTrend(figure, values, query.from, query.to)),
  }
}

// As jobs.market_blocks: an order that ended without an answer can be bought again.
const blocks = ({ state }: domainProfile.Order) => state === 'queued' || state === 'checking'
const orderState = (order: domainProfile.Order) => ({
  state: order.state,
  failure: order.failure,
  createdAt: order.created_at,
  acceptedAt: order.accepted_at,
  expiresAt: order.expires_at,
  sentAt: order.sent_at,
  settledAt: order.settled_at,
})
function targetOfKey(key: string) {
  const split = key.indexOf(':')
  return MarketTarget.parse({ scope: key.slice(0, split), path: key.slice(split + 1) })
}

// Use the same stored months as the binding offer. Each profile group has
// exactly one monthly history and only that module can reuse its months.
async function modulePreview(
  tx: Tx,
  s: Scope,
  query: ProfilePriceQuery,
  day: string,
  supplier?: SupplierSource,
) {
  const links = query.group === 'backlinks'
  const history = links ? 'linkHistory' : 'history'
  const selection = {
    kind: links ? ('marketLinks' as const) : ('domainSnapshot' as const),
    domain: query.domain,
    market: query.market,
    from: day,
    to: day,
    page: 1,
  }
  const stored = await storedMonths(tx, s, { selection, report: { type: history } }, supplier)
  return (module: OverviewModule, rival?: string) =>
    previewMarket(
      s,
      {
        selection,
        refresh: true,
        ...(module !== 'ranked' && { report: { type: module, ...(rival && { rival }) } }),
      },
      supplier,
      module === history ? stored : undefined,
    )
}

const keywordModules = [
  'ranked',
  'paid',
  'lostKeywords',
  'totals',
  'history',
  'pages',
  'rivals',
] as const
const backlinkModules = [
  'linkTotals',
  'anchors',
  'referrers',
  'linkPages',
  'linkHistory',
  'linkDays',
  'linkChanges',
] as const
function suggestions(s: Scope, query: ModulesQuery, rows: domainProfile.Document[]) {
  const now = today()
  const names = query.group === 'keywords' ? keywordModules : backlinkModules
  return query.domains.map((domain) => {
    const selected = rows.filter((row) => (row.body as { domain?: string })?.domain === domain)
    const docs = readDocs(selected, domain, query.market)
    const own = poolHost(domain) === poolHost(s.domain)
    const parts = names.flatMap((module) => {
      const day = docs[module]?.date
      return day ? [{ module, day, fresh: isFresh(module, own, day, now) }] : []
    })
    const gap = [...docs.gaps.values()]
      .map((doc) => doc.date)
      .sort()
      .at(-1)
    const saved = gap
      ? [...parts, { module: 'gap' as const, day: gap, fresh: isFresh('gap', own, gap, now) }]
      : parts
    const traffic = kpis(docs, 365, '2000-01-01').find((k) => k.key === 'traffic')
    return {
      domain,
      day:
        saved
          .map((p) => p.day)
          .sort()
          .at(-1) ?? null,
      parts: saved,
      visits: traffic?.value ?? null,
      trend: traffic?.series.slice(-12).map((p) => p.value) ?? [],
    }
  })
}

type RivalValue = {
  intersections?: unknown
  averagePosition?: unknown
  full?: { organic?: { keywords?: unknown; traffic?: unknown } }
}
const whole = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null)
const positive = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)

// Confirmed and hidden hosts of the website's competitor pool. Websites without
// keyword research read an empty pool.
async function poolOf(tx: Tx, s: Scope) {
  const state = new Map<string, 'confirmed' | 'suggested' | 'hidden'>()
  const confirmed: string[] = []
  for (const which of ['confirmed', 'hidden', 'suggested'] as const) {
    const { items } = await competitors.list(tx, s, which, 1, 500, platformHosts)
    for (const row of items) {
      state.set(poolHost(row.host), row.state)
      if (row.state === 'confirmed') confirmed.push(row.host)
    }
  }
  return { state, confirmed }
}
// The domains of a keyword gap: confirmed pool (most shared keywords first),
// else the rivals the person chose, else none.
async function comparisonOf(tx: Tx, s: Scope, domain: string, chosen: readonly string[]) {
  const foreign = (host: string) => poolHost(host) !== poolHost(domain)
  const pool = (await competitors.confirmed(tx, s))
    .sort((a, b) => b.shared - a.shared || b.keywords - a.keywords || a.host.localeCompare(b.host))
    .flatMap((row) => WebsiteDomain.safeParse(row.host).data ?? [])
    .filter(foreign)
    .slice(0, 3)
  if (pool.length) return { source: 'pool' as const, domains: pool }
  const own = chosen.filter(foreign).slice(0, 3)
  return own.length
    ? { source: 'selected' as const, domains: own }
    : { source: 'none' as const, domains: [] as string[] }
}
async function openedOf(tx: Tx, s: Scope, domain: string): Promise<SurfacesOpened> {
  const opened: SurfacesOpened = {
    domainOverview: null,
    backlinks: null,
    competitors: null,
    keywordResearch: null,
  }
  for (const row of await domainProfile.opened(tx, s, domain)) {
    const surface = Surface.safeParse(row.surface).data
    if (surface) opened[surface] = { first: row.first_at, last: row.last_at }
  }
  return opened
}

async function filterCompetitionGaps(
  tx: Tx,
  s: Scope,
  query: ModulesQuery,
  rows: domainProfile.Document[],
) {
  const links = query.group === 'backlinks'
  const hidden = links
    ? new Set(
        (await marketMarks.linkMarks(tx, s)).filter((m) => m.flag === 'ignored').map((m) => m.domain),
      )
    : await marketMarks.hiddenGaps(tx, s)
  const ranked = new Map<string, string>()
  if (!links && query.domains.some((d) => poolHost(d) === poolHost(s.domain))) {
    const saved = await domainProfile.documents(tx, s, [s.domain], ['domainSnapshot'], today(), 1, {
      depth: 10,
    })
    for (const row of saved) {
      const body = DomainSnapshot.safeParse(row.body).data
      if (
        !body ||
        marketKey(body.market) !== marketKey(query.market) ||
        (body.delivery === 'purchase' && body.source === 'Paid keywords')
      )
        continue
      for (const entry of rankedRows(body)) {
        const key = entry.phrase.toLowerCase()
        if ((ranked.get(key) ?? '') < row.day) ranked.set(key, row.day)
      }
    }
  }
  for (const row of rows) {
    const body = (links ? AnyLinkReportDocument : DomainReportDocument).safeParse(row.body).data
    if (!body) continue
    const report = body.report
    if (report.type !== 'gap' && report.type !== 'linkGap') continue
    const own = poolHost(body.domain) === poolHost(s.domain)
    const kept =
      report.type === 'gap'
        ? report.rows.filter((entry) => {
            const key = entry.phrase.toLowerCase()
            return !hidden.has(key) && (!own || (ranked.get(key) ?? '') <= body.date)
          })
        : report.rows.filter((entry) => !hidden.has(entry.domain))
    const removed = report.rows.length - kept.length
    if (removed)
      row.body = {
        ...body,
        report: { ...report, rows: kept },
        ...(body.total !== undefined && { total: body.total - removed }),
      }
  }
}
