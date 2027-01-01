import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  cut,
  nextCursor,
  SavedListQuery,
  SavedListRead,
  SavedListRows,
  SavedLists,
  skipOf,
} from '@crawlfoundry/contracts/market-insights'
import {
  domainProfile,
  marketAccess,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './fault.ts'
import { moduleQuery } from './modules.ts'

// A view read for a file. A file leaves the website, so every saved list behind it has to be
// released to the customer, or to the program that asked for it.
export type Reading = Scope & { file?: Principal['kind'] | false; documents?: Set<string> }
export async function release<T extends { id: string }>(tx: Tx, s: Reading, rows: T[]) {
  if (s.file && !(await domainProfile.released(tx, s, [...new Set(rows.map((row) => row.id))])))
    throw new Fault(s.file === 'session' ? 'forbidden' : 'not_shared')
  if (s.documents) for (const row of rows) s.documents.add(row.id)
  return rows
}

const kinds = {
  keywords: ['domainSnapshot', 'domainReport', 'targetReport'],
  backlinks: ['linkReport', 'marketLinks', 'targetLinkReport'],
}
const described = (row: domainProfile.SavedList) => ({
  id: row.item,
  domain: row.domain,
  parts: row.modules,
  market: row.market_key,
  rival: row.rival,
  target: row.target_key,
  day: row.day,
  rows: row.rows,
  fetchedAt: row.fetched_at,
})
// The lists this website fetched itself. trashService puts them into the trash.
export function savedListService(db: Database) {
  return {
    rows(actor: Principal, id: WorkspaceId, group: keyof typeof kinds, input: SavedListRead) {
      const query = SavedListRead.parse(input)
      return moduleQuery(group, db, actor, id, SavedListRows, async (tx, s) => {
        const found = (await domainProfile.savedLists(tx, s, kinds[group])).find(
          (row) => row.item === query.id,
        )
        if (!found) throw new Fault('not_found')
        const skip = skipOf(query.cursor)
        const rows = await domainProfile.savedListRows(tx, s, query.id, kinds[group], skip, query.limit)
        const total = rows[0]?.total ?? 0
        return {
          workspaceId: s.site,
          list: described(found),
          total,
          rows: rows.map(({ n, module, value }) => ({
            n,
            part: module,
            values: value as Record<string, unknown>,
          })),
          nextCursor: nextCursor(skip, rows.length, total),
        }
      })
    },
    list(actor: Principal, id: WorkspaceId, group: keyof typeof kinds, input: SavedListQuery) {
      const query = SavedListQuery.parse(input)
      return moduleQuery(group, db, actor, id, SavedLists, async (tx, s) => ({
        workspaceId: s.site,
        canManage: await marketAccess.manages(tx, s),
        ...cut(
          (await domainProfile.savedLists(tx, s, kinds[group]))
            .filter((row) => !query.domain || row.domain === query.domain)
            .map(described),
          query,
        ),
      }))
    },
  }
}
