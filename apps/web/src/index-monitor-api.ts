import { hc } from 'hono/client'
import { useQueryClient } from '@tanstack/react-query'
import type { IndexMonitorApi } from '@crawlfoundry/server/index-monitor'
import {
  IndexCheckResult,
  IndexExport,
  IndexPageDetail,
  IndexPageList,
  IndexState,
  type IndexCheck,
  type IndexCommand,
  type IndexFilter,
  type IndexPage,
  type IndexPageQuery,
} from '@crawlfoundry/contracts/index-monitor'
import { read, RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'

function useIndexApi() {
  const { data, site } = usePage()
  const { workspaceId, accessRevision } = site
  const headers = { 'X-Crawl-Session': data.identity.session, 'X-Crawl-Access': accessRevision }
  const route = hc<IndexMonitorApi>('/', { headers }).api.v1.workspaces[':workspaceId']['google-index']
  const param = { workspaceId }
  // Every answer names its website. A foreign one never reaches the page.
  const own = <T extends { workspaceId: string }>(value: T) => {
    if (value.workspaceId !== workspaceId) throw new RequestError('proxy')
    return value
  }
  return { route, param, own }
}

export function useIndexState(source: string | undefined) {
  const { route, param, own } = useIndexApi()
  return useSiteQuery(
    ['index-monitor', source],
    async (signal) => {
      if (!source) throw new RequestError('forbidden')
      return own(
        await read(route.state.$post({ param, json: { source } }, { init: { signal } }), IndexState),
      )
    },
    !!source,
  )
}

export function useIndexPages(query: IndexPageQuery) {
  const { route, param, own } = useIndexApi()
  return useSiteQuery(['index-pages', query.source, query], async (signal) =>
    own(await read(route.pages.$post({ param, json: query }, { init: { signal } }), IndexPageList)),
  )
}

export function useIndexPage(source: string, page: number) {
  const { route, param, own } = useIndexApi()
  return useSiteQuery(['index-page', source, page], async (signal) =>
    own(
      await read(
        route.page.$post({ param, json: { source, page } }, { init: { signal } }),
        IndexPageDetail,
      ),
    ),
  )
}

export function useIndexCommands() {
  const { route, param, own } = useIndexApi()
  const queries = useQueryClient()
  const refresh = () => queries.invalidateQueries({ queryKey: ['feature'] })
  return {
    command: async (json: IndexCommand) => {
      const state = own(await read(route.command.$post({ param, json }), IndexState))
      await refresh()
      return state
    },
    check: async (json: IndexCheck) => {
      const result = await read(route.check.$post({ param, json }), IndexCheckResult)
      if (result.ok) await refresh()
      return result
    },
    rows: async (source: string, filter: IndexFilter) => {
      const rows: IndexPage[] = []
      for (let after: number | null = 0; after !== null;) {
        const part: IndexExport = own(
          await read(route.rows.$post({ param, json: { source, filter, after } }), IndexExport),
        )
        // Page numbers only rise, so the walk always ends.
        if (part.next !== null && part.next <= after) throw new RequestError('proxy')
        rows.push(...part.rows)
        after = part.next
      }
      return rows
    },
  }
}
