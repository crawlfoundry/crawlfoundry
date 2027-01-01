import { z } from 'zod'
import { Cents, OrganizationId, WorkspaceId } from '../access.ts'
import { ErrorCode } from '../errors.ts'
import { OAuthClientName, OAuthRequestToken } from '../oauth.ts'
import { Budget, ConfirmBudget } from './budgets.ts'
import { AgentArea, AgentRight, ConnectionId } from './common.ts'

export { ConnectionId }
export const SiteSelection = z.enum(['selected', 'allCurrent', 'allIncludingFuture'])
export type SiteSelection = z.infer<typeof SiteSelection>
export const ConnectionRights = z
  .partialRecord(AgentArea, z.array(AgentRight).min(1).max(AgentRight.options.length))
  .refine((all) => Object.keys(all).length > 0)
  .refine((all) =>
    Object.values(all).every(
      (rights) => rights.includes('read') && new Set(rights).size === rights.length,
    ),
  )
export type ConnectionRights = z.infer<typeof ConnectionRights>
export const ConnectionPreset = z.enum(['view', 'work', 'buy', 'custom'])
export type ConnectionPreset = z.infer<typeof ConnectionPreset>

// Members, rights and balances stay with people, so a connection only reads team.
const readOnly: ReadonlySet<AgentArea> = new Set(['team'])
const buying: ReadonlySet<AgentArea> = new Set([
  'keywords',
  'research',
  'domains',
  'competitors',
  'backlinks',
  'rankings',
  'local',
  'ai_visibility',
  'audit',
  'content',
  'knowledge',
  'actions',
  'automation',
])
export function presetRights(preset: Exclude<ConnectionPreset, 'custom'>): ConnectionRights {
  return Object.fromEntries(
    AgentArea.options.map((area): [AgentArea, AgentRight[]] => {
      const rights: AgentRight[] = ['read']
      if (preset !== 'view' && !readOnly.has(area)) rights.push('write', 'delete', 'run')
      if (preset === 'buy' && buying.has(area)) rights.push('buy')
      return [area, rights]
    }),
  )
}
const signature = (rights: ConnectionRights) =>
  AgentArea.options.map((area) => [...(rights[area] ?? [])].sort().join()).join(';')
// The name of a choice follows from its rights, so it can never promise others.
export function presetOf(rights: ConnectionRights): ConnectionPreset {
  const same = (['view', 'work', 'buy'] as const).find(
    (preset) => signature(presetRights(preset)) === signature(rights),
  )
  return same ?? 'custom'
}

export const ConnectionLabel = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\p{Cc}\p{Cs}]+$/u)
export const connectionSiteLimit = 1000
const Sites = z
  .array(WorkspaceId)
  .min(1)
  .max(connectionSiteLimit)
  .refine((ids) => new Set(ids).size === ids.length)
const Customers = z
  .array(z.uuid())
  .min(1)
  .max(connectionSiteLimit)
  .refine((ids) => new Set(ids).size === ids.length)
const selectionFields = {
  selection: SiteSelection.optional(),
  sites: Sites.optional(),
  customers: Customers.optional(),
  excludedSites: Sites.optional(),
  excludedCustomers: Customers.optional(),
}
function validSelection(input: z.infer<z.ZodObject<typeof selectionFields>>) {
  const { selection, sites, customers, excludedSites, excludedCustomers } = input
  if (!selection) return !!sites && !customers && !excludedSites && !excludedCustomers
  if (selection === 'selected') return !!(sites || customers) && !excludedCustomers
  return !sites && !customers
}
// Programs that this app knows by name. A hosted one is known by the address it returns
// to, which nobody else can answer at. One on the computer of the person returns to
// that computer, so there its name stays a claim.
export const ProgramId = z.enum([
  'claude',
  'claude_code',
  'chatgpt',
  'codex',
  'grok_build',
  'antigravity',
  'gemini_cli',
])
export type ProgramId = z.infer<typeof ProgramId>
const hosted: readonly (readonly [ProgramId, string, RegExp])[] = [
  ['claude', 'https://claude.ai', /^\/api\/mcp\/auth_callback$/],
  ['chatgpt', 'https://chatgpt.com', /^\/connector(?:_platform_oauth_redirect$|\/oauth\/)/],
  ['grok_build', 'https://www.cursor.com', /^\/agents\/mcp\/oauth\/callback$/],
  ['antigravity', 'https://antigravity.google', /^\/oauth-callback$/],
]
const claimed: readonly (readonly [ProgramId, RegExp])[] = [
  ['claude_code', /claude code/i],
  ['codex', /codex/i],
  ['grok_build', /grok build|cursor/i],
  ['antigravity', /antigravity/i],
  ['gemini_cli', /gemini/i],
]
export type Program = {
  id: ProgramId | null
  place: 'known' | 'computer' | 'foreign'
  // Where the person ends up after the answer.
  host: string
}
export function programOf(name: string, redirect: string): Program {
  const url = new URL(redirect)
  if (url.protocol === 'https:') {
    const id = hosted.find(([, origin, path]) => origin === url.origin && path.test(url.pathname))?.[0]
    return { id: id ?? null, place: id ? 'known' : 'foreign', host: url.host }
  }
  // A loopback address or the own scheme of an installed program. What follows such a scheme is
  // chosen freely and may look like a website, so only the scheme is shown.
  const id = claimed.find(([, pattern]) => pattern.test(name))?.[0]
  return { id: id ?? null, place: 'computer', host: url.protocol === 'http:' ? url.host : url.protocol }
}

// The program behind a sign-in, as it registered itself.
export const ConnectionClient = z.strictObject({
  name: OAuthClientName,
  redirects: z.array(z.string().min(1).max(512)).min(1).max(10),
  // It collected its token after the approval.
  ready: z.boolean(),
})
export type ConnectionClient = z.infer<typeof ConnectionClient>
export const Connection = z.strictObject({
  id: ConnectionId,
  // Counts within the organization and stands in the address of its page.
  number: z.int().positive(),
  // Null: a key instead of a sign-in.
  client: ConnectionClient.nullable(),
  kind: z.enum(['mcp', 'api']),
  label: ConnectionLabel,
  preset: ConnectionPreset,
  organizationId: OrganizationId,
  customerId: z.uuid().nullable(),
  selection: SiteSelection.optional(),
  customers: z.array(z.uuid()).optional(),
  excludedSites: z.array(WorkspaceId).optional(),
  excludedCustomers: z.array(z.uuid()).optional(),
  budgetCoversAll: z.boolean().nullable().optional(),
  sites: z.array(
    z.strictObject({ id: WorkspaceId, domain: z.string().max(253), customerId: z.uuid().optional() }),
  ),
  rights: ConnectionRights,
  createdAt: z.int(),
  createdBy: z.string().max(200).nullable(),
  // Null: until somebody ends it.
  expiresAt: z.int().nullable(),
  lastUsed: z.int().nullable(),
})
export type Connection = z.infer<typeof Connection>
// What the list says about the money of a connection. Left out without budget and question.
export const ConnectionSpending = z.strictObject({
  connectionId: ConnectionId,
  budget: Budget.pick({ perPeriodCents: true })
    .extend({ state: Budget.shape.state.exclude(['ended']), usedCents: Cents })
    .nullable(),
  // Purchases that wait for a person.
  waiting: z.int().min(0),
})
export type ConnectionSpending = z.infer<typeof ConnectionSpending>
const Reach = z.strictObject({
  connectionId: ConnectionId,
  reason: z.enum(['everywhere', 'customer', 'site']),
})
export const ConnectionList = z.strictObject({
  organizationId: OrganizationId,
  canChange: z.boolean(),
  connections: z.array(Connection),
  spending: z.array(ConnectionSpending),
  customers: z.array(
    z.strictObject({
      customerId: z.uuid(),
      name: z.string().max(200).nullable(),
      access: z.array(Reach.extend({ partial: z.boolean() })),
      sites: z.array(
        z.strictObject({
          id: WorkspaceId,
          domain: z.string().max(253),
          displayName: z.string().max(100).nullable(),
          access: z.array(Reach),
        }),
      ),
    }),
  ),
})
export type ConnectionList = z.infer<typeof ConnectionList>

// What an owner can connect: customers and their websites.
export const ConnectionTarget = z.strictObject({
  organizationId: OrganizationId,
  name: z.string().max(200),
  customers: z.array(
    z.strictObject({
      customerId: z.uuid(),
      // Null: websites that belong to no client yet.
      name: z.string().max(200).nullable(),
      sites: z.array(
        z.strictObject({
          id: WorkspaceId,
          domain: z.string().max(253),
          displayName: z.string().max(100).nullable(),
        }),
      ),
    }),
  ),
})
export type ConnectionTarget = z.infer<typeof ConnectionTarget>
export const ConnectionTargets = z.strictObject({
  // Where programs reach this installation: /mcp for all clients, /mcp/<customer> for one.
  address: z.url().max(512),
  organizations: z.array(ConnectionTarget),
})
export type ConnectionTargets = z.infer<typeof ConnectionTargets>

export const ConnectionScope = z
  .strictObject({
    label: ConnectionLabel,
    // The original form sends one customer and its websites without a selection.
    customerId: z.uuid().optional(),
    ...selectionFields,
    rights: ConnectionRights,
  })
  .refine((input) => !!input.customerId !== !!input.selection && validSelection(input))
export type ConnectionScope = z.infer<typeof ConnectionScope>
export const CreateConnection = ConnectionScope.safeExtend({
  kind: z.enum(['mcp', 'api']),
  lifetimeDays: z.union([z.literal(30), z.literal(90), z.literal(365)]).nullable(),
  requestId: z.uuid(),
  // Without one a person answers every purchase.
  budget: ConfirmBudget.optional(),
})
export type CreateConnection = z.infer<typeof CreateConnection>
// The answer of an owner to a program that signs in with the scope mcp. An
// address /mcp/<customer> fixes the customer.
export const ConnectRequest = z.strictObject({
  clientName: OAuthClientName,
  redirectUri: z.string().min(1).max(512),
  resource: z.url().max(512),
  customerId: z.uuid().nullable(),
  expiresAt: z.int().positive(),
  organizations: z.array(ConnectionTarget),
  // Why no website can be connected. Null: at least one can.
  missing: z.enum(['owner', 'site', 'customer']).nullable(),
  // Whom to ask without the right to connect. Without names for clients.
  helpers: z.array(
    z.strictObject({ name: z.string().max(200), owners: z.array(z.string().max(200)).max(20) }),
  ),
})
export type ConnectRequest = z.infer<typeof ConnectRequest>
export const ApproveConnection = ConnectionScope.safeExtend({
  request: OAuthRequestToken,
  organizationId: OrganizationId,
  lifetimeDays: z.union([z.literal(30), z.literal(90), z.literal(365)]).nullable(),
  confirmed: z.literal(true),
  budget: ConfirmBudget.optional(),
})
export type ApproveConnection = z.infer<typeof ApproveConnection>
// The token appears once and is never stored.
export const CreatedConnection = z.strictObject({
  connection: Connection,
  token: z.string().regex(/^cfk_[0-9a-f]{64}$/),
  resource: z.url(),
})
export type CreatedConnection = z.infer<typeof CreatedConnection>
export const ChangeConnection = z
  .strictObject({
    label: ConnectionLabel.optional(),
    ...selectionFields,
    removeSites: Sites.optional(),
    removeCustomers: Customers.optional(),
    restoreSites: Sites.optional(),
    restoreCustomers: Customers.optional(),
    rights: ConnectionRights.optional(),
  })
  .refine((input) => {
    const remove = input.removeSites || input.removeCustomers
    const restore = input.restoreSites || input.restoreCustomers
    if (input.selection || input.sites) return !remove && !restore && validSelection(input)
    return !input.customers && !input.excludedSites && !input.excludedCustomers && !(remove && restore)
  })
  .refine((change) => Object.values(change).some((value) => value !== undefined))
export type ChangeConnection = z.infer<typeof ChangeConnection>
export const EndedConnection = z.strictObject({ id: ConnectionId, ended: z.literal(true) })

// The record of calls: who, where, what and how it ended. Never inputs or answers.
export const callRetentionDays = 90
const CallTitle = z.strictObject({ de: z.string().max(120), en: z.string().max(120) })
export const ConnectionCall = z.strictObject({
  at: z.int(),
  siteId: WorkspaceId.nullable(),
  area: AgentArea,
  right: AgentRight,
  capability: z.string().max(80),
  // Null: a capability that this version no longer has.
  title: CallTitle.nullable(),
  outcome: z.union([z.literal('ok'), ErrorCode]),
  milliseconds: z.int().min(0),
  requestId: z.uuid(),
})
export type ConnectionCall = z.infer<typeof ConnectionCall>
export const ConnectionActivity = z.strictObject({
  id: ConnectionId,
  events: z
    .array(
      z.strictObject({
        at: z.int(),
        event: z.enum(['grant_created', 'grant_changed', 'grant_revoked']),
      }),
    )
    .max(200),
  // Every change on its own, the newest first.
  changes: z.array(ConnectionCall).max(200),
  // Reading as a number per day.
  reads: z.array(z.strictObject({ day: z.iso.date(), count: z.int().min(1) })).max(91),
})
export type ConnectionActivity = z.infer<typeof ConnectionActivity>
