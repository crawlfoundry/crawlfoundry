import { z } from 'zod'
import type { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  TrashBack,
  TrashCounts,
  TrashEntry,
  TrashPage,
  TrashPut,
  TrashQuery,
  TrashRefusal,
  TrashRestore,
  TrashRows,
  TrashSteps,
  TrashStepsQuery,
  type TrashReturned,
} from '@crawlfoundry/contracts/trash'
import {
  StorageError,
  trash,
  type Database,
  type Owner,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault, workspaceCommand, workspaceQuery } from './access.ts'
import { logEvent } from './log.ts'

// Entries a step shows before somebody opens it.
export const shownEntries = 4

type Mark = { at: number; id: string }
const read = (cursor: string | undefined) => {
  const [at, id] = cursor?.split('.') ?? []
  return at && id ? { at: Number(at), id } : null
}
// One more than wanted was read, so the last page knows that it is the last.
function cut<T extends Mark>(rows: T[], limit: number) {
  const items = rows.slice(0, limit)
  const last = items.at(-1)
  return { items, nextCursor: rows.length > limit && last ? `${last.at}.${last.id}` : null }
}

// Deleting is putting something into the trash. SQL checks the module, the right to delete
// and the owner again. A request is carried out as a whole or not at all, only bring()
// answers for each entry on its own.
export function trashService(db: Database) {
  async function put(tx: Tx, owner: Owner, input: TrashPut) {
    const { kind, items } = TrashPut.parse(input)
    return each(items, (item) => trash.put(tx, owner, kind, item))
  }
  async function restore(tx: Tx, owner: Owner, input: TrashRestore) {
    return each(TrashRestore.parse(input).ids, (id) => trash.restore(tx, owner, id))
  }
  async function each(ids: string[], change: (id: string) => ReturnType<typeof trash.put>) {
    const done: TrashEntry[] = []
    // One order for everybody, so two requests never wait for each other.
    for (const id of [...new Set(ids)].sort()) {
      const result = await change(id)
      if ('error' in result) throw new Fault(result.error)
      done.push(result)
    }
    return done
  }
  const filter = ({ kinds, who, step }: TrashQuery) => ({
    kinds: kinds ?? null,
    who: who ?? null,
    step: step ?? null,
  })
  async function list(tx: Tx, owner: Owner, input: TrashQuery): Promise<TrashPage> {
    const { limit, cursor, ...query } = TrashQuery.parse(input)
    return cut(await trash.list(tx, owner, filter(query), read(cursor), limit + 1), limit)
  }
  // One after the other, each on its own. What still waited for another entry gets a second try
  // once the others are back, so an answer returns with its question whatever comes first.
  async function bring({ query, command }: Home, input: TrashBack): Promise<TrashReturned> {
    const wanted = TrashBack.parse(input)
    const results = new Map<string, TrashRefusal | null>()
    const attempt = async (id: string) => {
      try {
        await command((tx, owner) => restore(tx, owner, { ids: [id] }))
        results.set(id, null)
      } catch (error) {
        const known = error instanceof Fault || error instanceof StorageError
        const code = known ? TrashRefusal.safeParse(error.code) : undefined
        if (!code?.success) throw error
        results.set(id, code.data)
      }
    }
    const named = await query(z.array(TrashEntry), async (tx, owner) => {
      await open(tx, owner)
      return 'kind' in wanted ? trash.named(tx, owner, wanted.kind, wanted.items) : []
    })
    const ids = new Set('ids' in wanted ? wanted.ids : [])
    if ('kind' in wanted) {
      const known = new Map(named.map(({ id, item }) => [item.toLowerCase(), id]))
      for (const item of wanted.items) {
        const id = known.get(item.toLowerCase())
        if (id) ids.add(id)
        else results.set(item, 'not_found')
      }
    }
    for (const id of ids) await attempt(id)
    const waiting = [...ids].filter((id) => results.get(id) === 'conflict')
    if (waiting.length < ids.size) for (const id of waiting) await attempt(id)
    const stuck = waiting.filter((id) => results.get(id) === 'conflict')
    const first = new Map<string, TrashEntry | null>()
    if (stuck.length)
      await query(z.null(), async (tx, owner) => {
        if ('site' in owner) for (const id of stuck) first.set(id, await trash.needs(tx, owner.site, id))
        return null
      })
    return {
      items: [...results].map(([id, error]) => ({ id, error, needs: first.get(id) ?? null })),
    }
  }
  const page = (home: Home) => ({
    steps: (input: TrashStepsQuery = {}) =>
      home.query(TrashSteps, async (tx, owner) => {
        const { limit, cursor, area, who } = TrashStepsQuery.parse(input)
        const query = { kinds: area ? [area] : null, who: who ?? null }
        await open(tx, owner)
        const found = await trash.steps(tx, owner, query, read(cursor), limit + 1, shownEntries)
        return { ...cut(found, limit), counts: await trash.counts(tx, owner) }
      }),
    // The entries of one step, or all of them, with their state.
    entries: (input: TrashQuery = {}) =>
      home.query(TrashRows, async (tx, owner) => {
        const { limit, cursor, ...query } = TrashQuery.parse(input)
        await open(tx, owner)
        return cut(await trash.rows(tx, owner, filter(query), read(cursor), limit + 1), limit)
      }),
    bring: (input: TrashBack) => bring(home, input),
  })
  async function open(tx: Tx, owner: Owner) {
    if (!(await trash.opens(tx, owner))) throw new Fault('forbidden')
  }
  const website = (actor: Principal, site: WorkspaceId): Home => ({
    query: (schema, load) => workspaceQuery(db, actor, site, schema, load),
    command: (change) => workspaceCommand(db, actor, site, change),
  })
  const team = (actor: Principal, org: OrganizationId): Home => ({
    query: async (schema, load) => schema.parse(await db.read(actor, (tx) => load(tx, { org }))),
    command: (change) => db.write(actor, (tx) => change(tx, { org })),
  })
  return {
    list: (actor: Principal, site: WorkspaceId, input: TrashQuery = {}) =>
      workspaceQuery(db, actor, site, TrashPage, (tx, s) => list(tx, s, input)),
    put: (actor: Principal, site: WorkspaceId, input: TrashPut) =>
      workspaceCommand(db, actor, site, (tx, s) => put(tx, s, input)),
    // Everything one name stands for at this moment, such as all checks of a list.
    putFound: (
      actor: Principal,
      site: WorkspaceId,
      kind: TrashPut['kind'],
      find: (tx: Tx, s: Scope) => Promise<string[]>,
    ) =>
      workspaceCommand(db, actor, site, async (tx, s) =>
        each(await find(tx, s), (item) => trash.put(tx, s, kind, item)),
      ),
    restore: (actor: Principal, site: WorkspaceId, input: TrashRestore) =>
      workspaceCommand(db, actor, site, (tx, s) => restore(tx, s, input)),
    // Entries by the names of the things themselves, for programs.
    named: (actor: Principal, site: WorkspaceId, { kind, items }: TrashPut) =>
      workspaceQuery(db, actor, site, z.array(TrashEntry), (tx, s) => trash.named(tx, s, kind, items)),
    counts: (actor: Principal, site: WorkspaceId) =>
      workspaceQuery(db, actor, site, TrashCounts, (tx, s) => trash.counts(tx, s)),
    page: (actor: Principal, site: WorkspaceId) => page(website(actor, site)),
    // Things of the organization itself, such as a report template.
    organization: {
      list: (actor: Principal, org: OrganizationId, input: TrashQuery = {}) =>
        db.read(actor, (tx) => list(tx, { org }, input)),
      put: (actor: Principal, org: OrganizationId, input: TrashPut) =>
        db.write(actor, (tx) => put(tx, { org }, input)),
      restore: (actor: Principal, org: OrganizationId, input: TrashRestore) =>
        db.write(actor, (tx) => restore(tx, { org }, input)),
      named: (actor: Principal, org: OrganizationId, { kind, items }: TrashPut) =>
        db.read(actor, (tx) => trash.named(tx, { org }, kind, items)),
      page: (actor: Principal, org: OrganizationId) => page(team(actor, org)),
    },
  }
}
// A website or an organization, with the access checks of either.
type Home = {
  query: <S extends z.ZodType>(
    schema: S,
    load: (tx: Tx, owner: Owner) => Promise<z.input<S>>,
  ) => Promise<z.output<S>>
  command: <T>(change: (tx: Tx, owner: Owner) => Promise<T>) => Promise<T>
}

// The worker deletes for good what was not restored within 30 days.
export async function emptyTrash(db: Database) {
  const { failed } = await trash.empty(db)
  for (const { kind, code } of failed) logEvent('error', 'trash.erase_failed', { kind, code })
}
