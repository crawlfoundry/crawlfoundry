import { hc } from 'hono/client'
import type { Window } from '@crawlfoundry/contracts/analytics'
import type { Site } from '@crawlfoundry/contracts/access'
import { periodWindow } from '@crawlfoundry/contracts/monitoring'
import {
  CannibalQuery,
  RankingCannibalization,
  type RankingMovers,
  type RankingTimeline,
  SerpOverview,
  SerpQuery,
} from '@crawlfoundry/contracts/rankings'
import type { RankingApi } from '@crawlfoundry/server/rankings'
import { read, RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'
import { rankingsApi } from './rankings-api.ts'

// Stored ranking depth for report chapters: new and lost keywords, own pages that
// compete, special result elements and six months of the position distribution.
export type RankDepth = {
  movers?: RankingMovers | undefined
  cannibal?: RankingCannibalization | undefined
  serp?: SerpOverview | undefined
  timeline?: RankingTimeline | undefined
}

function depthRoute(session: string, { accessRevision }: Site) {
  const headers = { 'X-Crawl-Session': session, 'X-Crawl-Access': accessRevision }
  return hc<RankingApi>('/', { headers }).api.v1.workspaces[':workspaceId'].rankings
}

export function useRankDepth(window: Window | undefined, now: number) {
  const { site, data } = usePage()
  const enabled = (site.modules?.includes('keywords') ?? false) && !!window
  const api = rankingsApi(data.identity.session, site)
  const route = depthRoute(data.identity.session, site)
  const param = { workspaceId: site.workspaceId }
  const period = window ?? periodWindow(30, now).current
  const half = periodWindow(180, now).current
  const own = <T extends { workspaceId: string }>(value: T) => {
    if (value.workspaceId !== site.workspaceId) throw new RequestError('proxy')
    return value
  }
  const movers = useSiteQuery(
    ['report-rank-movers', period],
    async (signal) => own(await api.movers({ period, filter: {} }, signal)),
    enabled,
  )
  const timeline = useSiteQuery(
    ['report-rank-timeline', half],
    async (signal) => own(await api.timeline({ period: half, filter: {} }, signal)),
    enabled,
  )
  const cannibal = useSiteQuery(
    ['report-rank-cannibal', period],
    async (signal) =>
      own(
        await read(
          route.cannibalization.$post(
            { param, json: CannibalQuery.parse({ period, filter: {}, page: 1, pageSize: 25 }) },
            { init: { signal } },
          ),
          RankingCannibalization,
        ),
      ),
    enabled,
  )
  const serp = useSiteQuery(
    ['report-rank-serp', period],
    async (signal) =>
      own(
        await read(
          route.serp.$post(
            { param, json: SerpQuery.parse({ period, filter: {} }) },
            { init: { signal } },
          ),
          SerpOverview,
        ),
      ),
    enabled,
  )
  const value: RankDepth = {
    movers: movers.isError ? undefined : movers.data,
    timeline: timeline.isError ? undefined : timeline.data,
    cannibal: cannibal.isError ? undefined : cannibal.data,
    serp: serp.isError ? undefined : serp.data,
  }
  return { value, queries: [movers, timeline, cannibal, serp] }
}
