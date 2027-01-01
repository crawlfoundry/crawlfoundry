import { jobsPerPage } from '@crawlfoundry/contracts/audit'
import {
  OrderQuery,
  StatesQuery,
  type WebsiteStates,
  OrderPage,
  OrderStatus,
  type Order,
  type OrderTarget,
  type OrderConnection,
  type OrderCounts,
} from '@crawlfoundry/contracts/orders'
import {
  bind,
  sessionScope,
  orderWindow,
  openStates,
  runs,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { serviceRow } from './dashboard-services.ts'
import { canStopOrder } from './runs.ts'
import { currentView, orgVersions } from './audit.ts'
import { digest, Fault } from './access.ts'

const priority = (row: Order) =>
  Number(['blocked', 'failed', 'unresolved', 'acceptance_unknown', 'partial'].includes(row.status))
const ascending = (a: string, b: string) => (a === b ? 0 : a < b ? -1 : 1)
const descending = (a: string, b: string) => (a === b ? 0 : a > b ? -1 : 1)

const placeId = (row: Order) => row.workspaceId ?? row.organizationId ?? row.operationId
function targetOf({ kind, operationId: id, detail }: Order): OrderTarget {
  const run = { kind: 'run', id } as const
  switch (kind) {
    case 'audit':
      return detail.auditId ? { kind, id: detail.auditId } : run
    case 'marketLinks':
    case 'domainSnapshot':
      return detail.documentId ? { kind, id: detail.documentId } : run
    case 'domainCheck':
    case 'discovery':
      return detail.number ? { kind, id: detail.number } : run
    case 'area':
      return detail.documentId ? { kind, id: detail.documentId } : run
    case 'metrics':
    case 'serp':
    case 'tracking':
    case 'visibility':
    case 'companyBrief':
    case 'reviewAnswer':
    case 'websiteAnalysis':
    case 'answerLab':
    case 'contentComparison':
    case 'studyWording':
    case 'localVolume':
    case 'linkCheck':
    case 'bundle':
    case 'agent':
      return { kind, id }
  }
}

type Organization = { org: string; organization: string; site?: never }
async function withView<T>(
  db: Database,
  actor: Principal,
  query: StatesQuery,
  read: (tx: Tx, places: (Scope | Organization)[]) => Promise<T>,
) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  if (query.from !== undefined && query.to !== undefined && query.from >= query.to)
    throw new Fault('invalid_request')
  const result = await db.read(actor, async (tx) => {
    const snapshot = await sessionScope(tx)
    if (currentView(snapshot.scopes) !== query.view) throw new Fault('conflict')
    const owned = new Set(
      snapshot.directory.organizations.filter((o) => o.role === 'owner').map((o) => o.organizationId),
    )
    const scopes = snapshot.scopes.filter(
      (s) =>
        (!query.owned || owned.has(s.org)) &&
        (!query.workspaceId || query.workspaceId === s.site) &&
        (!query.organizationId || query.organizationId === s.org),
    )
    const organizations = snapshot.directory.organizations
      .filter(
        (o) =>
          (!query.owned || owned.has(o.organizationId)) &&
          (!query.organizationId || query.organizationId === o.organizationId),
      )
      .map((o) => ({ org: o.organizationId, organization: o.name }))
    if ((query.workspaceId && !scopes.length) || (query.organizationId && !organizations.length))
      throw new Fault('not_found')
    const places =
      query.workspaceId === null
        ? organizations
        : query.workspaceId
          ? scopes
          : [...organizations, ...scopes]
    return { access: orgVersions(snapshot).orgAccess, data: await read(tx, places) }
  })
  // A module, a role or a workspace may have changed while the read was waiting.
  const now = await db.read(actor, (tx) => sessionScope(tx, 'revisions'))
  if (currentView(now.scopes) !== query.view || orgVersions(now).orgAccess !== result.access)
    throw new Fault('conflict')
  return result.data
}

export function dashboardStates(db: Database, actor: Principal, input: StatesQuery) {
  const query = StatesQuery.parse(input)
  return withView(db, actor, query, async (tx, places) => {
    const data: WebsiteStates = { states: [], agents: { running: 0, waiting: 0, completed: 0 } }
    if (query.after && !query.figures) throw new Fault('invalid_request')
    const sites = places.filter((scope): scope is Scope => !!scope.site)
    const start = query.after ? sites.findIndex((scope) => scope.site === query.after) + 1 : 0
    if (query.after && !start) throw new Fault('conflict')
    const page = query.figures ? sites.slice(start, start + 200) : sites
    const selected = query.after ? page : [...places.filter((scope) => !scope.site), ...page]
    const rows = new Map(page.map((scope) => [scope.site, scope]))
    if (query.figures) {
      data.items = []
      data.next = start + page.length < sites.length ? page.at(-1)!.site : null
    }
    for (const { site, summary, facts, cost } of await openStates(tx, selected, query)) {
      const { states, agents } = summary
      if (site && data.items) {
        const scope = rows.get(site)
        if (!scope) throw new Fault('conflict')
        data.items.push(serviceRow(scope, facts, cost, states))
      }
      data.states.push(...states)
      data.agents.running += agents.running
      data.agents.waiting += agents.waiting
      data.agents.completed += agents.completed
    }
    return data
  })
}

export async function ordersPage(db: Database, actor: Principal, input: OrderQuery) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const query = OrderQuery.parse(input)
  const { cursor, ...filters } = query
  const sign = (edge: string) =>
    edge + '.' + digest(JSON.stringify(['orders/v1', actor.sessionId, filters, edge]))
  if (cursor && cursor !== sign(cursor.slice(0, -65))) throw new Fault('conflict')
  const back = cursor?.startsWith('before.') ?? false
  return withView(db, actor, query, async (tx, places) => {
    const counts: OrderCounts = {}
    const rows: Order[] = []
    const own = new Map<string, string | null>()
    const seenAgents = new Map<string, OrderConnection>()
    for (const scope of places) {
      if (scope.site) await bind(tx, scope, 'read')
      const page = await orderWindow(tx, scope, query)
      for (const state of OrderStatus.options) {
        const n = page.counts[state]
        if (n) counts[state] = (counts[state] ?? 0) + n
      }
      for (const agent of page.own_agents) own.set(agent.id, agent.name)
      for (const agent of page.agents) {
        if (!seenAgents.has(agent.id)) seenAgents.set(agent.id, agent)
      }
      const manages = page.rows.length > 0 && (await runs.manager(tx, scope.org))
      for (const row of page.rows) {
        if (!row.state) throw new Error('Missing order state')
        const cancellable = (!scope.site || scope.writable) && canStopOrder(row, row.state, manages)
        if (row.detail.channel === 'work') row.detail.cancellable = cancellable
        rows.push({ ...row, target: targetOf(row), cancellable })
      }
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
          descending(placeId(a), placeId(b))),
    )
    const more = rows.length > jobsPerPage
    const page = rows.slice(0, jobsPerPage)
    if (back) page.reverse()
    const at = (direction: string, row?: Order) =>
      row
        ? sign(
            [direction, priority(row), row.createdAt, row.operationId, row.kind, placeId(row)].join('.'),
          )
        : null
    const total = query.status
      ? (counts[query.status] ?? 0)
      : Object.values(counts).reduce((a, b) => a + b, 0)
    return OrderPage.parse({
      counts,
      total,
      rows: page,
      ...(agents.length ? { agents } : {}),
      ...(own.size && { ownAgents: Array.from(own, ([id, name]) => ({ id, name })) }),
      previous: (back ? more : !!cursor) ? at('before', page.at(0)) : null,
      next: (back ? !!cursor : more) ? at('after', page.at(-1)) : null,
    })
  })
}
