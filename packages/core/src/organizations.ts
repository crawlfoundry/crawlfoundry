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
  type SpendingJobsRequest,
  type SpendingRequest,
} from '@crawlfoundry/contracts/spending-report'
import { BillingRequest, canBillCustomer } from '@crawlfoundry/contracts/billing-report'
import { samplePayments } from './checkout.ts'
import { billMonth } from './billing-report.ts'
import type { SiteTransferCommand } from '@crawlfoundry/contracts/site-transfer'
import { transferList, transferSite } from './site-transfer.ts'
import { Login } from '@crawlfoundry/contracts/sources'
import {
  mail,
  organizations as records,
  agentConnections,
  readActivityDays,
  readActivityOverview,
  readBalance,
  readFunds,
  readSpending,
  readSpendingJobs,
  readSpendingOverview,
  monthlyUsage,
  type Database,
  type Tx,
  type Principal,
} from '@crawlfoundry/database'
import { digest, Fault } from './access.ts'
import { enqueueMail } from './mail.ts'
import { inviteText, link } from './person-mail.ts'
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
  if (actor.kind === 'session') await organizationAccess(tx, actor, id)
  else if (!(await agentConnections.reachesTeam(tx, id))) throw new Fault('not_found')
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
  function billingReport(actor: Principal, id: OrganizationId, request: BillingRequest) {
    return query(actor, id, async (tx, org) => {
      if (!canBillCustomer(org)) throw new Fault('forbidden')
      const input = BillingRequest.parse(request)
      if (input.month > new Date().toISOString().slice(0, 7)) throw new Fault('invalid_request')
      return billMonth(await monthlyUsage(tx, id, input), input)
    })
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
    funds,
    balance,
    billingReport,
    spending: (actor: Principal, id: OrganizationId, request: SpendingRequest) =>
      financial((tx, team) => readSpending(tx, team, request))(actor, id),
    spendingJobs: (actor: Principal, id: OrganizationId, request: SpendingJobsRequest) =>
      financial((tx, team) => readSpendingJobs(tx, team, request))(actor, id),
    // A free period of up to 16 months, compared and in parts.
    spendingOverview: (actor: Principal, id: OrganizationId, raw: SpendingQuery) =>
      financial((tx, team) => readSpendingOverview(tx, team, SpendingQuery.parse(raw)))(actor, id),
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
  function team(actor: Principal, id: OrganizationId) {
    return query(actor, id, async (tx, org) => {
      if (org.role === 'member' && org.level === 'customer') throw new Fault('forbidden')
      const members = await records.members(tx, id)
      return { ...members, mail: Boolean(origin) && (await mail.supportRecipient(tx)).mail }
    })
  }
  // One mail a minute to an address, whether the link is new or renewed. The
  // refusal rolls everything back, so an earlier link stays valid.
  async function mailInvitation(
    tx: Tx,
    queue: Database['queue'],
    id: OrganizationId,
    ticket: string,
    find: (invitation: TeamView['invitations'][number]) => boolean,
  ) {
    const { invitations, organization } = await records.members(tx, id)
    const invitation = invitations.find(find)
    if (!invitation) throw new Fault('internal_error')
    if (!origin) throw new Fault('mail_unavailable')
    const minute = Math.floor(Date.now() / 60000)
    const queued = await enqueueMail(tx, queue, {
      key: 'invitation:' + digest([id, invitation.email, minute].join(':')),
      to: invitation.email,
      subject: 'Crawl Foundry: Einladung / invitation',
      text: inviteText(organization.name, link(origin, '/invite', ticket)),
    })
    if (!queued) throw new Fault('mail_unavailable')
    if ('created' in queued && !queued.created) throw new Fault('rate_limited', { retryAfter: 60 })
  }
  function change(actor: Principal, id: OrganizationId, command: z.infer<typeof OrganizationCommand>) {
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
        (!canInvite(org) || !['invite', 'renew', 'revoke'].includes(cmd.action))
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
        throw new Fault(result.error)
      }
      const { expiresAt, ...data } = result
      if (result.organizationId !== id || Boolean(expiresAt) !== Boolean(ticket))
        throw new Fault('internal_error')
      if (ticket && (cmd.action === 'invite' || cmd.action === 'renew') && cmd.mail) {
        await mailInvitation(tx, queue, id, ticket, (invitation) =>
          cmd.action === 'invite' ? invitation.email === cmd.email : invitation.id === cmd.invitationId,
        )
        return OrganizationResult.parse({ ...data, mailed: { expiresAt } })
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
    transfers: (actor: Principal, id: OrganizationId) => query(actor, id, transferList),
    transfer: (actor: Principal, id: OrganizationId, input: SiteTransferCommand) =>
      db.write(actor, async (tx) => transferSite(tx, await organizationAccess(tx, actor, id), input)),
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
