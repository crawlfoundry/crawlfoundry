import type { Language } from '@crawlfoundry/contracts/session'
import { randomBytes, randomUUID } from 'node:crypto'
import type { z } from 'zod'
import type { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  canAdminister,
  canInvite,
  CreateOrganization,
  InvitationPreview,
  InvitationSignup,
  OrganizationCommand,
  OrganizationResult,
  type TeamView,
  type Organization,
} from '@crawlfoundry/contracts/organization'
import type {
  ActivityDaysRequest,
  ActivityOverviewRequest,
  TimelineRequest,
} from '@crawlfoundry/contracts/activity'
import {
  SpendingQuery,
  SpendingOverview,
  type SpendSum,
  type SpendingJobsRequest,
  type SpendingRequest,
} from '@crawlfoundry/contracts/spending-report'
import { sumUsd } from '@crawlfoundry/contracts/order-money'
import { BillingRequest, canBillCustomer } from '@crawlfoundry/contracts/billing-report'
import { samplePayments } from './checkout.ts'
import { billMonth } from './billing-report.ts'
import {
  ConnectionOverview,
  ConnectionSearch,
  type Service,
  type SiteConnections,
} from '@crawlfoundry/contracts/connections'
import { HandoverCommand } from '@crawlfoundry/contracts/site-transfer'
import { handoverSite } from './site-transfer.ts'
import { Login } from '@crawlfoundry/contracts/sources'
import {
  settings,
  signup,
  organizations as records,
  agentConnections,
  agentTeam,
  readActivityDays,
  readActivityOverview,
  readBalance,
  readFunds,
  readSpending,
  readSpendingJobs,
  readSpendingOverview,
  spendingClients,
  monthlyUsage,
  type Database,
  type Tx,
  type Principal,
} from '@crawlfoundry/database'
import { digest, Fault } from './access.ts'
import { addressKey, visitorKey } from './signup.ts'
import { queueInvitation, linkRoute } from './person-mail.ts'
import { seal, openSealed, sourceContext } from './sources.ts'

export async function organizationAccess(tx: Tx, actor: Principal, id: OrganizationId) {
  if (actor.kind !== 'session' || !actor.expectedAccess) throw new Fault('forbidden')
  const org = await records.info(tx, id)
  if (!org) throw new Fault('not_found')
  if (org.accessRevision !== actor.expectedAccess) throw new Fault('forbidden')
  return org
}
// The same for a call that may also come from a connection. SQL knows its organization.
export async function organizationReach(tx: Tx, actor: Principal, id: OrganizationId) {
  if (actor.kind === 'own_agent' || actor.kind === 'chat') throw new Fault('forbidden')
  if (actor.kind === 'session') await organizationAccess(tx, actor, id)
  else if (!(await agentConnections.reachesTeam(tx, id))) throw new Fault('not_found')
}
// Trouble first, then what still has to be connected.
const urgency = { attention: 0, disconnected: 1, pending: 2, connected: 3, off: 4 } as const
const essential: Service[] = ['gsc', 'analytics']
function ordered(rows: SiteConnections[], sort: ConnectionSearch['sort'], descending?: boolean) {
  const value = (row: SiteConnections) =>
    !sort || sort === 'domain' || sort === 'customer'
      ? 0
      : sort === 'programs'
        ? row.programCount
        : urgency[row.services[sort].state]
  // Websites without a client come last in both directions.
  const names = (a: SiteConnections, b: SiteConnections) =>
    a.customer && b.customer
      ? a.customer.localeCompare(b.customer, 'de') * (descending ? -1 : 1)
      : Number(!a.customer) - Number(!b.customer)
  const turn = descending ? -1 : 1
  return rows.toSorted(
    (a, b) =>
      (sort === 'customer' ? names(a, b) : (value(a) - value(b)) * turn) ||
      a.domain.localeCompare(b.domain) * (sort === 'domain' ? turn : 1),
  )
}
export async function connectionOverview(
  db: Database,
  actor: Principal,
  id: OrganizationId,
  input: ConnectionSearch,
  offset?: number,
) {
  const query = ConnectionSearch.parse(input)
  const { search = '', page = 1, size = 25, filter, service, sort, descending } = query
  const start = offset ?? (page - 1) * size
  const all =
    actor.kind === 'session'
      ? await organizationReader(db).query(actor, id, (tx) => settings.connections(tx, id, search))
      : await db.read(actor, async (tx) => {
          await organizationReach(tx, actor, id)
          return settings.connections(tx, id, search)
        })
  const services: Service[] = ['gsc', 'analytics', 'bing', 'github', 'indexNow', 'programs']
  const count = (test: (row: SiteConnections) => boolean) => all.filter(test).length
  const tally = (test: (row: SiteConnections, key: Service) => boolean) =>
    Object.fromEntries(services.map((key) => [key, count((row) => test(row, key))]))
  const within = {
    attention: (row: SiteConnections) =>
      (service ? [service] : services).some((key) => row.services[key].state === 'attention'),
    missing: (row: SiteConnections) =>
      (service ? [service] : essential).some((key) =>
        ['disconnected', 'pending'].includes(row.services[key].state),
      ),
  }
  const providers: ConnectionOverview['providers'] = {}
  for (const row of all) {
    const { state } = row.services.analytics
    if (!row.provider || (state !== 'connected' && state !== 'attention')) continue
    const entry = (providers[row.provider] ??= { connected: 0, attention: 0 })
    entry[state]++
  }
  const rows = ordered(filter ? all.filter(within[filter]) : all, sort, descending)
  return ConnectionOverview.parse({
    total: rows.length,
    found: { all: all.length, attention: count(within.attention), missing: count(within.missing) },
    counts: tally((row, key) => row.services[key].state === 'connected'),
    waiting: tally((row, key) => row.services[key].state === 'pending'),
    troubled: tally((row, key) => row.services[key].state === 'attention'),
    providers,
    items: rows.slice(start, start + size),
  })
}

export function moveSecrets(
  key: Buffer,
  id: OrganizationId,
  site: WorkspaceId,
  bundle: records.CredentialsForMove,
  destination: string,
) {
  const identity = { org: id, site, domain: bundle.domain, customer: bundle.customer }
  const sealed: Record<string, string> = {}
  for (const source of bundle.sources) {
    const aad = (customer: string) =>
      sourceContext({ ...identity, customer }, source.id, source.provider, source.target)
    // Re-encrypt for the new customer only after authenticating the entire old context.
    try {
      const login = Login.parse(openSealed(key, source.sealed, aad(bundle.customer)))
      if (login.provider !== source.provider) throw new Fault('conflict')
      sealed[source.id] = seal(key, login, aad(destination))
    } catch {
      throw new Fault('conflict')
    }
  }
  return sealed
}
function sumParts(parts: SpendSum[]) {
  return {
    ...(parts.some((part) => part.hidden) && { hidden: true as const }),
    jobs: parts.reduce((n, p) => n + p.jobs, 0),
    cents: parts.reduce((n, p) => n + p.cents, 0),
    usd: sumUsd(parts.map((p) => p.usd)),
  }
}

async function spendingParts(tx: Tx, team: OrganizationId, raw: SpendingQuery) {
  const query = SpendingQuery.parse(raw)
  if (query.group !== 'customer') return readSpendingOverview(tx, team, query)
  // Group all visible sites before pagination, including the comparison period.
  const result = await readSpendingOverview(tx, team, { ...query, group: 'site', limit: 500 })
  if (result.more) throw new Fault('limit_reached')
  const clients = await spendingClients(tx, team)
  const byClient = Map.groupBy(result.groups, (part) => clients[part.key] ?? 'none')
  const groups = Array.from(byClient, ([key, parts]) => ({
    key,
    domain: null,
    ...sumParts(parts),
    previous: result.previous ? sumParts(parts.flatMap((p) => p.previous ?? [])) : null,
  })).sort(
    (a, b) =>
      b.cents - a.cents ||
      Number(b.usd) - Number(a.usd) ||
      b.jobs - a.jobs ||
      a.key.localeCompare(b.key),
  )
  return SpendingOverview.parse({
    ...result,
    groups: groups.slice(0, query.limit),
    more: Math.max(0, groups.length - query.limit),
  })
}

// Everything that only reads. Exports and programs need no secrets for it.
export function organizationReader(db: Database) {
  async function query<T>(
    actor: Principal,
    id: OrganizationId,
    read: (tx: Tx, org: Organization) => Promise<T>,
    includeModules = false,
  ) {
    if (actor.kind !== 'session') throw new Fault('forbidden')
    const result = await db.read(actor, async (tx) => {
      const org = await organizationAccess(tx, actor, id)
      return {
        revision: org.revision,
        value: await read(tx, org),
        modules: includeModules ? await records.timelineStamp(tx, id) : undefined,
      }
    })
    // A concurrent scope change may invalidate both membership and visible customers.
    await db.read(actor, async (tx) => {
      const current = await organizationAccess(tx, actor, id)
      if (current.revision !== result.revision) throw new Fault('conflict')
      if (
        includeModules &&
        (!result.modules || (await records.timelineStamp(tx, id)) !== result.modules)
      )
        throw new Fault('conflict')
    })
    return result.value
  }
  function view(actor: Principal, id: OrganizationId) {
    return query(actor, id, (tx) => records.view(tx, id))
  }
  // Every member who buys may read the monthly limit. Customer-level members
  // never see the organization's money.
  function spendLimit(actor: Principal, id: OrganizationId) {
    return query(actor, id, (tx, org) => {
      if (org.level === 'customer') throw new Fault('forbidden')
      return records.spendLimit(tx, id)
    })
  }
  // What a connection may read of money and activity, only SQL knows (team_opening.sql).
  const connected = <T>(
    actor: Principal,
    id: OrganizationId,
    read: (tx: Tx, id: OrganizationId) => Promise<T>,
  ) =>
    db.read(actor, async (tx) => {
      await organizationReach(tx, actor, id)
      return read(tx, id)
    })
  function financial<T>(read: (tx: Tx, id: OrganizationId) => Promise<T>) {
    return (actor: Principal, id: OrganizationId) =>
      actor.kind !== 'session'
        ? connected(actor, id, read)
        : query(actor, id, (tx, org) => {
            if (!org.billing || org.level === 'customer') throw new Fault('forbidden')
            return read(tx, id)
          })
  }
  const funds = financial(readFunds)
  const balance = financial(readBalance)
  async function billingReport(actor: Principal, id: OrganizationId, request: BillingRequest) {
    const load = async (tx: Tx) => {
      const input = BillingRequest.parse(request)
      if (input.month > new Date().toISOString().slice(0, 7)) throw new Fault('invalid_request')
      const usage = await monthlyUsage(tx, id, input)
      if (actor.kind !== 'session' && usage.markupBps === undefined) throw new Fault('forbidden')
      const markupBps =
        input.markupBps ??
        usage.markupBps ??
        (await records.budgets(tx, id)).items.find(
          (item) => item.kind === 'customer' && item.target === input.customerId,
        )?.markupBps ??
        0
      return billMonth(usage, { ...input, markupBps })
    }
    if (actor.kind === 'session')
      return query(actor, id, (tx, org) => {
        if (!canBillCustomer(org)) throw new Fault('forbidden')
        return load(tx)
      })
    if (actor.kind !== 'api' && actor.kind !== 'mcp') throw new Fault('forbidden')
    const report = await db.read(actor, load)
    // Catch a withdrawal or a change in coverage during the calculation.
    if (!(await db.read(actor, (tx) => agentTeam.whole(tx, id, 'team', 'read'))))
      throw new Fault('not_found')
    return report
  }
  function activity(actor: Principal, id: OrganizationId, page: number) {
    return query(actor, id, (tx, org) => {
      if (!canAdminister(org)) throw new Fault('forbidden')
      return records.log(tx, id, page)
    })
  }
  function administrative<T>(
    actor: Principal,
    id: OrganizationId,
    read: (tx: Tx, id: OrganizationId) => Promise<T>,
  ) {
    if (actor.kind !== 'session') return connected(actor, id, read)
    return query(
      actor,
      id,
      (tx, org) => {
        if (!canAdminister(org)) throw new Fault('forbidden')
        return read(tx, id)
      },
      true,
    )
  }
  function timeline(actor: Principal, id: OrganizationId, request: TimelineRequest) {
    return administrative(actor, id, async (tx) => {
      const data = await records.timeline(tx, id, request)
      if (data.organizationId !== id) throw new Fault('forbidden')
      return data
    })
  }
  return {
    query,
    financial,
    view,
    spendLimit,
    budgets: (actor: Principal, id: OrganizationId) => query(actor, id, (tx) => records.budgets(tx, id)),
    funds,
    balance,
    billingReport,
    spending: (actor: Principal, id: OrganizationId, request: SpendingRequest) =>
      financial((tx, team) => readSpending(tx, team, request))(actor, id),
    spendingJobs: (actor: Principal, id: OrganizationId, request: SpendingJobsRequest) =>
      financial((tx, team) => readSpendingJobs(tx, team, request))(actor, id),
    // A free period of up to 16 months, compared and in parts.
    spendingOverview: (actor: Principal, id: OrganizationId, raw: SpendingQuery) =>
      financial((tx, team) => spendingParts(tx, team, raw))(actor, id),
    activity,
    timeline,
    activityOverview: (actor: Principal, id: OrganizationId, request: ActivityOverviewRequest) =>
      administrative(actor, id, (tx, team) => readActivityOverview(tx, team, request)),
    activityDays: (actor: Principal, id: OrganizationId, request: ActivityDaysRequest) =>
      administrative(actor, id, (tx, team) => readActivityDays(tx, team, request)),
  }
}
export function organizationService(
  db: Database,
  key: Buffer,
  paymentKey?: Buffer,
  // Where mailed links lead. Without it invitations are passed on by hand.
  origin?: string,
) {
  const payments = samplePayments(db, paymentKey)
  const { query, financial, ...reader } = organizationReader(db)
  async function handover(
    actor: Principal,
    id: OrganizationId,
    raw: HandoverCommand,
    // The plain address of the visitor. The database only ever sees its hash.
    visitor: string,
    language: Language = 'en',
  ) {
    if (actor.kind !== 'session') throw new Fault('forbidden')
    const input = HandoverCommand.parse(raw)
    const { change } = input
    if (
      change.action === 'inspect' ||
      change.action === 'claim' ||
      (change.action === 'create' && change.email)
    ) {
      const org = await db.read(actor, (tx) => organizationAccess(tx, actor, id))
      if (org.role !== 'owner') throw new Fault('forbidden')
      // Attempts commit separately, including wrong codes and rolled-back requests. The
      // counters are apart from the registration, so nobody learns about its requests here.
      const limit = async (area: signup.AttemptArea, subject: string) => {
        const retryAfter = await signup.count(db, area, digest('handover:' + subject))
        if (retryAfter) throw new Fault('rate_limited', { retryAfter })
      }
      const network = visitorKey(key, visitor)
      if (change.action === 'create' && change.email) {
        if (!origin) throw new Fault('mail_unavailable')
        const via = await db.entry(async (tx) => linkRoute(tx, 'handover', origin))
        if (!via || via === 'copy') throw new Fault('mail_unavailable')
        const address = addressKey(key, change.email)
        await limit('mail_ip', id)
        await limit('mail_ip', network)
        await limit('mail_minute', address)
        await limit('mail_day', address)
      } else {
        await limit('code_ip', actor.subject)
        await limit('code_ip', network)
      }
    }
    return db.write(actor, async (tx, queue) =>
      handoverSite(tx, queue, await organizationAccess(tx, actor, id), input, key, origin, language),
    )
  }
  function team(actor: Principal, id: OrganizationId) {
    return query(actor, id, async (tx, org) => {
      if (org.role === 'member' && org.level === 'customer') throw new Fault('forbidden')
      const members = await records.members(tx, id)
      const via = await linkRoute(tx, 'invite', origin)
      return { ...members, mail: via === 'smtp' || via === 'connect' }
    })
  }
  // One mail a minute to an address, whether the link is new or renewed. The
  // refusal rolls everything back, so an earlier link stays valid.
  async function mailInvitation(
    tx: Tx,
    queue: Database['queue'],
    id: OrganizationId,
    ticket: string,
    language: Language,
    find: (invitation: TeamView['invitations'][number]) => boolean,
  ) {
    const { invitations, organization } = await records.members(tx, id)
    const invitation = invitations.find(find)
    if (!invitation) throw new Fault('internal_error')
    if (!origin) throw new Fault('mail_unavailable')
    const minute = Math.floor(Date.now() / 60000)
    const queued = await queueInvitation(tx, queue, key, {
      key: 'invitation:' + digest([id, invitation.email, minute].join(':')),
      to: invitation.email,
      origin,
      token: ticket,
      language,
      name: organization.name,
    })
    if (!queued) throw new Fault('mail_unavailable')
    if ('created' in queued && !queued.created) throw new Fault('rate_limited', { retryAfter: 60 })
    return (await linkRoute(tx, 'invite', origin)) === 'connect' ? 'pending' : undefined
  }
  function change(
    actor: Principal,
    id: OrganizationId,
    command: z.infer<typeof OrganizationCommand>,
    language: Language = 'en',
  ) {
    if (actor.kind !== 'session') throw new Fault('forbidden')
    const { revision, change: cmd } = OrganizationCommand.parse(command)
    const ticket =
      cmd.action === 'invite' || cmd.action === 'renew' ? randomBytes(32).toString('base64url') : null
    return db.write(actor, async (tx, queue) => {
      const org = await organizationAccess(tx, actor, id)
      if (org.revision !== revision) throw new Fault('conflict')
      if (cmd.action === 'dailyLimit' && org.role !== 'owner') throw new Fault('forbidden')
      if (cmd.action === 'monthlyLimit' && org.role !== 'owner' && org.role !== 'admin')
        throw new Fault('forbidden')
      if (
        !canAdminister(org) &&
        cmd.action !== 'leave' &&
        !(cmd.action === 'customerMarkup' && canBillCustomer(org)) &&
        (!canInvite(org) ||
          !['invite', 'renew', 'revoke', 'customerBudget', 'siteBudget'].includes(cmd.action))
      )
        throw new Fault('forbidden')
      const result = await records.change(
        tx,
        org,
        cmd,
        ticket ? digest(ticket) : null,
        (bundle, next) => {
          if (cmd.action !== 'assign') throw new Fault('forbidden')
          return moveSecrets(key, id, cmd.workspaceId, bundle, next)
        },
        randomUUID(),
      )
      if ('error' in result) {
        if (result.error === 'closed')
          return { organizationId: id, workspaceId: result.workspaceId, closed: true as const }
        if ('reason' in result && result.reason === 'budget_held')
          throw new Fault('conflict', { reason: result.reason })
        throw new Fault(result.error)
      }
      const { expiresAt, ...data } = result
      if (result.organizationId !== id || Boolean(expiresAt) !== Boolean(ticket))
        throw new Fault('internal_error')
      if (ticket && (cmd.action === 'invite' || cmd.action === 'renew') && cmd.mail) {
        const delivery = await mailInvitation(tx, queue, id, ticket, language, (invitation) =>
          cmd.action === 'invite' ? invitation.email === cmd.email : invitation.id === cmd.invitationId,
        )
        return OrganizationResult.parse({
          ...data,
          mailed: { expiresAt, ...(delivery && { delivery }) },
        })
      }
      return OrganizationResult.parse(
        ticket ? { ...data, invitation: { token: ticket, expiresAt } } : data,
      )
    })
  }
  function create(actor: Principal, command: z.infer<typeof CreateOrganization>) {
    if (actor.kind !== 'session') throw new Fault('forbidden')
    return db.write(actor, async (tx) => {
      const result = await records.create(tx, CreateOrganization.parse(command))
      if ('error' in result) throw new Fault(result.error === 'closed' ? 'conflict' : result.error)
      return OrganizationResult.parse(result)
    })
  }
  function availability(actor: Principal, enabled: boolean) {
    if (actor.kind !== 'session') throw new Fault('forbidden')
    return db.write(actor, (tx) => records.creation(tx, enabled))
  }
  async function preview(actor: Principal | undefined, token: string) {
    if (actor && actor.kind !== 'session') throw new Fault('forbidden')
    const read = (tx: Tx) => records.invitation(tx, digest(token))
    const value = actor ? await db.read(actor, read) : await db.entry(read)
    if (!value) throw new Fault('not_found')
    return InvitationPreview.parse(value)
  }
  async function join(actor: Principal, token: string) {
    if (actor.kind !== 'session') throw new Fault('forbidden')
    const value = await db.write(actor, (tx) => records.join(tx, digest(token)))
    if (!value) throw new Fault('not_found')
    return value
  }
  async function register(
    input: z.infer<typeof InvitationSignup>,
    hash: (password: string) => Promise<string>,
  ) {
    const { name, token, password } = InvitationSignup.parse(input)
    const info = await preview(undefined, token)
    if (info.mode !== 'guest') throw new Fault('forbidden')
    const passwordHash = await hash(password)
    const result = await db.entry((tx) => records.join(tx, digest(token), { name, passwordHash }))
    if (!result) throw new Fault('not_found')
    return { email: info.email, result }
  }
  return {
    ...reader,
    team,
    handover,
    billingProfile: financial((_tx, organizationId) =>
      Promise.resolve({ organizationId, sampleCheckout: !!paymentKey }),
    ),
    checkoutBook: (actor: Principal, id: OrganizationId, page: number) =>
      financial((tx, team) => payments.book(tx, team, page))(actor, id),
    checkoutAction: payments.act,
    change,
    create,
    join,
    register,
    preview,
    availability,
  }
}
