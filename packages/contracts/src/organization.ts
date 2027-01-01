import { z } from 'zod'
import { LinkDelivery } from './mail.ts'
import { OrganizationId, WorkspaceId, Identity, Site, Revision } from './access.ts'
import { Setup } from './session.ts'
import { WebsiteDomain } from './settings.ts'
import { OrgSlug, SlugWindow } from './slugs.ts'

const Name = Setup.shape.organization.unwrap()
const Access = Site.shape.accessRevision
const Person = Identity.shape.subject
const Role = z.enum(['owner', 'admin', 'member'])
const Level = z.enum(['manage', 'edit', 'read', 'customer'])
const Scope = z.enum(['all', 'customer', 'site', 'none'])
const Time = z.int().positive()
const Token = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
// Customer PDFs of an organization: 1 work list, 2 presentation, 3 report.
export const PdfStyle = z.union([z.literal(1), z.literal(2), z.literal(3)])
export type PdfStyle = z.infer<typeof PdfStyle>
export const Organization = z.strictObject({
  organizationId: OrganizationId,
  name: Name,
  accessRevision: Access,
  revision: Revision,
  role: Role,
  scope: Scope,
  level: Level,
  billing: z.boolean(),
  solo: z.boolean(),
  slug: OrgSlug.optional(),
  slugWindow: SlugWindow.optional(),
  pdfStyle: PdfStyle.optional(),
  // Read only and out of every list (closure.ts).
  archived: z.literal(true).optional(),
})
export type Organization = z.infer<typeof Organization>
export const Directory = z.strictObject({
  organizations: z.array(Organization),
  operator: z.boolean(),
  canCreate: z.boolean(),
  moduleStamp: Access.optional(),
  tools: z.array(z.enum(['visibility', 'backlinks'])).optional(),
  // Default for SEO data without a quote. true keeps the original Connect value.
  linked: z.literal([true, 'cloud']).optional(),
})
export type Directory = z.infer<typeof Directory>
export const canAdminister = (o: Organization) => o.role !== 'member'
export const canInvite = (o: Organization) =>
  canAdminister(o) || (o.level === 'manage' && o.scope !== 'none')
export const canWork = (o: Organization) =>
  canAdminister(o) || (o.level !== 'customer' && o.scope !== 'none')

const Customer = z.strictObject({ id: z.uuid().toLowerCase(), name: Name })
const OrgSite = z.strictObject({
  workspaceId: WorkspaceId,
  domain: Site.shape.domain,
  customerId: z.uuid().toLowerCase().nullable(),
})
export const OrgView = z.strictObject({
  organization: Organization,
  customers: z.array(Customer),
  sites: z.array(OrgSite),
})
export type OrgView = z.infer<typeof OrgView>
const PermissionFields = z.strictObject({
  role: z.enum(['admin', 'member']),
  level: Level,
  scope: Scope,
  targets: z.array(z.uuid().toLowerCase()).max(100),
  billing: z.boolean(),
})
export const Permission = PermissionFields.refine((p) => {
  if (p.role === 'admin')
    return p.scope === 'all' && p.level === 'manage' && p.billing && p.targets.length === 0
  if (p.scope === 'none') return p.billing && p.level === 'read' && p.targets.length === 0
  if (p.level === 'customer' && p.billing) return false
  return p.scope === 'all'
    ? p.targets.length === 0
    : p.targets.length > 0 && new Set(p.targets).size === p.targets.length
})
export type Permission = z.infer<typeof Permission>
// What a person may spend from the organization's balance per calendar month.
// The organization's own limits always apply as well.
export const Spending = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('none') }),
  z.strictObject({ mode: z.literal('limited'), maximumCents: z.int().min(1).max(2147483646) }),
  z.strictObject({ mode: z.literal('unlimited') }),
])
export type Spending = z.infer<typeof Spending>
export const Member = z.strictObject({
  id: Person,
  name: Identity.shape.name,
  email: z.email().max(254),
  role: Role,
  level: Level,
  scope: Scope,
  targets: z.array(z.uuid().toLowerCase()),
  billing: z.boolean(),
  lastActiveAt: Time.nullable(),
  spending: Spending,
  // Reservations and charges of this month.
  spentCents: z.int().min(0),
  // The reader may change this person's allowance.
  canSetSpending: z.boolean(),
})
export type Member = z.infer<typeof Member>
export const Invitation = z.strictObject({
  delivery: LinkDelivery.optional(),
  id: z.uuid().toLowerCase(),
  email: Setup.shape.email,
  permission: Permission,
  spending: Spending,
  createdAt: Time,
  expiresAt: Time,
})
// The monthly money limit of the organization for every paid purchase. It
// starts at the default of the limit definition. Owners and admins change or
// lift it (maximumCents null). usedCents counts reservations and charges of
// the current calendar month in zone. Times are UTC ms.
export const SpendLimit = z.strictObject({
  organizationId: z.uuid().toLowerCase(),
  maximumCents: z.int().min(0).max(2147483646).nullable(),
  defaultCents: z.int().min(0).max(2147483646).nullable(),
  usedCents: z.int().min(0),
  zone: z.string().max(64),
  windowStart: z.int().min(0),
  windowEnd: z.int().min(0),
  canChange: z.boolean(),
})
export type SpendLimit = z.infer<typeof SpendLimit>
export const TeamView = OrgView.extend({
  members: z.array(Member),
  invitations: z.array(Invitation),
  // Whether this installation can send mail.
  mail: z.boolean(),
})
export type TeamView = z.infer<typeof TeamView>
// The link goes to the invited person by mail and the answer does not contain
// it. Without this the inviting person passes the link on.
const InviteByMail = z.literal(true).optional()
const BudgetAmount = SpendLimit.shape.maximumCents
const BudgetKind = z.enum(['customer', 'workspace'])
const Markup = z.int().min(0).max(2147483647).nullable()
const Delegate = z.strictObject({ workspaceId: WorkspaceId, userId: Person })
export const ClientBudgets = z.strictObject({
  organizationId: OrganizationId,
  revision: Revision,
  zone: SpendLimit.shape.zone.nullable(),
  items: z.array(
    z.strictObject({
      kind: BudgetKind,
      target: z.uuid(),
      maximumCents: BudgetAmount,
      ceilingCents: BudgetAmount,
      usedCents: z.int().nonnegative().nullable(),
      reservedCents: z.int().nonnegative().nullable(),
      usageReason: z.enum(['missing_customer', 'missing_period']).nullable(),
      setBy: z.enum(['admin', 'manager']).nullable(),
      managers: z
        .strictObject({
          names: z.array(z.string()).max(5),
          count: z.int().nonnegative(),
        })
        .nullable(),
      canChange: z.boolean(),
      markupBps: Markup.optional(),
    }),
  ),
  delegates: z.array(Delegate),
})
export type ClientBudgets = z.infer<typeof ClientBudgets>
export const OrganizationChange = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('customerBudget'),
    customerId: z.uuid(),
    maximumCents: BudgetAmount,
  }),
  z.strictObject({
    action: z.literal('siteBudget'),
    workspaceId: WorkspaceId,
    maximumCents: BudgetAmount,
  }),
  z.strictObject({
    action: z.literal('budgetCeiling'),
    kind: BudgetKind,
    target: z.uuid(),
    ceilingCents: BudgetAmount,
  }),
  Delegate.extend({ action: z.literal('budgetDelegate'), enabled: z.boolean() }),
  z.strictObject({ action: z.literal('customerMarkup'), customerId: z.uuid(), markupBps: Markup }),
  z.strictObject({ action: z.literal('dailyLimit'), maximumCents: z.int().min(0).max(2147483647) }),
  // The monthly money limit of the organization. null lifts it. zone is the IANA
  // time zone of the calendar month, unchanged when left out.
  z.strictObject({
    action: z.literal('monthlyLimit'),
    maximumCents: z.int().min(0).max(2147483646).nullable(),
    zone: z
      .string()
      .regex(/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){0,2}$/)
      .max(64)
      .optional(),
  }),
  z.strictObject({ action: z.literal('rename'), name: Name }),
  z.strictObject({ action: z.literal('pdfStyle'), style: PdfStyle }),
  z.strictObject({ action: z.literal('addSite'), domain: WebsiteDomain, confirmed: z.literal(true) }),
  z.strictObject({ action: z.literal('addCustomer'), name: Name }),
  z.strictObject({
    action: z.literal('renameCustomer'),
    customerId: z.uuid().toLowerCase(),
    name: Name,
  }),
  z.strictObject({
    action: z.literal('assign'),
    workspaceId: WorkspaceId,
    customerId: z.uuid().toLowerCase().nullable(),
  }),
  // Without spending the invited person may not spend anything.
  z.strictObject({
    action: z.literal('invite'),
    email: Setup.shape.email,
    permission: Permission,
    spending: Spending.optional(),
    mail: InviteByMail,
  }),
  z.strictObject({ action: z.literal('spending'), userId: Person, spending: Spending }),
  z.strictObject({
    action: z.literal('renew'),
    invitationId: z.uuid().toLowerCase(),
    mail: InviteByMail,
  }),
  z.strictObject({ action: z.literal('revoke'), invitationId: z.uuid().toLowerCase() }),
  z.strictObject({ action: z.literal('permissions'), userId: Person, permission: Permission }),
  z.strictObject({ action: z.literal('remove'), userId: Person }),
  z.strictObject({ action: z.literal('leave') }),
  z.strictObject({ action: z.literal('transferOwner'), userId: Person, confirmed: z.literal(true) }),
])
export type OrganizationChange = z.infer<typeof OrganizationChange>
export const OrganizationCommand = z.strictObject({ revision: Revision, change: OrganizationChange })
export const OrganizationResult = z.strictObject({
  organizationId: OrganizationId,
  workspaceId: WorkspaceId.optional(),
  customerId: z.uuid().toLowerCase().optional(),
  invitation: z.strictObject({ token: Token, expiresAt: Time }).optional(),
  // Nothing was added: this website already lies in the archive or the trash.
  closed: z.literal(true).optional(),
  mailed: z.strictObject({ expiresAt: Time, delivery: LinkDelivery.optional() }).optional(),
})
export type OrganizationResult = z.infer<typeof OrganizationResult>
export const OrganizationAvailability = z.strictObject({ enabled: z.boolean() })
export const CreateOrganization = z.strictObject({ name: Name, domain: WebsiteDomain })
export const InvitationTicket = z.strictObject({ token: Token })
export const InvitationPreview = z.strictObject({
  email: Setup.shape.email,
  organization: Name,
  expiresAt: Time,
  // guest: nobody is signed in. Whether the address has an account stays private.
  mode: z.enum(['guest', 'switch', 'accept', 'member']),
  permission: PermissionFields.omit({ targets: true }),
})
export const InvitationSignup = InvitationTicket.extend({ name: Name, password: Setup.shape.password })
export const activityKinds = [
  // Something a connected program changed. target: the capability it used.
  'program',
  'dailyLimit',
  'monthlyLimit',
  'customerBudget',
  'siteBudget',
  'budgetCeiling',
  'budgetDelegate',
  'customerMarkup',
  'created',
  'rename',
  // before and after: the number of the style (PdfStyle).
  'pdfStyle',
  'addSite',
  'correctDomain',
  'addCustomer',
  'renameCustomer',
  'assign',
  'invite',
  'renew',
  'revoke',
  'join',
  'permissions',
  // before and after: none, unlimited or the monthly amount in cents.
  'spending',
  'credit',
  // The operator booked a bank transfer or decided on a refund. after: net cents.
  'payment',
  'refund',
  'refundDeclined',
  'remove',
  'leave',
  'transferOwner',
  'offerSite',
  'withdrawSite',
  'transferSite',
  'receiveSite',
  // Archive and trash. target: the domain or the name.
  'archiveSite',
  'deleteSite',
  'restoreSite',
  'purgeSite',
  'archiveCustomer',
  'deleteCustomer',
  'restoreCustomer',
  'purgeCustomer',
  'archiveOrganization',
  'deleteOrganization',
  'restoreOrganization',
  'purgeOrganization',
  'releaseReport',
  'withdrawReport',
  // A customer shared a project of a website, after: the GitHub account.
  'shareGithub',
  'removeGithub',
  // Only the operator's session sees the reason in target, others see "payer".
  // after identifies the area (market, visibility or agent).
  'operatorIssue',
] as const
export const Activity = z.strictObject({
  id: z.uuid().toLowerCase(),
  action: z.enum(activityKinds),
  at: Time,
  actor: Identity.shape.name,
  target: z.string().max(254).nullable(),
  before: z.string().max(8192).nullable(),
  after: z.string().max(8192).nullable(),
})
export const ActivityPage = z.strictObject({ events: z.array(Activity).max(100), more: z.boolean() })
export type ActivityPage = z.infer<typeof ActivityPage>
