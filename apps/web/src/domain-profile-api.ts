import { useMemo } from 'react'
import { hc } from 'hono/client'
import type { Site } from '@crawlfoundry/contracts/access'
import {
  ComparisonQuery,
  DomainComparison,
  DomainStatus,
  DomainTarget,
  DomainTrends,
  OpenSurface,
  RecentDomains,
  RecentQuery,
  StatusQuery,
  SurfaceOpened,
  TargetQuery,
  TrendQuery,
  DomainEntities,
  DomainModules,
  DomainObservations,
  DomainProfileLatest,
  DomainTimeline,
  EntityQuery,
  MarketExport,
  MarketExportDecision,
  ModulesQuery,
  ObservationQuery,
  ProfilePriceQuery,
  ProfilePrices,
  ProfileQuery,
  TimelineQuery,
} from '@crawlfoundry/contracts/domain-profile'
import type { DomainProfileApi } from '@crawlfoundry/server/domain-profile'
import { read } from './api.ts'
import { usePage } from './context.ts'

// Typed client of the enriching domain profile (docs/domain-profile.md).
export function domainProfileApi(session: string, { workspaceId, accessRevision }: Site) {
  const headers = { 'X-Crawl-Session': session, 'X-Crawl-Access': accessRevision }
  const route = hc<DomainProfileApi>('/', { headers }).api.v1.workspaces[':workspaceId'][
    'domain-profile'
  ]
  const param = { workspaceId }
  const init = (signal?: AbortSignal) => ({ init: { signal: signal ?? null } })
  return {
    checkExport: (json: MarketExport, signal: AbortSignal) =>
      read(
        route.export.$post({ param, json: MarketExport.parse(json) }, init(signal)),
        MarketExportDecision,
      ),
    latest: (json: ProfileQuery, signal?: AbortSignal) =>
      read(
        route.latest.$post({ param, json: ProfileQuery.parse(json) }, init(signal)),
        DomainProfileLatest,
      ),
    timeline: (json: TimelineQuery, signal?: AbortSignal) =>
      read(
        route.timeline.$post({ param, json: TimelineQuery.parse(json) }, init(signal)),
        DomainTimeline,
      ),
    entities: (json: EntityQuery, signal?: AbortSignal) =>
      read(route.entities.$post({ param, json: EntityQuery.parse(json) }, init(signal)), DomainEntities),
    observations: (json: ObservationQuery, signal?: AbortSignal) =>
      read(
        route.observations.$post({ param, json: ObservationQuery.parse(json) }, init(signal)),
        DomainObservations,
      ),
    prices: (json: ProfilePriceQuery, signal?: AbortSignal) =>
      read(
        route.prices.$post({ param, json: ProfilePriceQuery.parse(json) }, init(signal)),
        ProfilePrices,
      ),
    status: (json: StatusQuery, signal?: AbortSignal) =>
      read(route.status.$post({ param, json: StatusQuery.parse(json) }, init(signal)), DomainStatus),
    // The lists of one folder, page or host name with the state of their orders.
    target: (json: TargetQuery, signal?: AbortSignal) =>
      read(route.target.$post({ param, json: TargetQuery.parse(json) }, init(signal)), DomainTarget),
    comparison: (json: ComparisonQuery, signal?: AbortSignal) =>
      read(
        route.comparison.$post({ param, json: ComparisonQuery.parse(json) }, init(signal)),
        DomainComparison,
      ),
    trends: (json: TrendQuery, signal?: AbortSignal) =>
      read(route.trends.$post({ param, json: TrendQuery.parse(json) }, init(signal)), DomainTrends),
    recent: (json: RecentQuery, signal?: AbortSignal) =>
      read(route.recent.$post({ param, json: RecentQuery.parse(json) }, init(signal)), RecentDomains),
    opened: (json: OpenSurface, signal?: AbortSignal) =>
      read(route.opened.$post({ param, json: OpenSurface.parse(json) }, init(signal)), SurfaceOpened),
    modules: (json: ModulesQuery, signal?: AbortSignal) =>
      read(route.modules.$post({ param, json: ModulesQuery.parse(json) }, init(signal)), DomainModules),
  }
}

export function useProfileApi() {
  const { data, site } = usePage()
  const session = data.identity.session
  return useMemo(() => domainProfileApi(session, site), [session, site.workspaceId, site.accessRevision])
}
