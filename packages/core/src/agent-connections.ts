import { randomBytes } from 'node:crypto'
import { OrganizationId, type WorkspaceId } from '@crawlfoundry/contracts/access'
import type { SiteRef } from '@crawlfoundry/contracts/agent/common'
import {
  ApproveConnection,
  callRetentionDays,
  ChangeConnection,
  ConnectionActivity,
  ConnectionId,
  type ConnectionList,
  ConnectionTargets,
  ConnectRequest,
  CreateConnection,
  CreatedConnection,
  EndedConnection,
  presetOf,
  type Connection,
  type ConnectionCall,
} from '@crawlfoundry/contracts/agent/connections'
import {
  oauthCodePrefix,
  oauthCodeTtlMs,
  OAuthDecisionResult,
  OAuthRequestTicket,
} from '@crawlfoundry/contracts/oauth'
import { readerKeyPrefix } from '@crawlfoundry/contracts/settings'
import {
  agentConnections,
  oauth as oauthQueries,
  type Database,
  type Principal,
} from '@crawlfoundry/database'
import { digest, Fault } from './access.ts'
import { appPaths } from './addresses.ts'
import { customerOf, mcpAddress } from './oauth.ts'
import { writeBudget } from './purchases/budgets.ts'
import { namePayer } from './purchases/payer.ts'

// What programs may do is decided by an owner in the browser. SQL refuses every
// other sign-in once more (app.connection_owner), so no program widens itself.
function person(actor: Principal) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
}
function written<T extends object>(
  result: T | { error: 'expired' | 'not_found' | 'conflict' | 'limit_reached' },
) {
  if ('error' in result) throw new Fault(result.error === 'expired' ? 'detail_expired' : result.error)
  return result
}

type Customer = ConnectionList['customers'][number]
type SiteAccess = Customer['sites'][number]['access']

function accessBySite(connections: Connection[]) {
  const access = new Map<WorkspaceId, SiteAccess>()
  for (const connection of connections) {
    const customers = new Set(connection.customers)
    for (const site of connection.sites) {
      const entries = access.get(site.id) ?? []
      const whole = site.customerId && customers.has(site.customerId)
      const all = connection.selection === 'allIncludingFuture' || connection.selection === 'allCurrent'
      const reason = all ? 'everywhere' : whole ? 'customer' : 'site'
      entries.push({ connectionId: connection.id, reason })
      access.set(site.id, entries)
    }
  }
  return access
}

function customerAccess(sites: Customer['sites']): Customer['access'] {
  const counts = new Map<string, number>()
  const grants = new Map<string, SiteAccess[number]>()
  for (const site of sites) {
    for (const grant of site.access) {
      grants.set(grant.connectionId, grant)
      counts.set(grant.connectionId, (counts.get(grant.connectionId) ?? 0) + 1)
    }
  }
  return [...grants.values()].map((grant) => ({
    ...grant,
    partial: counts.get(grant.connectionId) !== sites.length,
  }))
}

export async function listConnections(db: Database, actor: Principal, organization: OrganizationId) {
  person(actor)
  const organizationId = OrganizationId.parse(organization)
  return db.read(actor, async (tx) => {
    await namePayer(db, tx)
    const overview = await agentConnections.list(tx, organizationId)
    const access = accessBySite(overview.connections)
    return {
      organizationId,
      ...overview,
      customers: overview.customers.map((customer) => {
        const sites = customer.sites.map((site) => ({ ...site, access: access.get(site.id) ?? [] }))
        return { ...customer, sites, access: customerAccess(sites) }
      }),
    } satisfies ConnectionList
  })
}
// The token is shown once. Only its hash is stored.
export async function createConnection(
  db: Database,
  actor: Principal,
  organization: OrganizationId,
  origin: string,
  raw: CreateConnection,
) {
  person(actor)
  const { budget, ...input } = CreateConnection.parse(raw)
  const token = readerKeyPrefix + randomBytes(32).toString('hex')
  const resource = input.kind === 'mcp' ? mcpAddress(origin, input.customerId) : origin + '/api/v1'
  const team = OrganizationId.parse(organization)
  const connection = await db.write(actor, async (tx) => {
    const created = written(
      await agentConnections.create(
        tx,
        team,
        { ...input, preset: presetOf(input.rights) },
        { resource, hash: digest(token) },
      ),
    )
    if (budget) await writeBudget(db, tx, team, created.id, budget)
    return budget ? { ...created, budgetCoversAll: true } : created
  })
  return CreatedConnection.parse({ connection, token, resource })
}
export async function changeConnection(
  db: Database,
  actor: Principal,
  organization: OrganizationId,
  id: string,
  raw: ChangeConnection,
): Promise<Connection> {
  person(actor)
  const { rights, ...change } = ChangeConnection.parse(raw)
  return written(
    await db.write(actor, (tx) =>
      agentConnections.change(tx, OrganizationId.parse(organization), ConnectionId.parse(id), {
        ...change,
        ...(rights && { rights, preset: presetOf(rights) }),
      }),
    ),
  )
}
export async function endConnection(
  db: Database,
  actor: Principal,
  organization: OrganizationId,
  id: string,
) {
  person(actor)
  const target = ConnectionId.parse(id)
  if (
    !(await db.write(actor, (tx) =>
      agentConnections.end(tx, OrganizationId.parse(organization), target),
    ))
  )
    throw new Fault('not_found')
  return EndedConnection.parse({ id: target, ended: true })
}
export async function connectionActivity(
  db: Database,
  actor: Principal,
  organization: OrganizationId,
  id: string,
  titleOf: (capability: string) => ConnectionCall['title'] = () => null,
) {
  person(actor)
  const since = Date.now() - callRetentionDays * 86400000
  const found = await db.read(actor, (tx) =>
    agentConnections.activity(tx, OrganizationId.parse(organization), ConnectionId.parse(id), since),
  )
  if (!found) throw new Fault('not_found')
  return ConnectionActivity.parse({
    ...found,
    changes: found.changes.map((call) => ({ ...call, title: titleOf(call.capability) })),
  })
}

// What a program that signs in with the scope mcp asks for, and what this owner can give it.
export async function connectRequest(db: Database, actor: Principal, raw: OAuthRequestTicket) {
  person(actor)
  const { request } = OAuthRequestTicket.parse(raw)
  return db.read(actor, async (tx) => {
    const asked = await oauthQueries.previewRequest(tx, digest(request))
    if (!asked) throw new Fault('forbidden')
    if ('error' in asked) throw new Fault(asked.error === 'expired' ? 'detail_expired' : 'not_found')
    if (!asked.scope.startsWith('mcp ')) throw new Fault('not_found')
    const { clientName, redirectUri, resource, expiresAt } = asked
    const customerId = customerOf(resource) ?? null
    const all = await agentConnections.targets(tx)
    const organizations = all.flatMap((team) => {
      const customers = team.customers.filter((c) => !customerId || c.customerId === customerId)
      return customers.length ? [{ ...team, customers }] : []
    })
    const helpers = organizations.length ? [] : await agentConnections.owners(tx)
    return ConnectRequest.parse({
      missing: organizations.length ? null : all.length ? 'customer' : helpers.length ? 'owner' : 'site',
      helpers,
      clientName,
      redirectUri,
      resource,
      expiresAt,
      customerId,
      organizations,
    })
  })
}
export async function approveConnection(db: Database, actor: Principal, raw: ApproveConnection) {
  person(actor)
  const { request, organizationId, confirmed, budget, ...input } = ApproveConnection.parse(raw)
  if (!confirmed) throw new Fault('invalid_request')
  const code = oauthCodePrefix + randomBytes(32).toString('hex')
  const done = await db.write(actor, async (tx) => {
    const approved = written(
      await agentConnections.approve(
        tx,
        organizationId,
        { ...input, preset: presetOf(input.rights) },
        {
          request: digest(request),
          salt: randomBytes(16).toString('hex'),
          code: digest(code),
          until: Date.now() + oauthCodeTtlMs,
        },
      ),
    )
    if (budget) await writeBudget(db, tx, organizationId, approved.connection.id, budget)
    return approved
  })
  const target = new URL(done.redirect_uri)
  target.searchParams.set('code', code)
  if (done.state !== null) target.searchParams.set('state', done.state)
  return OAuthDecisionResult.parse({ redirectTo: target.toString() })
}
export async function connectionTargets(db: Database, actor: Principal, origin: string) {
  person(actor)
  return ConnectionTargets.parse({
    address: mcpAddress(origin),
    organizations: await db.read(actor, (tx) => agentConnections.targets(tx)),
  })
}

const nameOf = (wanted: string) => wanted.trim().toLowerCase()
export function resolveSite<T extends SiteRef>(sites: readonly T[], wanted: string) {
  const name = nameOf(wanted)
  const [site, other] = sites.filter(({ id, domain }) => id === name || domain === name)
  return other ? ('ambiguous' as const) : site
}

export type ReachedSite = Omit<SiteRef, 'id'> & { id: WorkspaceId; path: string }
export type OpenConnection = { connection: Connection; sites: ReachedSite[]; organizationPath: string }
// The connection behind this sign-in with the websites it still reaches.
// Undefined for a key of one website. A connection for several customers looks up only the
// wanted website. Without such a one it lists all of them, which its answer names.
export function openConnection(
  db: Database,
  actor: Principal,
  wanted?: string,
): Promise<OpenConnection | undefined> {
  if (actor.kind === 'own_agent' || actor.kind === 'chat') return Promise.reject(new Fault('forbidden'))
  return db.read(actor, async (tx) => {
    const name = wanted === undefined ? undefined : nameOf(wanted)
    const known = name && name.length <= 253 && !name.includes('\0') ? name : undefined
    let open = await agentConnections.open(tx, known)
    if (known && open?.connection.selection && !open.connection.sites.length)
      open = await agentConnections.open(tx)
    if (!open) return undefined
    const { connection, organization, sites } = open
    return {
      connection,
      organizationPath: appPaths.organization(organization),
      sites: connection.sites.map(({ id, domain }) => {
        const slug = sites[id]
        return { id, domain, path: slug ? appPaths.workspace(organization, slug) : appPaths.dashboard() }
      }),
    }
  })
}
// Records a call after its answer. A connection that ended meanwhile records nothing.
export async function noteCall(
  db: Database,
  actor: Principal,
  call: Parameters<typeof agentConnections.note>[1],
) {
  await db.write(actor, (tx) => agentConnections.note(tx, call))
}
