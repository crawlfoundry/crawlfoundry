import { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  CompetitorPool,
  PoolChange,
  PoolQuery,
  PoolRemoval,
  PoolResult,
  platformHosts,
  poolHost,
  poolLimit,
  poolPageSize,
  type PoolEntry,
} from '@crawlfoundry/contracts/competitors'
import { competitors, rankings, type Database, type Principal } from '@crawlfoundry/database'
import { Fault } from './fault.ts'
import { moduleCommand, moduleQuery } from './modules.ts'

// The competitor pool of a website (docs/competitors.md): readers of the
// keyword module see it, editors change it. Row security repeats both in SQL.

const day = 86400000
function entry(row: competitors.PoolRow): PoolEntry {
  return {
    host: row.host,
    label: row.label,
    state: row.state,
    sources: row.sources,
    evidence:
      row.seen_day === null
        ? null
        : {
            keywords: row.keywords,
            shared: row.shared,
            top10: row.top10,
            overlap: row.overlap,
            visibility: row.visibility,
            day: new Date(row.seen_day * day).toISOString().slice(0, 10),
          },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    confirmedAt: row.confirmed_at,
  }
}

export function competitorPoolService(db: Database) {
  const result = (actor: Principal, id: WorkspaceId, host: string) =>
    moduleQuery('keywords', db, actor, WorkspaceId.parse(id), PoolResult, async (tx, s) => {
      const row = await competitors.entry(tx, s, host)
      return { workspaceId: s.site, entry: row ? entry(row) : null }
    })
  return {
    list(actor: Principal, id: WorkspaceId, input: PoolQuery) {
      const q = PoolQuery.parse(input)
      return moduleQuery('keywords', db, actor, WorkspaceId.parse(id), CompetitorPool, async (tx, s) => {
        const page = await competitors.list(tx, s, q.state, q.page, poolPageSize, platformHosts)
        return {
          workspaceId: s.site,
          state: q.state,
          page: q.page,
          pageSize: poolPageSize,
          total: page.counts[q.state],
          items: page.items.map(entry),
          counts: page.counts,
          limit: poolLimit,
          canManage: s.writable,
        }
      })
    },

    async change(actor: Principal, id: WorkspaceId, input: PoolChange) {
      const change = PoolChange.parse(input)
      const host = poolHost(change.domain)
      await moduleCommand('keywords', db, actor, WorkspaceId.parse(id), async (tx, s) => {
        if (host === rankings.ownHost(s.domain) || host.endsWith('.' + rankings.ownHost(s.domain)))
          throw new Fault('invalid_request')
        const done = await competitors.change(
          tx,
          s,
          host,
          change.state,
          change.source,
          change.label,
          poolLimit,
        )
        if (done === 'limit') throw new Fault('limit_reached')
      })
      return result(actor, id, host)
    },

    async remove(actor: Principal, id: WorkspaceId, input: PoolRemoval) {
      const host = poolHost(PoolRemoval.parse(input).domain)
      await moduleCommand('keywords', db, actor, WorkspaceId.parse(id), async (tx, s) => {
        if (!(await competitors.remove(tx, s, host))) throw new Fault('not_found')
      })
      return result(actor, id, host)
    },
  }
}
