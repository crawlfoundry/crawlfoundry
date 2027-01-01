import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  ForgetSearch,
  RecentSearches,
  SearchExtract,
  SearchHit,
  SearchKind,
  SearchPage,
  searchPageSize,
  SearchPages,
  SearchQuery,
  SearchResults,
  SearchTarget,
} from '@crawlfoundry/contracts/search'
import {
  content,
  modules,
  search,
  sqlState,
  StorageError,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault, resolveScope, workspaceQuery } from './access.ts'
import type { Call } from './capabilities/registry.ts'
import { contentPages, optional } from './content.ts'
import { keywordView } from './keyword-orders.ts'
import { moduleQuery } from './modules.ts'
import { listTasks } from './task-work.ts'

// ownPages first checks keywords, then reads the content inventory.
const features = {
  keyword: ['keywords'],
  page: ['keywords', 'content'],
  task: ['agents'],
  report: ['reports'],
} as const

function person(actor: Principal) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return actor
}

// A group without its module is missing, a slow one says so. Neither stops the others.
async function reached<T>(read: () => Promise<T>) {
  try {
    return await read()
  } catch (error) {
    if (error instanceof StorageError && error.code === 'forbidden') return undefined
    if (sqlState(error) === '57014') return 'timeout' as const
    throw error
  }
}
const sourceOf = (db: Database, kind: SearchKind) => (kind === 'keyword' ? keywordView(db) : db)
const group = (
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  kind: SearchKind,
  by: string | string[],
) =>
  reached(() =>
    moduleQuery(features[kind], sourceOf(db, kind), actor, site, z.array(SearchHit), (tx, s) =>
      search.hits(tx, s, kind, by),
    ),
  )

type Program = Pick<Call, 'actor' | 'as' | 'reader'>

function readers({ actor, as, reader }: Program) {
  if ((actor.kind !== 'api' && actor.kind !== 'mcp') || actor.area !== 'sites' || actor.right !== 'read')
    throw new Fault('forbidden')
  const keyword = as('keywords', 'read')
  return {
    keyword,
    page: keyword && as('content', 'read') ? reader : undefined,
    task: as('actions', 'read'),
    report: as('reports', 'read'),
  }
}

async function permitted(tx: Tx, s: Scope, kinds: SearchKind[], program: boolean) {
  if (!program) {
    const current = await modules.selection(tx, s)
    return kinds.filter((kind) =>
      features[kind].every(
        (name) => current.installation.includes(name) && current.organization.includes(name),
      ),
    )
  }
  // Module settings are private to sessions. Recheck each grant in this snapshot.
  const allowed = await content.inArea(tx, s, 'sites', async (part) => {
    const open = new Set<string>()
    for (const feature of new Set(kinds.map((kind) => features[kind]).flat())) {
      if (await optional(part, s, feature, () => Promise.resolve(true))) open.add(feature)
    }
    return kinds.filter((kind) => features[kind].every((name) => open.has(name)))
  })
  if (!allowed) throw new Fault('forbidden')
  return allowed.value
}

async function groups(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  by: string | SearchTarget[],
  program?: Program,
) {
  const access = program && readers(program)
  const rows = await Promise.all(
    SearchKind.options.map(async (kind) => {
      const reader = access ? access[kind] : actor
      const selection = typeof by === 'string' ? by : by.filter((t) => t.kind === kind).map((t) => t.id)
      const hits =
        reader && selection.length ? await group(db, reader, site, kind, selection) : undefined
      return { kind, hits }
    }),
  )
  return (tx: Tx, s: Scope) => gathered(tx, s, rows, !!program)
}

// A fast group may have lost its module while another one was still running.
async function gathered<T extends object>(
  tx: Tx,
  s: Scope,
  rows: { kind: SearchKind; hits: T | 'timeout' | undefined }[],
  program = false,
) {
  const kinds = rows.flatMap(({ kind, hits }) => (hits === undefined ? [] : [kind]))
  const current = await permitted(tx, s, kinds, program)
  const allowed = rows.filter(({ kind }) => current.includes(kind))
  const incomplete = allowed.flatMap(({ kind, hits }) => (hits === 'timeout' ? [kind] : []))
  const found = allowed.flatMap(({ kind, hits }) =>
    typeof hits === 'object' ? [[kind, hits] as const] : [],
  )
  return { incomplete, found }
}

export async function searchWebsite(
  db: Database,
  caller: Principal | Program,
  site: WorkspaceId,
  input: SearchQuery,
) {
  const { text } = SearchQuery.parse(input)
  const actor = 'kind' in caller ? person(caller) : caller.actor
  const program = 'kind' in caller ? undefined : caller
  const collect = await groups(db, actor, site, text, program)
  return workspaceQuery(db, actor, site, SearchResults, async (tx, s) => {
    const { found, incomplete } = await collect(tx, s)
    return { workspaceId: site, ...Object.fromEntries(found), incomplete }
  })
}

// Which rows of a kind stand on a page. Pages and tasks come from the services of their lists.
async function matching(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  kind: SearchKind,
  text: string,
  offset: number,
) {
  const limit = searchPageSize
  if (kind === 'page') {
    const { total, items } = await contentPages(db, actor, site, { search: text, limit, offset })
    return { total, ids: items.map(({ pageId }) => pageId) }
  }
  if (kind === 'task') {
    const { total, items } = await listTasks(db, actor, site, { q: text, limit, cursor: String(offset) })
    return { total, ids: items.map(({ packageId }) => packageId) }
  }
  return moduleQuery(features[kind], sourceOf(db, kind), actor, site, search.Matches, (tx, s) =>
    search.matches(tx, s, kind, { text, limit, offset }),
  )
}

// Every match in pages, with the same readers and final checks as the short list.
export async function searchPages(
  db: Database,
  caller: Principal | Program,
  site: WorkspaceId,
  input: SearchPage,
) {
  const { text, kind: only, page } = SearchPage.parse(input)
  const actor = 'kind' in caller ? person(caller) : caller.actor
  const access = 'kind' in caller ? undefined : readers(caller)
  const rows = await Promise.all(
    (only ? [only] : SearchKind.options).map(async (kind) => {
      const reader = access ? access[kind] : actor
      if (!reader) return { kind, hits: undefined }
      if (access && kind !== 'keyword') {
        const hits = await reached(() =>
          moduleQuery(features[kind], db, reader, site, search.HitPage, (tx, s) =>
            search.programPage(tx, s, kind, text, page),
          ),
        )
        return { kind, hits }
      }
      const found = await reached(() =>
        matching(db, reader, site, kind, text, (page - 1) * searchPageSize),
      )
      if (typeof found !== 'object') return { kind, hits: found }
      const hits = await group(db, reader, site, kind, found.ids)
      if (!Array.isArray(hits)) return { kind, hits }
      const items = found.ids.flatMap((id) => hits.find((hit) => hit.id === id) ?? [])
      return { kind, hits: { total: found.total, items } }
    }),
  )
  return workspaceQuery(db, actor, site, SearchPages, async (tx, s) => {
    const { found, incomplete } = await gathered(tx, s, rows, !!access)
    return { workspaceId: site, ...Object.fromEntries(found), incomplete }
  })
}

export async function recentSearches(db: Database, actor: Principal, site: WorkspaceId) {
  const keys = await workspaceQuery(db, person(actor), site, search.RecentKeys, search.recent)
  const collect = await groups(db, actor, site, keys)
  return workspaceQuery(db, actor, site, RecentSearches, async (tx, s) => {
    const { found, incomplete } = await collect(tx, s)
    const hits = new Map(found)
    const items = (await search.recent(tx, s)).flatMap(({ kind, id, openedAt }) => {
      const hit = hits.get(kind)?.find((item) => item.id === id)
      return hit ? [{ hit, openedAt }] : []
    })
    return { workspaceId: site, incomplete, items }
  })
}

export function searchExtract(db: Database, actor: Principal, site: WorkspaceId) {
  return workspaceQuery(db, person(actor), site, SearchExtract, search.extract)
}

// A reader can manage their own history without the right to start work.
function change(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  open: boolean,
  target?: SearchTarget,
) {
  const session = person(actor)
  return db.write(session, async (tx) => {
    const s = await resolveScope(tx, site, 'read')
    if (
      s.actor !== session.subject ||
      (session.expectedAccess !== undefined && session.expectedAccess !== s.stamp)
    )
      throw new Fault('forbidden')
    if (!(await search.change(tx, s, open, target))) throw new Fault('not_found')
    return { workspaceId: s.site }
  })
}

export function rememberSearch(db: Database, actor: Principal, site: WorkspaceId, input: SearchTarget) {
  return change(db, actor, site, true, SearchTarget.parse(input))
}

export function forgetSearch(db: Database, actor: Principal, site: WorkspaceId, input: ForgetSearch) {
  const target = ForgetSearch.parse(input)
  return change(db, actor, site, false, 'all' in target ? undefined : target)
}
