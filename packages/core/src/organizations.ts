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
  type Organization,
} from '@crawlfoundry/contracts/organization'
import type { TimelineRequest } from '@crawlfoundry/contracts/activity'
import { BillingRequest, canBillCustomer } from '@crawlfoundry/contracts/billing-report'
import { samplePayments } from './checkout.ts'
import { billMonth } from './billing-report.ts'
import type { SiteTransferCommand } from '@crawlfoundry/contracts/site-transfer'
import { transferList, transferSite } from './site-transfer.ts'
import { Login } from '@crawlfoundry/contracts/sources'
import {
  organizations as records,
  readBalance,
  readFunds,
  monthlyUsage,
  type Database,
  type Tx,
  type Principal,
} from '@crawlfoundry/database'
import { digest, Fault } from './access.ts'
import { seal, openSealed, sourceContext } from './sources.ts'

async function access(tx: Tx, actor: Principal, id: OrganizationId) {
  if (actor.kind !== 'session' || !actor.expectedAccess) throw new Fault('forbidden')
  const org = await records.info(tx, id)
  if (!org) throw new Fault('not_found')
  if (org.accessRevision !== actor.expectedAccess) throw new Fault('forbidden')
  return org
}
function moveSecrets(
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
export function organizationService(db: Database, key: Buffer, paymentKey?: Buffer) {
  const payments = samplePayments(db, paymentKey)
  async function query<T>(
    actor: Principal,
    id: OrganizationId,
    read: (tx: Tx, org: Organization) => Promise<T>,
    includeModules = false,
  ) {
    if (actor.kind !== 'session') throw new Fault('forbidden')
    const result = await db.read(actor, async (tx) => {
      const org = await access(tx, actor, id)
      return {
        revision: org.revision,
        value: await read(tx, org),
        modules: includeModules ? await records.timelineStamp(tx, id) : undefined,
      }
    })
    // A concurrent scope change may invalidate both membership and visible customers.
    await db.read(actor, async (tx) => {
      const current = await access(tx, actor, id)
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
  function team(actor: Principal, id: OrganizationId) {
    return query(actor, id, (tx, org) => {
      if (org.role === 'member' && org.level === 'customer') throw new Fault('forbidden')
      return records.members(tx, id)
    })
  }
  // Every member who buys may read the monthly limit. Customer-level members
  // never see the organization's money.
  function spendLimit(actor: Principal, id: OrganizationId) {
    return query(actor, id, (tx, org) => {
      if (org.level === 'customer') throw new Fault('forbidden')
      return records.spendLimit(tx, id)
    })
  }
  function financial<T>(read: (tx: Tx, id: OrganizationId) => Promise<T>) {
    return (actor: Principal, id: OrganizationId) =>
      query(actor, id, (tx, org) => {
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
  function timeline(actor: Principal, id: OrganizationId, request: TimelineRequest) {
    return query(
      actor,
      id,
      async (tx, org) => {
        if (!canAdminister(org)) throw new Fault('forbidden')
        const data = await records.timeline(tx, id, request)
        if (data.organizationId !== id) throw new Fault('forbidden')
        return data
      },
      true,
    )
  }
  function change(actor: Principal, id: OrganizationId, command: z.infer<typeof OrganizationCommand>) {
    if (actor.kind !== 'session') throw new Fault('forbidden')
    const { revision, change: cmd } = OrganizationCommand.parse(command)
    const ticket =
      cmd.action === 'invite' || cmd.action === 'renew' ? randomBytes(32).toString('base64url') : null
    return db.write(actor, async (tx) => {
      const org = await access(tx, actor, id)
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
      if ('error' in result) throw new Fault(result.error)
      const { expiresAt, ...data } = result
      if (result.organizationId !== id || Boolean(expiresAt) !== Boolean(ticket))
        throw new Fault('internal_error')
      return OrganizationResult.parse(
        ticket ? { ...data, invitation: { token: ticket, expiresAt } } : data,
      )
    })
  }
  function create(actor: Principal, command: z.infer<typeof CreateOrganization>) {
    if (actor.kind !== 'session') throw new Fault('forbidden')
    return db.write(actor, async (tx) => {
      const result = await records.create(tx, CreateOrganization.parse(command))
      if ('error' in result) throw new Fault(result.error)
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
    if (info.mode !== 'register') throw new Fault('forbidden')
    const passwordHash = await hash(password)
    const result = await db.entry((tx) => records.join(tx, digest(token), { name, passwordHash }))
    if (!result) throw new Fault('not_found')
    return { email: info.email, result }
  }
  return {
    view,
    team,
    transfers: (actor: Principal, id: OrganizationId) => query(actor, id, transferList),
    transfer: (actor: Principal, id: OrganizationId, input: SiteTransferCommand) =>
      db.write(actor, async (tx) => transferSite(tx, await access(tx, actor, id), input)),
    funds,
    spendLimit,
    billingReport,
    billingProfile: financial((_tx, organizationId) =>
      Promise.resolve({ organizationId, sampleCheckout: !!paymentKey }),
    ),
    checkoutBook: (actor: Principal, id: OrganizationId, page: number) =>
      financial((tx, team) => payments.book(tx, team, page))(actor, id),
    checkoutAction: payments.act,
    balance,
    activity,
    timeline,
    change,
    create,
    join,
    register,
    preview,
    availability,
  }
}
