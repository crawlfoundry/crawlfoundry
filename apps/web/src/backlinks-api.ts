import { hc } from 'hono/client'
import type { z } from 'zod'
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
  ReferrerPrices,
  SearchLinkReceipt,
  type SearchLinkImport,
} from '@crawlfoundry/contracts/backlinks'
import { LinkTasksOpened } from '@crawlfoundry/contracts/agent/backlinks'
import {
  BacklinkOffer,
  BacklinkPurchased,
  type BacklinkConsent,
  type BacklinkPackageQuery,
} from '@crawlfoundry/contracts/agent/market-data'
import { LinkGapAnswer, type LinkGapQuery } from '@crawlfoundry/contracts/competitor-insights'
import {
  LinkCheckDetail,
  LinkChecks,
  LinkCheckStarted,
  type LinkCheckQuery,
  type LinkCheckStart,
} from '@crawlfoundry/contracts/link-checks'
import { LinkMarksChanged, type LinkMarkChange } from '@crawlfoundry/contracts/link-insights'
import { quietHeaders, read, RequestError } from './api.ts'

// Typed client of the backlink situation of one website (docs/backlinks.md).
// Every answer must name the workspace and domain it was asked for.
export function backlinkApi(
  session: string,
  { workspaceId, accessRevision }: Pick<Site, 'workspaceId' | 'accessRevision'>,
) {
  const headers = { 'X-Crawl-Session': session, 'X-Crawl-Access': accessRevision }
  const route = hc<BacklinkApi>('/', { headers }).api.v1.workspaces[':workspaceId'].backlinks
  const param = { workspaceId }
  function here<T extends { workspaceId: string }>(value: T) {
    if (value.workspaceId !== workspaceId) throw new RequestError('proxy')
    return value
  }
  function own<T extends { workspaceId: string; domain: string }>(value: T, domain: string) {
    if (value.domain !== domain) throw new RequestError('proxy')
    return here(value)
  }
  const quiet = (signal?: AbortSignal) => ({ init: { signal: signal ?? null } })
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
    linkPrices: async (domain: string, referrers: string[], signal?: AbortSignal) =>
      own(
        await read(
          route.prices.links.$post({ param, json: { domain, referrers } }, quiet(signal)),
          ReferrerPrices,
        ),
        domain,
      ),
    // A binding offer for a few minutes, and the purchase of exactly that offer.
    preview: async (json: BacklinkPackageQuery, signal?: AbortSignal) =>
      read(route.preview.$post({ param, json }, quiet(signal)), BacklinkOffer),
    buy: async (json: z.input<typeof BacklinkConsent>, quietCents?: number) =>
      read(route.buy.$post({ param, json }, { headers: quietHeaders(quietCents) }), BacklinkPurchased),
    gaps: async (json: LinkGapQuery, signal?: AbortSignal) =>
      here(await read(route.gaps.$post({ param, json }, quiet(signal)), LinkGapAnswer)),
    verify: async (json: LinkCheckStart) =>
      here(await read(route.verify.$post({ param, json }), LinkCheckStarted)),
    verification: async (json: LinkCheckQuery, signal?: AbortSignal) =>
      here(await read(route.verification.$post({ param, json }, quiet(signal)), LinkCheckDetail)),
    verifications: async (signal?: AbortSignal) =>
      here(await read(route.verifications.$post({ param, json: {} }, quiet(signal)), LinkChecks)),
    mark: async (json: LinkMarkChange) =>
      here(await read(route.mark.$post({ param, json }), LinkMarksChanged)),
    gapTasks: async (domains: string[]) =>
      (await read(route.tasks.gaps.$post({ param, json: { domains } }), LinkTasksOpened)).tasks,
    lostTasks: async (domains: string[]) =>
      (await read(route.tasks.lost.$post({ param, json: { domains } }), LinkTasksOpened)).tasks,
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
      const value = await read(
        route['search-import'].$post({ param, json }),
        SearchLinkReceipt,
        !json.preview,
      )
      if (value.workspaceId !== workspaceId || value.date !== json.date) throw new RequestError('proxy')
      return value
    },
  }
}
