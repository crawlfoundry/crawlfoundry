import {
  GoogleReason,
  SignInReason,
  type SignInProvider,
} from '@crawlfoundry/contracts/provider-settings'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  OrgSlug,
  WorkspaceSlug,
  RenamedOrganization,
  RenamedWorkspace,
  RenameSlug,
  Resolved,
  ResolveQuery,
  WorkspaceNumbers,
} from '@crawlfoundry/contracts/addresses'
import { addresses, listScopes, type Database, type Principal, type Tx } from '@crawlfoundry/database'
import { Fault, workspaceCommand, workspaceQuery } from './access.ts'

// Readable addresses select. Every resolved identifier is authorized again by the
// owning helpers, and unknown, foreign and deleted targets all answer not_found.
function session(actor: Principal) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
}

export function workspaceNumbers(db: Database, actor: Principal, id: WorkspaceId) {
  session(actor)
  return workspaceQuery(db, actor, WorkspaceId.parse(id), WorkspaceNumbers, (tx, s) =>
    addresses.numbers(tx, s),
  )
}

// Per process and caller: 120 lookups a minute are far above what one browser
// needs, because the session payload already carries every current slug.
const windows = new Map<string, { until: number; used: number }>()
function admit(key: string, now = Date.now()) {
  if (windows.size > 10000)
    for (const [name, entry] of windows) if (entry.until <= now) windows.delete(name)
  const entry = windows.get(key)
  if (!entry || entry.until <= now) {
    windows.set(key, { until: now + 60_000, used: 1 })
    return
  }
  if (entry.used >= 120)
    throw new Fault('rate_limited', { retryAfter: Math.max(1, Math.ceil((entry.until - now) / 1000)) })
  entry.used += 1
}

export async function resolveAddress(db: Database, actor: Principal, query: ResolveQuery) {
  session(actor)
  if (actor.kind === 'session') admit(actor.subject)
  const request = ResolveQuery.parse(query)
  const value = await db.read(actor, (tx) => addresses.resolve(tx, request))
  if (!value) throw new Fault('not_found')
  return Resolved.parse(value)
}

export async function renameOrganization(
  db: Database,
  actor: Principal,
  organization: OrganizationId,
  input: RenameSlug,
) {
  session(actor)
  const team = OrganizationId.parse(organization)
  const { slug } = RenameSlug.parse(input)
  return db.write(actor, async (tx) => {
    const result = await addresses.renameOrganization(tx, team, slug)
    if (result !== 'ok') throw new Fault(result)
    const slugWindow = (await addresses.slugs(tx)).organizationWindows[team]
    return RenamedOrganization.parse({ organizationId: team, slug, slugWindow })
  })
}

export function renameWorkspace(db: Database, actor: Principal, id: WorkspaceId, input: RenameSlug) {
  session(actor)
  const { slug } = RenameSlug.parse(input)
  return workspaceCommand(db, actor, WorkspaceId.parse(id), async (tx, s) => {
    const result = await addresses.renameWorkspace(tx, s, slug)
    if (result !== 'ok') throw new Fault(result)
    const slugWindow = (await addresses.slugs(tx)).siteWindows[s.site]
    return RenamedWorkspace.parse({ workspaceId: s.site, slug, slugWindow })
  })
}

// The single place where servers build links into the app for e-mails, exports and
// MCP. Paths stay identical on every domain, so a later custom domain only changes
// the origin chosen here.
export function appUrl(origin: string, path: string) {
  if (!path.startsWith('/') || path.startsWith('//') || path.startsWith('/\\'))
    throw new Fault('internal_error')
  return new URL(path, origin).href
}
export const appPaths = {
  dashboard: () => '/',
  chatgptReturn: (result: string) => '/?chatgpt=' + encodeURIComponent(result),
  chatgptCallback: () => '/auth/callback',
  publicReport: (id: string, token: string) => '/r/' + id + '#' + token,
  mailStop: (token: string) => '/v1/mail/unsubscribe/' + token,
  reportAnswer: (proof: string) => '/v1/mail/reports#' + proof,
  handover: (code: string, receipt?: string) => '/#handover=' + code + (receipt ? '.' + receipt : ''),
  invitation: (token: string, receipt?: string) => '/invite#' + token + (receipt ? '.' + receipt : ''),
  // The window in which the operator sets GitHub up.
  operatorGithub: () => '/admin/providers/github',
  // A customer shares a GitHub project. The secret stays behind the #.
  githubInvite: (secret?: string) => '/github/share' + (secret ? '#' + secret : ''),
  consent: (request: string) => '/oauth/consent#' + request,
  workspace: (org: string, ws: string, rest = '') => '/o/' + org + '/w/' + ws + rest,
  organization: (org: string, rest = '') => '/o/' + org + rest,
  funds: (org: string) => '/o/' + org + '/funds',
  payment: (org: string, id: string, left?: 'test' | 'live') => {
    // The test page cannot move money. Leaving a live page proves nothing.
    const query = new URLSearchParams({ payment: left === 'test' ? 'cancelled' : id })
    if (left === 'test') query.set('checkout', id)
    if (left === 'live') query.set('left', '1')
    return appPaths.funds(org) + '?' + query.toString()
  },
  job: (org: string, job: number) => '/o/' + org + '/jobs/' + job,
  run: (org: string, ws: string, run: number) => '/o/' + org + '/w/' + ws + '/audit/runs/' + run,
}

// Views of one website, appended to appPaths.workspace. The browser reads the same
// paths in apps/web/src/paths.ts.
export const sitePaths = {
  dashboard: '',
  actions: '/actions',
  impact: '/actions/impact',
  changeReports: '/actions/reports',
  agentRuns: '/actions/runs',
  agents: '/actions/agents',
  task: (number: number) => '/actions/packages/' + number,
  keywords: '/keywords/library',
  // The query name stands in apps/web/src/path-words.ts.
  keywordList: (name: string) => '/keywords/library?keywordlist=' + encodeURIComponent(name),
  keyword: (phrase: string) => '/keywords/k/' + encodeURIComponent(phrase),
  knowledge: '/knowledge',
  content: '/content',
  comparisons: '/content/comparisons',
  comparison: (number: number) => '/content/comparisons/' + number,
  speed: '/audit/performance',
  index: '/audit/index',
  connections: '/settings/connections',
  // A program asks a person before it buys.
  approval: (number: number) => '/approvals/' + number,
  audit: '/audit',
  // One run, or the newest one, with a view and what is opened in it.
  auditRun: (number: number | null, ...view: string[]) =>
    ['/audit', ...(number ? ['runs', number] : []), ...view].join('/'),
  auditPage: (number: number | null, page: string) => sitePaths.auditRun(number, 'page', '~' + page),
  auditCompare: (before: number | null, after: number | null) =>
    before && after ? `/audit/compare/${before}...${after}` : '/audit/compare',
  search: '/overview/search',
  visitors: '/overview/visitors',
  visitorGoals: '/overview/goals',
  research: '/keywords',
  researchRun: (number: number) => '/keywords/r/' + number,
  trends: '/keywords/trends',
  domain: '/domain',
  domainChecks: '/domain/checks',
  domainTab: (tab: 'opportunities' | 'rankings' | 'market' | 'history') => '/domain/' + tab,
  competitors: '/competitors',
  studies: '/competitors/studies',
  study: (number?: number) => sitePaths.studies + (number === undefined ? '' : '/' + number),
  duel: (a: string, b: string) =>
    '/competitors/duel/' + encodeURIComponent(a) + '/' + encodeURIComponent(b),
  backlinks: '/backlinks',
  reports: '/reports',
  report: (number: number) => '/reports/' + number,
  rankings: '/rankings',
  local: '/local',
  localMaps: '/local/maps',
  localProfiles: '/local/profiles',
  aiPrompts: '/ai/prompts',
  aiTracking: '/ai/tracking',
  aiCitations: '/ai/citations',
  runs: '/jobs',
  schedules: '/jobs/schedules',
}

const teamPages = new Set(
  'clients activity team funds invoices reports settings trash jobs schedules checks'.split(' '),
)
const sitePages = new Set(
  (
    'overview audit actions keywords rankings local backlinks knowledge content reports approvals ' +
    'domain competitors ai chat trash settings'
  ).split(' '),
)

// Only page paths from StartPayment or PaymentStatus. A linked installation
// resolves its own slugs and checks membership when the page opens.
export async function paymentReturnPath(
  tx: Tx,
  team: OrganizationId,
  path: string | null,
  linked: boolean,
) {
  if (!path) return null
  if (['/', '/jobs', '/jobs/schedules', '/services'].includes(path)) return path
  if (linked && path === '/admin/connect') return path
  const [, root, org, area, ws, ...parts] = path.split('/')
  if (root !== 'o' || !org || !OrgSlug.safeParse(org).success) return null
  if (area !== 'w') {
    if (area && !teamPages.has(area)) return null
    if (linked) return path
    const resolved = await addresses.resolve(tx, { org })
    if (resolved?.organizationId !== team) return null
    return appPaths.organization(resolved.org, path.slice(appPaths.organization(org).length))
  }
  if (!ws || !WorkspaceSlug.safeParse(ws).success) return null
  const [section] = parts
  if (section && !sitePages.has(section)) return null
  if (linked) return path
  const resolved = await addresses.resolve(tx, { org, ws })
  if (resolved?.organizationId !== team || !resolved.ws) return null
  return appPaths.workspace(resolved.org, resolved.ws, path.slice(appPaths.workspace(org, ws).length))
}

// Readable address of an authorized workspace, or the dashboard when it is not visible.
async function pathNames(db: Database, actor: Principal, id: WorkspaceId) {
  const target = WorkspaceId.parse(id)
  return db.read(actor, async (tx) => {
    const [scope] = await listScopes(tx, target)
    const slugs = await addresses.slugs(tx)
    return { org: scope && slugs.organizations[scope.org], ws: slugs.sites[target] }
  })
}
export function signInReturn(path: string, kind: SignInProvider, status: string, reason?: unknown) {
  const params = new URLSearchParams({ [kind]: status })
  const known = (kind === 'google' ? GoogleReason : SignInReason).safeParse(reason)
  if (kind === 'google' && status === 'partial' && (reason === 'gsc' || reason === 'ga4'))
    params.set('missing', reason)
  if (status === 'failed' && known.success) params.set('reason', known.data)
  return path + '?' + params.toString()
}

export async function workspacePath(db: Database, actor: Principal, id: WorkspaceId, rest = '') {
  const { org, ws } = await pathNames(db, actor, id)
  return org && ws ? appPaths.workspace(org, ws, rest) : appPaths.dashboard()
}
// The organization of an authorized workspace.
export async function organizationPath(db: Database, actor: Principal, id: WorkspaceId, rest = '') {
  const { org } = await pathNames(db, actor, id)
  return org ? appPaths.organization(org, rest) : appPaths.dashboard()
}
