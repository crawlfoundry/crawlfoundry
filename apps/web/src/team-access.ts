import {
  canAdminister,
  canInvite,
  Permission,
  type Member,
  type Organization,
  type TeamView,
} from '@crawlfoundry/contracts/organization'
import type { AccessRequest } from '@crawlfoundry/contracts/access-requests'
import type { Translate } from './messages.ts'

export type Access = Pick<Member, 'role' | 'level' | 'scope' | 'targets' | 'billing'>
type Scope = Permission['scope']
const role = { owner: 'tmOwner', admin: 'tmAdmin' } as const
export const levelLabel = {
  manage: 'tmManage',
  edit: 'tmEdit',
  read: 'tmRead',
  customer: 'tmCustomer',
} as const
export function roleLabel(
  access: Pick<Access, 'role' | 'scope' | 'level'> & Partial<Access>,
  t: Translate,
) {
  if (access.role !== 'member') return t(role[access.role])
  return t(access.scope === 'none' ? 'tmNone' : levelLabel[access.level])
}
export const administrator: Permission = {
  role: 'admin',
  scope: 'all',
  level: 'manage',
  billing: true,
  targets: [],
}

export function scopes(view: TeamView) {
  const { organization, customers, sites } = view
  const options: Scope[] = []
  if (!canInvite(organization)) return options
  const admin = canAdminister(organization)
  if (sites.length) options.push('site')
  if (customers.length && (admin || organization.scope !== 'site')) options.push('customer')
  if (admin || organization.scope === 'all') options.push('all')
  if (admin) options.push('none')
  return options
}

export function choices(view: TeamView, scope: Scope) {
  if (scope === 'site') return view.sites.map((s) => ({ id: String(s.workspaceId), name: s.domain }))
  return scope === 'customer' ? view.customers : []
}

export function websiteCount(view: TeamView, access: Access) {
  if (access.scope === 'none') return 0
  if (access.role !== 'member' || access.scope === 'all' || !canAdminister(view.organization))
    return view.sites.length
  const targets = new Set(access.targets)
  // An older customer assignment may have no named entry in the directory.
  if (
    access.scope === 'customer' &&
    view.customers.filter((c) => targets.has(c.id)).length !== targets.size
  )
    return null
  return view.sites.filter((site) =>
    access.scope === 'site'
      ? targets.has(site.workspaceId)
      : site.customerId && targets.has(site.customerId),
  ).length
}

type AssignmentSite = Pick<TeamView['sites'][number], 'domain' | 'customerId'> & { workspaceId: string }

export function assignmentPreview(
  team: TeamView,
  organization: Organization,
  current: AssignmentSite,
  next: string | null,
  actor: string,
) {
  const org = team.organization
  const customers = new Set(team.customers.map((item) => item.id))
  const site = team.sites.find((row) => row.workspaceId === current.workspaceId)
  if (
    !canAdminister(organization) ||
    !canAdminister(org) ||
    org.organizationId !== organization.organizationId ||
    org.role !== organization.role ||
    org.revision !== organization.revision ||
    org.accessRevision !== organization.accessRevision ||
    !team.members.some((item) => item.id === actor && item.role === org.role) ||
    !site ||
    site.domain !== current.domain ||
    site.customerId !== current.customerId ||
    (current.customerId !== null && !customers.has(current.customerId)) ||
    (next !== null && !customers.has(next))
  )
    return null

  const result = {
    gained: [] as Member[],
    lost: [] as Member[],
    retained: [] as Member[],
    recipients: [] as Member[],
    formerRecipients: [] as Member[],
    uncertain: [] as Member[],
  }
  for (const member of team.members) {
    const { role, scope, targets, level } = member
    const direct =
      role !== 'member' || scope === 'all' || (scope === 'site' && targets.includes(site.workspaceId))
    const assigned = (id: string | null) =>
      direct || (scope === 'customer' && id !== null && targets.includes(id))
    const before = assigned(site.customerId)
    const after = assigned(next)
    if (role === 'member' && level === 'customer') {
      // The assignment controls eligibility for future shares. All current
      // report releases are withdrawn, including for direct assignments.
      if (after && !member.billing) result.recipients.push(member)
      else if (before && !member.billing) result.formerRecipients.push(member)
      continue
    }
    // The directory masks older, unnamed customer IDs as null. We cannot
    // distinguish such an assignment from an unassigned site here.
    if (
      !direct &&
      scope === 'customer' &&
      !site.customerId &&
      targets.some((id) => !customers.has(id))
    ) {
      result.uncertain.push(member)
      continue
    }
    if (after) result[before ? 'retained' : 'gained'].push(member)
    else if (before) result.lost.push(member)
  }
  return result
}

export function forScope(scope: Scope, previous?: Permission): Permission {
  const level = scope === 'none' || previous?.scope === 'none' ? 'read' : (previous?.level ?? 'read')
  return {
    role: 'member',
    scope,
    level,
    targets: [],
    billing: scope === 'none' || (previous?.scope !== 'none' && !!previous?.billing),
  }
}

export function forLevel(previous: Permission, level: Permission['level']): Permission {
  return { ...previous, level, billing: level !== 'customer' && previous.billing }
}

// The server supplies only assignable customers and websites. A selection from an older
// directory must not be submitted after a scope change.
export function assignable(view: TeamView, permission: Permission) {
  if (!Permission.safeParse(permission).success || !scopes(view).includes(permission.scope)) return false
  // Only the owner decides who is an admin.
  if (permission.role === 'admin' && view.organization.role !== 'owner') return false
  if (
    !canAdminister(view.organization) &&
    (permission.role !== 'member' || permission.billing || permission.level === 'manage')
  )
    return false
  const allowed = new Set(choices(view, permission.scope).map((item) => item.id))
  return permission.targets.every((id) => allowed.has(id))
}

// Admins never change or remove each other. Only the owner does that, so
// nobody can push the others out. The server enforces the same rule.
export function editable(view: TeamView, self: string, member: Member) {
  return (
    canAdminister(view.organization) &&
    member.id !== self &&
    member.role !== 'owner' &&
    (member.role !== 'admin' || view.organization.role === 'owner')
  )
}

export function transferable(view: TeamView, self: string, member: Member) {
  return view.organization.role === 'owner' && member.role === 'admin' && member.id !== self
}

export function memberPermission(member: Member): Permission {
  if (member.role === 'admin') return administrator
  const { level, scope, billing, targets } = member
  return { role: 'member', level, scope, billing, targets }
}

const rank: Record<Permission['level'], number> = { customer: 0, read: 1, edit: 2, manage: 3 }
type Request = Pick<AccessRequest, 'target' | 'level' | 'current'>

// Whether the member's access already reaches the requested website or client.
function covers(view: TeamView, { current, target }: Request) {
  if (current.scope === 'all') return true
  if (target.kind === 'all' || current.scope === 'none') return false
  if (target.kind === 'customer')
    return current.scope === 'customer' && current.targets.includes(target.customerId)
  if (current.scope === 'site') return current.targets.includes(target.workspaceId)
  const site = view.sites.find((s) => s.workspaceId === target.workspaceId)
  return !!site?.customerId && current.targets.includes(site.customerId)
}

// The access an approval proposes: the member keeps everything they have and
// gains the requested website or client at least at the requested level. An
// admin may change scope and level afterwards. Manage keeps the scope kind so
// the result stays within what it may grant.
export function approvalPlan(view: TeamView, request: Request): Permission {
  const { current, target } = request
  const level = rank[request.level] > rank[current.level] ? request.level : current.level
  const billing = current.billing && level !== 'customer'
  const keep = { role: 'member' as const, billing, level }
  if (current.scope === 'none') {
    const scope = target.kind === 'site' ? 'site' : target.kind
    const targets =
      target.kind === 'site'
        ? [target.workspaceId]
        : target.kind === 'customer'
          ? [target.customerId]
          : []
    return {
      ...keep,
      scope,
      level: request.level,
      billing: billing && request.level !== 'customer',
      targets,
    }
  }
  if (covers(view, request)) return { ...keep, scope: current.scope, targets: current.targets }
  if (target.kind === 'all') return { ...keep, scope: 'all', targets: [] }
  const union = (ids: string[]) => [...new Set([...current.targets, ...ids])]
  if (target.kind === 'customer') {
    if (current.scope === 'customer')
      return { ...keep, scope: 'customer', targets: union([target.customerId]) }
    const sites = view.sites.filter((s) => s.customerId === target.customerId).map((s) => s.workspaceId)
    return { ...keep, scope: 'site', targets: union(sites) }
  }
  if (current.scope === 'site') return { ...keep, scope: 'site', targets: union([target.workspaceId]) }
  // A member by client asks for one more website. Manage adds its client,
  // an admin may narrow that to the single website.
  const site = view.sites.find((s) => s.workspaceId === target.workspaceId)
  return site?.customerId
    ? { ...keep, scope: 'customer', targets: union([site.customerId]) }
    : {
        ...keep,
        scope: 'site',
        targets: [
          ...view.sites
            .filter((s) => s.customerId && current.targets.includes(s.customerId))
            .map((s) => s.workspaceId),
          target.workspaceId,
        ],
      }
}

// Manage may only extend a member's access through a request. The server
// enforces the same rule.
export function extendsOnly(current: Request['current'], next: Permission) {
  return (
    next.role === 'member' &&
    next.scope === current.scope &&
    next.billing === current.billing &&
    rank[next.level] >= rank[current.level] &&
    current.targets.every((id) => next.targets.includes(id))
  )
}

// One choice instead of role and level: what the person is for.
export const accessKinds = ['read', 'edit', 'manage', 'customer', 'none', 'admin'] as const
export type AccessKind = (typeof accessKinds)[number]
export function accessKind({ role, scope, level }: Access): AccessKind {
  if (role !== 'member') return 'admin'
  return scope === 'none' ? 'none' : level
}
export function forKind(view: TeamView, value: Permission, kind: AccessKind): Permission {
  if (kind === 'admin') return administrator
  if (kind === 'none') return forScope('none')
  const websites = value.role === 'member' && value.scope !== 'none'
  return forLevel(websites ? value : forScope(scopes(view)[0] ?? 'site'), kind)
}
// The kinds the reader may grant here.
export function grantableKinds(view: TeamView, memberOnly = false) {
  const { organization } = view
  const admin = canAdminister(organization)
  return accessKinds.filter((kind) =>
    kind === 'admin'
      ? organization.role === 'owner' && !memberOnly
      : kind === 'manage' || kind === 'none'
        ? admin
        : true,
  )
}

export function samePermission(a: Permission, b: Permission) {
  return (
    a.role === b.role &&
    a.scope === b.scope &&
    a.level === b.level &&
    a.billing === b.billing &&
    a.targets.length === b.targets.length &&
    b.targets.every((id) => a.targets.includes(id))
  )
}
