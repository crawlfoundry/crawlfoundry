import { hc } from 'hono/client'
import type { Site } from '@crawlfoundry/contracts/access'
import type { CompetitorApi } from '@crawlfoundry/server/competitors'
import {
  CompetitorPool,
  PoolChange,
  PoolQuery,
  PoolResult,
  type PoolRemoval,
} from '@crawlfoundry/contracts/competitors'
import { read } from './api.ts'

// Typed client of the competitor pool of one website (docs/competitors.md).
export function competitorPoolApi(session: string, { workspaceId, accessRevision }: Site) {
  const headers = { 'X-Crawl-Session': session, 'X-Crawl-Access': accessRevision }
  const route = hc<CompetitorApi>('/', { headers }).api.v1.workspaces[':workspaceId'].competitors
  const param = { workspaceId }
  return {
    list: (json: PoolQuery, signal?: AbortSignal) =>
      read(
        route.pool.list.$post(
          { param, json: PoolQuery.parse(json) },
          { init: { signal: signal ?? null } },
        ),
        CompetitorPool,
      ),
    // A full pool answers 409 limit_reached.
    change: (json: PoolChange) =>
      read(route.pool.$put({ param, json: PoolChange.parse(json) }), PoolResult),
    remove: (json: PoolRemoval) => read(route.pool.$delete({ param, json }), PoolResult),
  }
}
