import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { WorkspaceId, type OrganizationId } from '@crawlfoundry/contracts/access'
import { Timeline, type TimelineRequest } from '@crawlfoundry/contracts/activity'
import { Provider } from '@crawlfoundry/contracts/sources'
import {
  ActivityPage,
  ClientBudgets,
  Directory,
  Organization,
  OrgView,
  TeamView,
  InvitationPreview,
  OrganizationResult,
  SpendLimit,
  type OrganizationChange,
  type CreateOrganization,
} from '@crawlfoundry/contracts/organization'
import { ChatSettings } from '@crawlfoundry/contracts/chat'
import { Desk } from './agent-models.ts'
import { directoryRow } from './access.ts'
import { StorageError, type Tx } from './connection.ts'
import { spendCents } from './spending.ts'

async function read<S extends z.ZodType>(tx: Tx, schema: S, statement: SQL): Promise<z.output<S>> {
  const value = (await tx.execute(statement)).rows[0]?.value
  return schema.parse(value)
}
const ChatConfig = z.strictObject({
  settings: ChatSettings.omit({ revision: true }).nullable(),
  desk: Desk.nullable(),
  local: z.boolean(),
  direct: z.boolean(),
  remoteReady: z.boolean(),
  localCurrent: z.boolean(),
  eurPerUsd: z.string().nullable(),
  blocked: z.array(z.string()),
  chosen: z.array(z.string()).nullable(),
})
export function chatConfig(tx: Tx, team: OrganizationId) {
  return read(tx, ChatConfig, sql`SELECT app.chat_settings(${team}) AS value`)
}
export function saveChat(tx: Tx, org: Organization, input: ChatSettings) {
  const { revision, ...change } = input
  return read(
    tx,
    z.boolean(),
    sql`SELECT app.set_chat_settings(${org.organizationId},
    ${org.accessRevision},${revision},${JSON.stringify(change)}::jsonb) AS value`,
  )
}
export const directory = (tx: Tx) => read(tx, Directory, sql`SELECT ${directoryRow} AS value`)
export const info = (tx: Tx, id: OrganizationId) =>
  read(tx, Organization.nullable(), sql`SELECT app.org_info(${id}) AS value`)
export const view = (tx: Tx, id: OrganizationId) =>
  read(tx, OrgView, sql`SELECT app.org_view(${id}) AS value`)
export const members = (tx: Tx, id: OrganizationId) =>
  read(tx, TeamView.omit({ mail: true }), sql`SELECT app.org_team(${id}) AS value`)
export const log = (tx: Tx, id: OrganizationId, page: number) =>
  read(tx, ActivityPage, sql`SELECT app.org_history(${id},${page}) AS value`)
export const timelineStamp = (tx: Tx, id: OrganizationId) =>
  read(tx, z.string().nullable(), sql`SELECT app.org_timeline_stamp(${id}) AS value`)
export function timeline(
  tx: Tx,
  id: OrganizationId,
  { category, workspaceId, term, before }: TimelineRequest,
) {
  return read(
    tx,
    Timeline,
    sql`SELECT app.org_timeline(${id},${category},${workspaceId ?? null},${term ?? null},${before?.at ?? null},${before?.kind ?? null},${before?.id ?? null},${before?.workspaceId ?? null}) AS value`,
  )
}
export const invitation = (tx: Tx, hash: string) =>
  read(tx, InvitationPreview.nullable(), sql`SELECT app.invitation_info(${hash}) AS value`)
export const join = (tx: Tx, hash: string, signup?: { name: string; passwordHash: string }) =>
  read(
    tx,
    OrganizationResult.nullable(),
    sql`SELECT app.join_organization(${hash},${signup?.name ?? null},${signup?.passwordHash ?? null}) AS value`,
  )

const Denied = z.strictObject({ error: z.enum(['not_found', 'conflict', 'limit_reached']) })
// The domain already lies in the archive or the trash.
const Closed = z.strictObject({ error: z.literal('closed'), workspaceId: WorkspaceId })
const Result = z.union([
  Denied,
  z.strictObject({ error: z.literal('conflict'), reason: z.literal('budget_held') }),
  Closed,
  OrganizationResult.omit({ invitation: true }).extend({ expiresAt: z.int().positive().optional() }),
])
const Secrets = z.strictObject({
  customer: z.uuid(),
  domain: z.string(),
  sources: z
    .array(z.strictObject({ id: z.uuid(), provider: Provider, target: z.string(), sealed: z.string() }))
    .max(2),
})
export type CredentialsForMove = z.infer<typeof Secrets>
export const create = (tx: Tx, input: z.infer<typeof CreateOrganization>) =>
  read(tx, Result, sql`SELECT app.create_org(${input.name},${input.domain}) AS value`)
export async function creation(tx: Tx, enabled: boolean) {
  const value = await read(tx, z.boolean(), sql`SELECT app.organization_creation(${enabled}) AS value`)
  if (value !== enabled) throw new StorageError('forbidden')
  return { enabled }
}
export async function change(
  tx: Tx,
  org: Organization,
  cmd: OrganizationChange,
  ticket: string | null,
  rebind: (bundle: CredentialsForMove, destination: string) => Record<string, string>,
  fallback: string,
) {
  const { organizationId: id, accessRevision: stamp, revision } = org
  const args = sql`${id},${stamp},${revision}`
  switch (cmd.action) {
    case 'customerBudget':
    case 'siteBudget': {
      const [kind, target] =
        cmd.action === 'customerBudget' ? ['customer', cmd.customerId] : ['workspace', cmd.workspaceId]
      return read(
        tx,
        Result,
        sql`SELECT billing.client_budget(${args},${kind},${target},${cmd.maximumCents}::integer) AS value`,
      )
    }
    case 'budgetCeiling':
      return read(
        tx,
        Result,
        sql`SELECT billing.budget_ceiling_set(${args},${cmd.kind},${cmd.target},${cmd.ceilingCents}::integer) AS value`,
      )
    case 'budgetDelegate':
      return read(
        tx,
        Result,
        sql`SELECT app.budget_delegate_set(${args},${cmd.workspaceId},${cmd.userId},${cmd.enabled}) AS value`,
      )
    case 'customerMarkup':
      return read(
        tx,
        Result,
        sql`SELECT app.customer_markup(${args},${cmd.customerId},${cmd.markupBps}::integer) AS value`,
      )
    case 'dailyLimit':
      return read(tx, Result, sql`SELECT billing.daily_limit(${args},${cmd.maximumCents}) AS value`)
    case 'monthlyLimit':
      return read(
        tx,
        Result,
        sql`SELECT billing.monthly_limit(${args},${cmd.maximumCents}::integer,${cmd.zone ?? null}::text) AS value`,
      )
    case 'pdfStyle':
      return read(tx, Result, sql`SELECT app.set_pdf_style(${args},${cmd.style}::integer) AS value`)
    case 'assign': {
      const parameters = sql`${args},${cmd.workspaceId},${cmd.customerId}`
      const current = await read(
        tx,
        z.union([Denied, z.strictObject({ unchanged: z.literal(true) }), Secrets]),
        sql`SELECT app.customer_context(${parameters}) AS value`,
      )
      if ('error' in current) return current
      if ('unchanged' in current)
        return Result.parse({ organizationId: id, workspaceId: cmd.workspaceId })
      const destination = cmd.customerId?.toLowerCase() ?? fallback
      const bindings = rebind(current, destination)
      return read(
        tx,
        Result,
        sql`SELECT app.move_customer(${parameters},${destination},${JSON.stringify(bindings)}::jsonb) AS value`,
      )
    }
    case 'addSite':
    case 'addCustomer':
    case 'rename':
    case 'renameCustomer':
      return read(
        tx,
        Result,
        sql`SELECT app.organization_command(${args},${JSON.stringify(cmd)}::jsonb) AS value`,
      )
    case 'spending':
      return read(
        tx,
        Result,
        sql`SELECT app.set_spending(${args},${cmd.userId},${spendCents(cmd.spending)}::integer) AS value`,
      )
    case 'invite': {
      const { spending, ...invite } = cmd
      const input = { ...invite, spendCents: spending ? spendCents(spending) : 0 }
      return read(
        tx,
        Result,
        sql`SELECT app.membership_command(${args},${JSON.stringify(input)}::jsonb,${ticket}) AS value`,
      )
    }
    case 'leave':
    case 'permissions':
    case 'remove':
    case 'renew':
    case 'revoke':
    case 'transferOwner':
      return read(
        tx,
        Result,
        sql`SELECT app.membership_command(${args},${JSON.stringify(cmd)}::jsonb,${ticket}) AS value`,
      )
  }
}

export const budgets = (tx: Tx, id: OrganizationId) =>
  read(tx, ClientBudgets, sql`SELECT billing.budgets(${id}) AS value`)
export const spendLimit = (tx: Tx, id: string) =>
  read(tx, SpendLimit, sql`SELECT billing.spend_limit(${id}) AS value`)
