import { hc } from 'hono/client'
import type { Site } from '@crawlfoundry/contracts/access'
import {
  type ForgetSearch,
  RecentSearches,
  SearchChanged,
  SearchExtract,
  SearchPage,
  SearchPages,
  SearchQuery,
  SearchResults,
  type SearchTarget,
} from '@crawlfoundry/contracts/search'
import type { SearchApi } from '@crawlfoundry/server/search'
import { read, RequestError } from './api.ts'

// The server takes five searches a second. Whoever asks faster waits, nobody sees an error.
export const crowded = {
  retry: (count: number, error: unknown) =>
    count < 3 && error instanceof RequestError && error.code === 'rate_limited',
  retryDelay: (_: number, error: unknown) =>
    ((error instanceof RequestError && error.retryAfter) || 1) * 1000,
}

export function searchApi(session: string, { workspaceId, accessRevision }: Site) {
  const headers = { 'X-Crawl-Session': session, 'X-Crawl-Access': accessRevision }
  const route = hc<SearchApi>('/', { headers }).api.v1.workspaces[':workspaceId'].search
  const param = { workspaceId }
  return {
    search: (text: string, signal: AbortSignal) =>
      read(
        route.$post({ param, json: SearchQuery.parse({ text }) }, { init: { signal } }),
        SearchResults,
      ),
    pages: (page: SearchPage, signal: AbortSignal) =>
      read(
        route.pages.$post({ param, json: SearchPage.parse(page) }, { init: { signal } }),
        SearchPages,
      ),
    recent: (signal: AbortSignal) =>
      read(route.recent.$get({ param }, { init: { signal } }), RecentSearches),
    extract: (signal: AbortSignal) =>
      read(route.recent.export.$get({ param }, { init: { signal } }), SearchExtract),
    remember: ({ kind, id }: SearchTarget, signal: AbortSignal) =>
      read(route.open.$post({ param, json: { kind, id } }, { init: { signal } }), SearchChanged),
    forget: (target: ForgetSearch, signal: AbortSignal) => {
      const json = 'all' in target ? target : { kind: target.kind, id: target.id }
      return read(route.forget.$post({ param, json }, { init: { signal } }), SearchChanged)
    },
  }
}
