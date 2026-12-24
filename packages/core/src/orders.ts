import { jobsPerPage } from '@crawlfoundry/contracts/audit'
import {
  OrderQuery,
  OrderPage,
  OrderStatus,
  type Order,
  type OrderConnection,
  type OrderCounts,
} from '@crawlfoundry/contracts/orders'
import { bind, sessionScope, orderWindow, type Database, type Principal } from '@crawlfoundry/database'
import { currentView, orgVersions } from './audit.ts'
import { digest, Fault } from './access.ts'

const priority = (row: Order) =>
  Number(['blocked', 'failed', 'unresolved', 'acceptance_unknown', 'partial'].includes(row.status))
const ascending = (a: string, b: string) => (a === b ? 0 : a < b ? -1 : 1)
const descending = (a: string, b: string) => (a === b ? 0 : a > b ? -1 : 1)

export async function ordersPage(db: Database, actor: Principal, input: OrderQuery) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const query = OrderQuery.parse(input)
  const { cursor, ...filters } = query
  const sign = (edge: string) =>
    edge + '.' + digest(JSON.stringify(['orders/v1', actor.sessionId, filters, edge]))
  if (cursor && cursor !== sign(cursor.slice(0, -65))) throw new Fault('conflict')
  const back = cursor?.startsWith('before.') ?? false
  const result = await db.read(actor, async (tx) => {
    const snapshot = await sessionScope(tx)
    if (currentView(snapshot.scopes) !== query.view) throw new Fault('conflict')
    const scopes = snapshot.scopes.filter(
      (s) =>
        (!query.workspaceId || query.workspaceId === s.site) &&
        (!query.organizationId || query.organizationId === s.org),
    )
    if (!scopes.length && (query.workspaceId || query.organizationId)) throw new Fault('not_found')
    const counts: OrderCounts = {}
    const rows: Order[] = []
    const seenAgents = new Map<string, OrderConnection>()
    for (const scope of scopes) {
      await bind(tx, scope, 'read')
      const page = await orderWindow(tx, scope, query)
      for (const state of OrderStatus.options) {
        const n = page.counts[state]
        if (n) counts[state] = (counts[state] ?? 0) + n
      }
      for (const agent of page.agents) {
        if (!seenAgents.has(agent.id)) seenAgents.set(agent.id, agent)
      }
      rows.push(...page.rows)
    }
    const agents = [...seenAgents.values()].sort(
      (a, b) => ascending(a.client, b.client) || ascending(a.kind, b.kind) || ascending(a.id, b.id),
    )
    rows.sort(
      (a, b) =>
        (back ? -1 : 1) *
        (priority(b) - priority(a) ||
          b.createdAt - a.createdAt ||
          descending(a.operationId, b.operationId) ||
          descending(a.kind, b.kind) ||
          descending(a.workspaceId, b.workspaceId)),
    )
    const more = rows.length > jobsPerPage
    const page = rows.slice(0, jobsPerPage)
    if (back) page.reverse()
    const at = (direction: string, row?: Order) =>
      row
        ? sign(
            [direction, priority(row), row.createdAt, row.operationId, row.kind, row.workspaceId].join(
              '.',
            ),
          )
        : null
    const total = query.status
      ? (counts[query.status] ?? 0)
      : Object.values(counts).reduce((a, b) => a + b, 0)
    return {
      access: orgVersions(snapshot).orgAccess,
      data: OrderPage.parse({
        counts,
        total,
        rows: page,
        ...(agents.length ? { agents } : {}),
        previous: (back ? more : !!cursor) ? at('before', page.at(0)) : null,
        next: (back ? !!cursor : more) ? at('after', page.at(-1)) : null,
      }),
    }
  })
  // A module, a role or a workspace may have changed while the read was waiting.
  const now = await db.read(actor, (tx) => sessionScope(tx, 'revisions'))
  if (currentView(now.scopes) !== query.view || orgVersions(now).orgAccess !== result.access)
    throw new Fault('conflict')
  return result.data
}
