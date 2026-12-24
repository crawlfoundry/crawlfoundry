import { hc } from 'hono/client'
import type { Site } from '@crawlfoundry/contracts/access'
import { marketPreviewHeader } from '@crawlfoundry/contracts/market-orders'
import type { BacklinkApi } from '@crawlfoundry/server/backlinks'
import {
  type BacklinkCheckRemoval,
  BacklinkCheckRemoved,
  BacklinkChecks,
  BacklinkMerged,
  type BacklinkMergedQuery,
  BacklinkPrices,
  BacklinkQuery,
  BacklinkTable,
  type BacklinkTableQuery,
  BacklinkView,
  SearchLinkReceipt,
  type SearchLinkImport,
} from '@crawlfoundry/contracts/backlinks'
import { read, RequestError } from './api.ts'

// Typed client of the backlink situation of one website (docs/backlinks.md).
// Every answer must name the workspace and domain it was asked for.
export function backlinkApi(
  session: string,
  { workspaceId, accessRevision }: Pick<Site, 'workspaceId' | 'accessRevision'>,
) {
  const headers = { 'X-Crawl-Session': session, 'X-Crawl-Access': accessRevision }
  const route = hc<BacklinkApi>('/', { headers }).api.v1.workspaces[':workspaceId'].backlinks
  const param = { workspaceId }
  function own<T extends { workspaceId: string; domain: string }>(value: T, domain: string) {
    if (value.workspaceId !== workspaceId || value.domain !== domain) throw new RequestError('proxy')
    return value
  }
  return {
    view: async (json: BacklinkQuery, signal?: AbortSignal) =>
      own(
        await read(
          route.view.$post(
            { param, json: BacklinkQuery.parse(json) },
            { init: { signal: signal ?? null } },
          ),
          BacklinkView,
        ),
        json.domain,
      ),
    table: async (json: BacklinkTableQuery, signal?: AbortSignal) =>
      own(
        await read(
          route.table.$post({ param, json }, { init: { signal: signal ?? null } }),
          BacklinkTable,
        ),
        json.domain,
      ),
    prices: async (domain: string, signal?: AbortSignal) =>
      own(
        await read(
          route.prices.$post(
            { param, json: { domain } },
            { headers: { [marketPreviewHeader]: '1' }, init: { signal: signal ?? null } },
          ),
          BacklinkPrices,
        ),
        domain,
      ),
    // The entry answers for the own website, whose domain the server names.
    checks: async (signal?: AbortSignal) => {
      const value = await read(
        route.checks.$post({ param, json: {} }, { init: { signal: signal ?? null } }),
        BacklinkChecks,
      )
      if (value.workspaceId !== workspaceId) throw new RequestError('proxy')
      return value
    },
    removeCheck: async (json: BacklinkCheckRemoval) =>
      own(await read(route.checks.remove.$post({ param, json }), BacklinkCheckRemoved), json.domain),
    merged: async (json: BacklinkMergedQuery, signal?: AbortSignal) => {
      const value = await read(
        route.merged.$post({ param, json }, { init: { signal: signal ?? null } }),
        BacklinkMerged,
      )
      if (value.workspaceId !== workspaceId) throw new RequestError('proxy')
      return value
    },
    importSearch: async (json: SearchLinkImport) => {
      const value = await read(route['search-import'].$post({ param, json }), SearchLinkReceipt)
      if (value.workspaceId !== workspaceId || value.date !== json.date) throw new RequestError('proxy')
      return value
    },
  }
}
