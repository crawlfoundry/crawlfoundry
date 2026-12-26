import { useContext } from 'react'
import { hc } from 'hono/client'
import type { TrashApi } from '@crawlfoundry/server/trash'
import {
  TrashReturned,
  TrashRows,
  TrashSteps,
  type TrashBack,
  type TrashRow,
} from '@crawlfoundry/contracts/trash'
import { read } from './api.ts'
import { announce } from './closure-api.ts'
import { PageContext, useSessionPage } from './context.ts'
import type { Label } from './messages.ts'

// Whose trash it is, with the access its page was loaded with.
export type BinHome = { kind: 'site' | 'team'; id: string; access: string }
type Narrow = { area?: string | undefined; who?: string | undefined; cursor?: string | undefined }

const endpoint = hc<TrashApi>('/').api.v1
const websites = endpoint.workspaces[':workspaceId'].trash
const teams = endpoint.organizations[':organizationId'].trash
// One request brings back at most this many.
const most = 100
const query = (narrow: Narrow) =>
  Object.fromEntries(Object.entries(narrow).filter(([, value]) => value !== undefined))

export function trashApi(session: string, { kind, id, access }: BinHome) {
  const headers = { 'X-Crawl-Session': session, 'X-Crawl-Access': access }
  const site = { workspaceId: id }
  const team = { organizationId: id }
  const own = kind === 'site'
  const send = (json: TrashBack) =>
    read(
      own
        ? websites.restore.$post({ param: site, json }, { headers })
        : teams.restore.$post({ param: team, json }, { headers }),
      TrashReturned,
    )
  const entries = (step: string, narrow: Narrow, signal: AbortSignal) => {
    const options = { headers, init: { signal } }
    return read(
      own
        ? websites.steps[':step'].$get({ param: { ...site, step }, query: query(narrow) }, options)
        : teams.steps[':step'].$get({ param: { ...team, step }, query: query(narrow) }, options),
      TrashRows,
    )
  }
  return {
    steps: (narrow: Narrow, signal: AbortSignal) => {
      const options = { headers, init: { signal } }
      return read(
        own
          ? websites.$get({ param: site, query: query(narrow) }, options)
          : teams.$get({ param: team, query: query(narrow) }, options),
        TrashSteps,
      )
    },
    entries,
    // Everything of a step, however long it is.
    async whole(step: string, narrow: Narrow) {
      const rows: TrashRow[] = []
      for (let cursor: string | undefined; ;) {
        const part = await entries(step, { ...narrow, cursor }, AbortSignal.timeout(60_000))
        rows.push(...part.items)
        if (!part.nextCursor) return rows
        cursor = part.nextCursor
      }
    },
    async bring(back: TrashBack): Promise<TrashReturned> {
      const items: TrashReturned['items'] = []
      const all = 'ids' in back ? back.ids : back.items
      for (let i = 0; i < all.length; i += most) {
        const part = all.slice(i, i + most)
        items.push(...(await send('ids' in back ? { ids: part } : { ...back, items: part })).items)
      }
      return { items }
    },
  }
}
export type Returned = TrashReturned['items'][number]

// What just went into the trash.
export type Binned = {
  kind: string
  // The things by their own identifiers, or by their entries in the trash.
  items?: string[]
  entries?: string[]
  // The name of one thing, or how many there are.
  name?: string
  count?: number
  // Whose trash it is. Left out: the open website.
  at?: { site: string } | { org: string }
}
// The message about it, with a part for every trash it went to.
export type Binning = {
  kind: string
  name?: string | undefined
  count: number
  parts: { home: BinHome; back: TrashBack }[]
  // "Undo" did not work: why, and how many entries surely stayed.
  failed?: { why: Label; stuck?: number }
}

// Right after deleting: one short message with "Undo", the same in every area.
export function useBinned() {
  const page = useContext(PageContext)
  const { data } = useSessionPage()
  const homeOf = (at: Binned['at']): BinHome | undefined => {
    if (at && 'org' in at) {
      const team = data.directory?.organizations.find((o) => o.organizationId === at.org)
      return team && { kind: 'team', id: at.org, access: team.accessRevision }
    }
    const site = at ? data.sites.find((s) => s.workspaceId === at.site) : page?.site
    // Whoever only reads has no trash.
    return site?.canStart
      ? { kind: 'site', id: site.workspaceId, access: site.accessRevision }
      : undefined
  }
  return (...things: Binned[]) => {
    const parts = things.flatMap(({ kind, items, entries = [], at }) => {
      const home = homeOf(at)
      const back = items ? { kind, items } : { ids: entries }
      return home && (items ?? entries).length ? [{ home, back }] : []
    })
    const [first] = things
    if (!first || !parts.length) return
    const count = things.reduce((n, x) => n + (x.count ?? (x.items ?? x.entries ?? []).length), 0)
    announce({
      bin: { kind: first.kind, name: things.length === 1 ? first.name : undefined, count, parts },
    })
  }
}
