// The browser's only address module (ADR 0010). It translates the app's internal view
// state (route plus search) into readable paths and back. Addresses only select:
// every identifier resolved here is authorized again by the server.
import { defaultParseSearch } from '@tanstack/react-router'
import { routes, searchSchema, type Route, type Search } from './context.ts'

export type NumberKind = 'run' | 'document' | 'package'
export type Need =
  | { kind: 'numbers'; workspaceId: string }
  | { kind: 'operation'; operationId: string }
  | { kind: 'job'; organizationId: string; number: number }
  | { kind: 'slug'; org: string; ws?: string }

// Session data and loaded number tables. undefined means not loaded yet, null means
// loaded without a match. Unknown and foreign targets look the same.
export interface AddressBook {
  directory: boolean
  orgSlug(id: string): string | undefined
  orgId(slug: string): string | undefined
  site(id: string): { slug: string; org: string } | undefined
  siteId(org: string, slug: string): string | undefined
  number(kind: NumberKind, workspaceId: string, id: string): number | null | undefined
  object(kind: NumberKind, workspaceId: string, n: number): string | null | undefined
  job(operationId: string): { org: string; number: number } | null | undefined
  operation(organizationId: string, n: number): { id: string; workspaceId: string } | null | undefined
  moved(org: string, ws?: string): { org: string; ws?: string } | null | undefined
}

// Every address template of the app. tests/fast/addresses.test.ts checks this table.
export const pathTable = [
  '/',
  '/services',
  '/jobs',
  '/jobs/schedules',
  '/new',
  '/account',
  '/account/$section',
  '/admin',
  '/admin/$section',
  '/admin/users/$user',
  // Former address of the admin area. It still opens and is rewritten to /admin.
  '/operator',
  '/operator/$section',
  '/invite',
  '/reset',
  '/email',
  '/oauth/consent',
  '/connect/$request',
  '/tools',
  '/tools/$tool',
  '/o/$org',
  '/o/$org/clients',
  '/o/$org/activity',
  '/o/$org/team',
  '/o/$org/funds',
  '/o/$org/reports',
  '/o/$org/settings',
  '/o/$org/settings/$section',
  '/o/$org/jobs',
  '/o/$org/jobs/$n',
  '/o/$org/schedules',
  '/o/$org/checks/$n',
  '/o/$org/w/$ws',
  '/o/$org/w/$ws/overview/$tab',
  '/o/$org/w/$ws/audit',
  '/o/$org/w/$ws/audit/$view',
  '/o/$org/w/$ws/audit/findings/$rule',
  '/o/$org/w/$ws/audit/page/$page',
  '/o/$org/w/$ws/audit/runs/$n',
  '/o/$org/w/$ws/audit/runs/$n/$view',
  '/o/$org/w/$ws/audit/runs/$n/findings/$rule',
  '/o/$org/w/$ws/audit/runs/$n/page/$page',
  '/o/$org/w/$ws/audit/compare/$compare',
  '/o/$org/w/$ws/actions',
  '/o/$org/w/$ws/actions/$view',
  '/o/$org/w/$ws/actions/packages/$n',
  '/o/$org/w/$ws/keywords',
  '/o/$org/w/$ws/keywords/r/$n',
  '/o/$org/w/$ws/keywords/library',
  '/o/$org/w/$ws/keywords/k/$phrase',
  '/o/$org/w/$ws/rankings',
  '/o/$org/w/$ws/local',
  '/o/$org/w/$ws/local/$n',
  '/o/$org/w/$ws/backlinks',
  '/o/$org/w/$ws/backlinks/analyses/$n',
  '/o/$org/w/$ws/knowledge',
  '/o/$org/w/$ws/knowledge/$n',
  '/o/$org/w/$ws/content',
  '/o/$org/w/$ws/content/runs/$n',
  '/o/$org/w/$ws/content/runs/$n/page/$page',
  '/o/$org/w/$ws/reports',
  '/o/$org/w/$ws/reports/$n',
  '/o/$org/w/$ws/domain',
  '/o/$org/w/$ws/domain/$tab',
  '/o/$org/w/$ws/competitors',
  '/o/$org/w/$ws/competitors/$n',
  '/o/$org/w/$ws/competitors/duel/$a/$b',
  '/o/$org/w/$ws/ai/prompts',
  '/o/$org/w/$ws/ai/prompts/$n',
  '/o/$org/w/$ws/ai/explorer',
  '/o/$org/w/$ws/ai/checker',
  '/o/$org/w/$ws/ai/tracking',
  '/o/$org/w/$ws/settings',
  '/o/$org/w/$ws/settings/$section',
] as const

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const digits = /^[1-9]\d{0,9}$/
// /o/<organization>/checks/17
const isCheck = (parts: readonly string[]) =>
  parts.length === 4 && parts[2] === 'checks' && digits.test(parts[3] ?? '')
const word = /^[a-z][a-z0-9-]{0,39}$/
// The opaque id of an account, as the sign-in creates it.
const person = /^[A-Za-z0-9_-]{1,64}$/
// A host of the competitor pool in a duel address.
const host =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/

type Personal =
  | '/'
  | '/dashboard'
  | '/organisation/neu'
  | '/betreiber'
  | '/einladung'
  | '/passwort'
  | '/adresse'
  | '/oauth/authorize'
  | '/verbinden'
  | '/konto'
  | '/tools'
type OrgRoute =
  | '/org'
  | '/organisation'
  | '/org/kunden'
  | '/org/aktivitaet'
  | '/org/team'
  | '/org/guthaben'
  | '/org/berichte'
  | '/org/einstellungen'
const orgAreas = {
  '/org': '',
  '/organisation': '',
  '/org/kunden': 'clients',
  '/org/aktivitaet': 'activity',
  '/org/team': 'team',
  '/org/guthaben': 'funds',
  '/org/berichte': 'reports',
  '/org/einstellungen': 'settings',
} as const satisfies Record<OrgRoute, string>
type WorkspaceRoute = Exclude<Route, Personal | OrgRoute | '/lauf'>
const workspaceAreas = {
  '/uebersicht': '',
  '/audit': 'audit',
  '/action': 'actions',
  '/keywords': 'keywords',
  '/datenbank': 'keywords/library',
  '/keyword': 'keywords/k',
  '/rankings': 'rankings',
  '/gebiet': 'local',
  '/backlinks': 'backlinks',
  '/wissen': 'knowledge',
  '/content': 'content',
  '/berichte': 'reports',
  '/domain': 'domain',
  '/domains': 'competitors',
  '/ki/prompts': 'ai/prompts',
  '/ki/explorer': 'ai/explorer',
  '/ki/checker': 'ai/checker',
  '/ki/tracking': 'ai/tracking',
  '/einstellungen': 'settings',
} as const satisfies Record<WorkspaceRoute, string>
const isOrgRoute = (route: Route): route is OrgRoute => route in orgAreas
const isWorkspaceRoute = (route: Route): route is WorkspaceRoute => route in workspaceAreas

// Two-way word lists. The left side is the internal value, the right side the address.
function words<const T extends Record<string, string>>(table: T) {
  const back = new Map(Object.entries(table).map(([k, v]) => [v, k]))
  // Two keys on one address name would make reading the address ambiguous.
  if (back.size !== Object.keys(table).length) throw new Error('Address names must be unique')
  return {
    to: (k: string | undefined) => (k ? (table as Record<string, string>)[k] : undefined),
    from: (v: string) => back.get(v),
  }
}
const overviewTabs = words({ besucher: 'visitors', google: 'search', ki: 'ai', agenten: 'agents' })
const auditViews = words({
  findings: 'findings',
  urls: 'pages',
  statistik: 'statistics',
  leistung: 'performance',
  daten: 'data',
  links: 'links',
  index: 'index',
  vergleich: 'compare',
  history: 'history',
})
const domainTabs: readonly string[] = ['opportunities', 'rankings', 'market', 'history']
const actionViews = words({
  wirkung: 'impact',
  laeufe: 'runs',
  agenten: 'agents',
  einrichtung: 'setup',
})
// Query names in English. Values keep their internal form.
const queryNames = words({
  zeit: 'period',
  kunde: 'client',
  liste: 'sites',
  quelle: 'source',
  ansicht: 'view',
  s: 'section',
  dienst: 'service',
  ausloeser: 'trigger',
  zuordnung: 'assigned',
  modul: 'module',
  direction: 'dir',
  auditLens: 'lens',
  auditCriterion: 'criterion',
  auditFolder: 'folder',
  auditMap: 'map',
  auditSpan: 'span',
  auditSide: 'side',
  auditArea: 'area',
  auditSeverity: 'severity',
  auditDetail: 'detail',
  filter: 'filter',
  entry: 'entry',
  report: 'report',
  task: 'task',
  kwList: 'list',
  kwSort: 'sort',
  kwAsc: 'asc',
  kwText: 'q',
  kwOut: 'without',
  kwVolume: 'volume',
  kwDifficulty: 'difficulty',
  kwCpc: 'cpc',
  kwIntent: 'intent',
  kwWords: 'words',
  kwFrom: 'src',
  kwTopic: 'topic',
  kwWord: 'word',
  kwShow: 'quick',
  kwMatch: 'match',
  kwModel: 'model',
  kwOrder: 'purchase',
  kwPrompt: 'prompt',
  kwSize: 'rows',
  rkShow: 'show',
  rkSort: 'by',
  rkSize: 'size',
  rkTag: 'tag',
  rkUrl: 'path',
  rkNoUrl: 'nopath',
  rkPos: 'pos',
  rkDelta: 'delta',
  rkFlag: 'flag',
  rkMeasured: 'measure',
  rkLayout: 'layout',
  rkGroup: 'group',
  rkGroupSort: 'gsort',
  rkCPage: 'cpage',
  rkFeature: 'feature',
  rkChanged: 'changed',
  rkRelation: 'relation',
  rkConflict: 'conflict',
  rkPlace: 'place',
  rkTopic: 'theme',
  kbMode: 'mode',
  kbSort: 'sortby',
  kbAsc: 'rising',
  kbSize: 'per',
  kbCols: 'columns',
  kbList: 'keywordlist',
  kbStatus: 'stage',
  kbTag: 'label',
  kbIntent: 'purpose',
  kbTopic: 'subject',
  kbData: 'nodata',
  kbVolume: 'searches',
  kbDifficulty: 'kd',
  kbView: 'saved',
  blDomain: 'of',
  blTable: 'table',
  blSort: 'column',
  blText: 'find',
  blSize: 'limit',
  blAt: 'asof',
  doList: 'expand',
  doSort: 'arrange',
  doShow: 'subset',
  cpRel: 'versus',
  cpMetric: 'metric',
  cpScale: 'scale',
  cpGroup: 'grouping',
})
// Internal search keys that carry an object of a workspace. In the query the object
// appears by its number. A number that cannot be found keeps the identifier, so the
// view still answers "not available".
function objectKind(route: Route, key: string): NumberKind | undefined {
  if (key === 'task') return 'package'
  if (key === 'marketDoc' || key === 'areaDoc' || key === 'linkDoc' || key === 'reportDoc')
    return 'document'
  if (key === 'report' || key === 'entry') {
    if (route === '/audit' || route === '/content') return 'run'
    if (
      key === 'entry' &&
      ['/backlinks', '/domain', '/domains', '/wissen', '/berichte', '/ki/prompts'].includes(route)
    )
      return 'document'
  }
  return undefined
}

type Bag = Record<string, unknown>
const text = (value: unknown) =>
  typeof value === 'string'
    ? value
    : typeof value === 'number' || typeof value === 'boolean'
      ? String(value)
      : undefined
const segment = (value: string) => encodeURIComponent(value)

export type Address = { href: string; missing: Need[] }

export function toPath(
  route: Route,
  input: Search,
  book: AddressBook,
  fallback?: { site?: string | undefined; org?: string | undefined },
): Address {
  const missing: Need[] = []
  const rest: Bag = { ...input }
  const take = (key: keyof Search) => {
    const value = rest[key]
    delete rest[key]
    return text(value)
  }
  const number = (kind: NumberKind, ws: string, id: string | undefined) => {
    if (!id || !uuid.test(id)) return undefined
    const n = book.number(kind, ws, id.toLowerCase())
    if (n === undefined && !missing.some((m) => m.kind === 'numbers' && m.workspaceId === ws))
      missing.push({ kind: 'numbers', workspaceId: ws })
    return n ?? undefined
  }
  let parts: string[]
  let scope: { org?: string | undefined; site?: string | undefined } = {}
  if (isWorkspaceRoute(route)) {
    const site = take('site') ?? fallback?.site
    const known = site ? book.site(site) : undefined
    const org = known && book.orgSlug(known.org)
    if (!site || !known || !org) return { href: '/', missing }
    if (route === '/audit' && rest.ansicht === 'automation') {
      // Schedules belong to the organization. The workspace only filters them.
      delete rest.ansicht
      scope = { org: known.org }
      parts = ['o', org, 'schedules']
      rest.site = site
    } else {
      scope = { site }
      parts = [
        'o',
        org,
        'w',
        known.slug,
        ...workspaceParts(route, rest, take, (kind, id) => number(kind, site, id)),
      ]
    }
  } else if (route === '/lauf') {
    const job = take('job')
    const site = take('site') ?? fallback?.site
    const known = job && uuid.test(job) ? book.job(job.toLowerCase()) : undefined
    if (known === undefined && job && uuid.test(job))
      missing.push({ kind: 'operation', operationId: job.toLowerCase() })
    const org = known && book.orgSlug(known.org)
    if (known && org) {
      parts = ['o', org, 'jobs', String(known.number)]
      scope = { site }
    } else {
      // Not resolvable: the parent view of the workspace.
      if (job) rest.job = job
      const owner = site ? book.site(site) : undefined
      const orgSlug = owner && book.orgSlug(owner.org)
      parts = owner && orgSlug ? ['o', orgSlug, 'w', owner.slug, 'audit'] : []
      scope = { site }
    }
  } else if (isOrgRoute(route)) {
    const id = take('org') ?? fallback?.org
    const org = id ? book.orgSlug(id) : undefined
    if (!id || !org) return { href: '/', missing }
    scope = { org: id }
    parts = ['o', org]
    const area = orgAreas[route]
    if (area) parts.push(area)
    const section = route === '/org/einstellungen' ? take('s') : undefined
    if (section && word.test(section)) parts.push(section)
    else if (section) rest.s = section
  } else {
    parts = personalParts(route, rest, take, book)
  }
  const query = encodeQuery(route, rest, book, scope, (kind, ws, id) => number(kind, ws, id))
  return { href: '/' + parts.join('/') + query, missing }
}

function personalParts(
  route: Personal,
  rest: Bag,
  take: (key: keyof Search) => string | undefined,
  book: AddressBook,
) {
  switch (route) {
    case '/':
    case '/dashboard': {
      const view = take('ansicht')
      if (view === 'jobs') return ['jobs']
      if (view === 'planned') return ['jobs', 'schedules']
      if (view === 'services') return ['services']
      if (view && view !== 'websites') rest.ansicht = view
      return []
    }
    case '/organisation/neu':
      return ['new']
    case '/einladung':
      return ['invite']
    case '/passwort':
      return ['reset']
    case '/adresse':
      return ['email']
    case '/oauth/authorize':
      return ['oauth', 'consent']
    case '/verbinden': {
      const request = take('entry')
      return request && uuid.test(request) ? ['connect', request] : []
    }
    case '/betreiber': {
      // Any other section belonged to the former settings and opens the overview.
      const section = take('s')
      if (section === 'users') {
        const user = text(rest.entry)
        if (!user || !person.test(user)) return ['admin', 'users']
        delete rest.entry
        return ['admin', 'users', '~' + user]
      }
      return section === 'providers' ||
        section === 'connect' ||
        section === 'payments' ||
        section === 'system' ||
        section === 'organizations'
        ? ['admin', section]
        : ['admin']
    }
    case '/konto': {
      const section = take('s')
      if (section && word.test(section)) return ['account', section]
      if (section) rest.s = section
      return ['account']
    }
    case '/tools': {
      // A check belongs to the organization that paid it, so its address names it.
      const team = text(rest.org)
      const slug = team && book.orgSlug(team)
      if (rest.check && slug) {
        const check = take('check')
        delete rest.org
        delete rest.tool
        return ['o', slug, 'checks', String(check)]
      }
      const tool = take('tool')
      return tool ? ['tools', tool] : ['tools']
    }
  }
}

function workspaceParts(
  route: WorkspaceRoute,
  rest: Bag,
  take: (key: keyof Search) => string | undefined,
  number: (kind: NumberKind, id: string | undefined) => number | undefined,
): string[] {
  const object = (key: keyof Search, kind: NumberKind, base: string[]) => {
    const id = text(rest[key])
    const n = number(kind, id)
    if (n === undefined) return base
    delete rest[key]
    return [...base, String(n)]
  }
  function auditParts(): string[] {
    const view = text(rest.ansicht)
    const run = object('report', 'run', [])
    const base = run.length ? ['audit', 'runs', ...run] : ['audit']
    const path = auditViews.to(view)
    if (view === 'vergleich' && run.length) {
      const before = number('run', text(rest.entry))
      if (before !== undefined) {
        delete rest.entry
        delete rest.ansicht
        return ['audit', 'compare', before + '...' + run[0]]
      }
    }
    if (!path) return base
    delete rest.ansicht
    if (view === 'findings') {
      const rule = text(rest.rule)
      if (rule && /^[a-z0-9_]{1,40}$/.test(rule)) {
        delete rest.rule
        return [...base, 'findings', rule]
      }
    }
    if (view === 'urls') {
      const url = text(rest.url)
      if (url && uuid.test(url)) {
        delete rest.url
        return [...base, 'page', '~' + url.toLowerCase()]
      }
    }
    return [...base, path]
  }

  function competitorParts(): string[] {
    const view = text(rest.cpView)
    const a = text(rest.cpA)
    const b = text(rest.cpB)
    if (view === 'duel' && a && b && host.test(a) && host.test(b)) {
      delete rest.cpView
      delete rest.cpA
      delete rest.cpB
      return ['competitors', 'duel', a, b]
    }
    if ((view === 'topics' || view === 'keywords') && !rest.entry) {
      delete rest.cpView
      return ['competitors', view]
    }
    return object('entry', 'document', ['competitors'])
  }

  switch (route) {
    case '/uebersicht': {
      const tab = overviewTabs.to(take('tab'))
      return tab ? ['overview', tab] : []
    }
    case '/audit':
      return auditParts()
    case '/action': {
      // A package keeps the view it was opened from in the query, so going back returns there.
      const work = object('task', 'package', [])
      if (work.length) return ['actions', 'packages', ...work]
      const view = actionViews.to(take('action'))
      return view ? ['actions', view] : ['actions']
    }
    case '/keyword': {
      const term = take('term')
      return term ? ['keywords', 'k', segment(term)] : ['keywords']
    }
    case '/rankings':
      return ['rankings']
    case '/gebiet':
      return object('areaDoc', 'document', ['local'])
    case '/backlinks': {
      const analysis = object('linkDoc', 'document', [])
      return analysis.length ? ['backlinks', 'analyses', ...analysis] : ['backlinks']
    }
    case '/wissen': {
      if (rest.entry === 'new') return ['knowledge', String(take('entry'))]
      return object('entry', 'document', ['knowledge'])
    }
    case '/berichte': {
      const entry = text(rest.entry)
      if (entry === 'new' || entry === 'messung') {
        delete rest.entry
        return ['reports', entry === 'new' ? 'new' : 'measurement']
      }
      return object('entry', 'document', ['reports'])
    }
    case '/content': {
      const run = object('report', 'run', [])
      if (!run.length) return ['content']
      const url = text(rest.url)
      if (url && uuid.test(url)) {
        delete rest.url
        return ['content', 'runs', ...run, 'page', '~' + url.toLowerCase()]
      }
      return ['content', 'runs', ...run]
    }
    case '/domains':
      return competitorParts()
    case '/ki/prompts':
      return object('entry', 'document', ['ai', 'prompts'])
    case '/einstellungen': {
      const section = take('s')
      if (section && word.test(section)) return ['settings', section]
      if (section) rest.s = section
      return ['settings']
    }
    case '/keywords': {
      // A research run is addressed by its number inside the workspace.
      const run = take('kwRun')
      return run && digits.test(run) ? ['keywords', 'r', run] : ['keywords']
    }
    case '/domain': {
      // A tab of the domain overview has its own address.
      const tab = take('doTab')
      return tab && domainTabs.includes(tab) ? ['domain', tab] : ['domain']
    }
    case '/datenbank':
    case '/ki/explorer':
    case '/ki/checker':
    case '/ki/tracking':
      return workspaceAreas[route].split('/')
  }
}

function encodeQuery(
  route: Route,
  rest: Bag,
  book: AddressBook,
  scope: { org?: string | undefined; site?: string | undefined },
  number: (kind: NumberKind, ws: string, id: string | undefined) => number | undefined,
) {
  const params = new URLSearchParams()
  const siteValue = (id: string) => {
    const known = book.site(id)
    if (!known) return id
    if (scope.site || scope.org === known.org) return known.slug
    const org = book.orgSlug(known.org)
    return org ? org + '/' + known.slug : id
  }
  const keys = Object.keys(rest).sort()
  for (const key of keys) {
    const raw = text(rest[key])
    if (raw === undefined || raw === '') continue
    let name = queryNames.to(key) ?? key
    let value = raw
    if (key === 'org' && uuid.test(raw)) value = book.orgSlug(raw) ?? raw
    else if (key === 'site' && uuid.test(raw)) value = siteValue(raw)
    else if (key === 'filter' && uuid.test(raw) && book.site(raw)) {
      name = 'ws'
      value = siteValue(raw)
    } else {
      const kind = objectKind(route, key)
      if (kind && scope.site && uuid.test(raw)) value = String(number(kind, scope.site, raw) ?? raw)
    }
    params.set(name, value)
  }
  const query = params.toString()
  return query ? '?' + query : ''
}

export type Decoded = { route: Route; search: Search }
export type Reading = { state?: Decoded; missing: Need[]; moved?: { org: string; ws?: string } }

// The screen of an address by its form alone, before any slug or number is known.
export function routeAt(pathname: string): Route | undefined {
  const all = pathname.split('/').filter(Boolean)
  const [owner, second, area, detail, ...parts] = all
  if (owner !== 'o') return personalRoute(owner, second, {})
  if (area === 'w') return workspaceRoute(parts, {}, '', () => 'any')
  if (area === 'jobs' || area === 'schedules') return detail ? '/lauf' : '/dashboard'
  if (isCheck(all)) return '/tools'
  return '/org'
}

export function fromPath(pathname: string, params: URLSearchParams, book: AddressBook): Reading {
  const missing: Need[] = []
  let parts: string[]
  try {
    parts = pathname.split('/').filter(Boolean).map(decodeURIComponent)
  } catch {
    return { missing }
  }
  const search: Bag = {}
  let route: Route | undefined
  let scope: { org?: string | undefined; site?: string | undefined } = {}
  const lookup = (kind: NumberKind, ws: string, n: string) => {
    if (!digits.test(n)) return undefined
    const id = book.object(kind, ws, Number(n))
    if (id === undefined && !missing.some((m) => m.kind === 'numbers' && m.workspaceId === ws))
      missing.push({ kind: 'numbers', workspaceId: ws })
    return id ?? undefined
  }
  if (parts[0] === 'o') {
    const orgSlug = parts[1] ?? ''
    const org = book.orgId(orgSlug)
    if (!org) {
      const moved = book.moved(orgSlug, parts[2] === 'w' ? parts[3] : undefined)
      if (moved === undefined)
        missing.push({
          kind: 'slug',
          org: orgSlug,
          ...(parts[2] === 'w' && parts[3] ? { ws: parts[3] } : {}),
        })
      return moved ? { missing, moved } : { missing }
    }
    if (parts[2] === 'w') {
      const wsSlug = parts[3] ?? ''
      const site = book.siteId(org, wsSlug)
      if (!site) {
        const moved = book.moved(orgSlug, wsSlug)
        if (moved === undefined) missing.push({ kind: 'slug', org: orgSlug, ws: wsSlug })
        return moved ? { missing, moved } : { missing }
      }
      scope = { site }
      search.site = site
      const decoded = workspaceRoute(parts.slice(4), search, site, lookup)
      if (!decoded) return { missing }
      route = decoded
    } else {
      scope = { org }
      const area = parts[2]
      if (area === 'jobs' && parts[3] !== undefined) {
        if (!digits.test(parts[3]) || parts.length > 4) return { missing }
        const job = book.operation(org, Number(parts[3]))
        if (job === undefined)
          missing.push({ kind: 'job', organizationId: org, number: Number(parts[3]) })
        if (!job) return { missing }
        route = '/lauf'
        search.site = job.workspaceId
        search.job = job.id
        scope = { site: job.workspaceId }
      } else if (isCheck(parts)) {
        route = '/tools'
        search.org = org
        search.check = parts[3]
      } else if (area === 'jobs' || area === 'schedules') {
        route = '/dashboard'
        search.ansicht = area === 'jobs' ? 'jobs' : 'planned'
        search.org = org
        const ws = params.get('site')
        const site = ws ? book.siteId(org, ws) : undefined
        if (area === 'schedules' && site) {
          route = '/audit'
          search.ansicht = 'automation'
          search.site = site
          delete search.org
          params = new URLSearchParams(params)
          params.delete('site')
          scope = { site }
        }
      } else {
        const entry = Object.entries(orgAreas).find(([, a]) => a === (area ?? ''))
        if (!entry) return { missing }
        route =
          entry[0] === '/org' || entry[0] === '/organisation'
            ? book.directory
              ? '/org'
              : '/organisation'
            : (entry[0] as Route)
        search.org = org
        if (area === 'settings' && parts[3]) search.s = parts[3]
        if (parts.length > (area === 'settings' ? 4 : area ? 3 : 2)) return { missing }
      }
    }
  } else {
    const [first, second, ...more] = personIn(parts, search)
    if (more.length) return { missing }
    const personal = personalRoute(first, second, search)
    if (!personal) return { missing }
    route = personal
  }
  decodeQuery(route, params, search, book, scope, lookup)
  return { state: { route, search: searchSchema.parse(search) }, missing }
}

// /admin/users/~<id> is the list of users with one person opened.
function personIn(parts: string[], search: Bag) {
  const [area, section, id = '', ...more] = parts
  if (area !== 'admin' || section !== 'users' || id[0] !== '~' || !person.test(id.slice(1))) return parts
  search.entry = id.slice(1)
  return [area, section, ...more]
}
function personalRoute(
  first: string | undefined,
  second: string | undefined,
  search: Bag,
): Route | undefined {
  if (!first) return '/dashboard'
  if (first === 'jobs' || first === 'services') {
    const view =
      first === 'services'
        ? second
          ? undefined
          : 'services'
        : second === 'schedules'
          ? 'planned'
          : second
            ? undefined
            : 'jobs'
    if (!view) return undefined
    search.ansicht = view
    return '/dashboard'
  }
  if (first === 'new' && !second) return '/organisation/neu'
  if (first === 'invite' && !second) return '/einladung'
  if (first === 'reset' && !second) return '/passwort'
  if (first === 'email' && !second) return '/adresse'
  if (first === 'oauth' && second === 'consent') return '/oauth/authorize'
  if (first === 'connect') {
    if (!second || !uuid.test(second)) return undefined
    search.entry = second.toLowerCase()
    return '/verbinden'
  }
  const owner = {
    account: '/konto',
    admin: '/betreiber',
    operator: '/betreiber',
    tools: '/tools',
  } as const
  if (!Object.hasOwn(owner, first)) return undefined
  if (second) search[first === 'tools' ? 'tool' : 's'] = second
  return owner[first as keyof typeof owner]
}

function workspaceRoute(
  parts: string[],
  search: Bag,
  site: string,
  lookup: (kind: NumberKind, ws: string, n: string) => string | undefined,
): Route | undefined {
  const [area = '', a, b, c, d, e, ...more] = parts
  if (more.length) return undefined
  const object = (key: string, kind: NumberKind, n: string | undefined) => {
    if (n === undefined) return true
    const id = lookup(kind, site, n)
    if (!id) return false
    search[key] = id
    return true
  }
  function auditRoute(): Route | undefined {
    let rest = [a, b, c, d, e].filter((x): x is string => x !== undefined)
    if (rest[0] === 'compare') {
      // The tab without a chosen pair: the page offers the runs to compare.
      if (rest.length === 1) {
        search.ansicht = 'vergleich'
        return '/audit'
      }
      const [before, after] = (rest[1] ?? '').split('...')
      if (!before || !after || rest.length > 2) return undefined
      if (!object('entry', 'run', before) || !object('report', 'run', after)) return undefined
      search.ansicht = 'vergleich'
      return '/audit'
    }
    if (rest[0] === 'runs' && rest[1] !== undefined) {
      if (!object('report', 'run', rest[1])) return undefined
      rest = rest.slice(2)
    }
    const [view, detail, ...extra] = rest
    if (extra.length) return undefined
    if (view === undefined) return '/audit'
    if (view === 'page') {
      if (!detail?.startsWith('~') || !uuid.test(detail.slice(1))) return undefined
      search.ansicht = 'urls'
      search.url = detail.slice(1)
      return '/audit'
    }
    const internal = auditViews.from(view)
    if (!internal) return undefined
    search.ansicht = internal
    if (detail !== undefined) {
      if (view !== 'findings' || !/^[a-z0-9_]{1,40}$/.test(detail)) return undefined
      search.rule = detail
    }
    return '/audit'
  }

  function actionRoute(): Route | undefined {
    if (a === 'packages') {
      if (!b || c || !object('task', 'package', b)) return undefined
      return '/action'
    }
    if (a !== undefined) {
      const view = actionViews.from(a)
      if (!view || b) return undefined
      search.action = view
    }
    return '/action'
  }

  function keywordRoute(): Route | undefined {
    if (a === undefined) return '/keywords'
    if (a === 'r' && b && !c && digits.test(b)) {
      search.kwRun = b
      return '/keywords'
    }
    if (a === 'library' && !b) return '/datenbank'
    if (a === 'k' && b && !c) {
      search.term = b
      return '/keyword'
    }
    return undefined
  }

  function reportRoute(): Route | undefined {
    if (b) return undefined
    if (a === 'new' || a === 'measurement') {
      search.entry = a === 'new' ? 'new' : 'messung'
      return '/berichte'
    }
    return object('entry', 'document', a) ? '/berichte' : undefined
  }

  function contentRoute(): Route | undefined {
    if (a === undefined) return '/content'
    if (a !== 'runs' || !b || !object('report', 'run', b)) return undefined
    if (c === undefined) return '/content'
    if (c !== 'page' || !d?.startsWith('~') || !uuid.test(d.slice(1)) || e) return undefined
    search.url = d.slice(1)
    return '/content'
  }

  function competitorRoute(): Route | undefined {
    if (a === 'duel') {
      if (!b || !c || d || !host.test(b) || !host.test(c)) return undefined
      search.cpView = 'duel'
      search.cpA = b
      search.cpB = c
      return '/domains'
    }
    if ((a === 'topics' || a === 'keywords') && !b) {
      search.cpView = a
      return '/domains'
    }
    return !b && object('entry', 'document', a) ? '/domains' : undefined
  }

  function aiRoute(): Route | undefined {
    if (a === 'checker' && !b) return '/ki/checker'
    if (a === 'prompts') return !c && object('entry', 'document', b) ? '/ki/prompts' : undefined
    if ((a === 'explorer' || a === 'tracking') && !b)
      return a === 'explorer' ? '/ki/explorer' : '/ki/tracking'
    return undefined
  }

  switch (area) {
    case '':
      return '/uebersicht'
    case 'overview': {
      const tab = a && overviewTabs.from(a)
      if (!tab || b) return undefined
      search.tab = tab
      return '/uebersicht'
    }
    case 'audit':
      return auditRoute()
    case 'actions':
      return actionRoute()
    case 'keywords':
      return keywordRoute()
    case 'rankings':
      return a === undefined ? '/rankings' : undefined
    case 'local':
      return !b && object('areaDoc', 'document', a) ? '/gebiet' : undefined
    case 'backlinks':
      if (a === undefined) return '/backlinks'
      return a === 'analyses' && !c && b && object('linkDoc', 'document', b) ? '/backlinks' : undefined
    case 'knowledge':
      if (a === 'new' && !b) return ((search.entry = 'new'), '/wissen')
      return !b && object('entry', 'document', a) ? '/wissen' : undefined
    case 'reports':
      return reportRoute()
    case 'content':
      return contentRoute()
    case 'domain':
      if (a === undefined) return '/domain'
      if (b !== undefined || !domainTabs.includes(a)) return undefined
      search.doTab = a
      return '/domain'
    case 'competitors':
      return competitorRoute()
    case 'ai':
      return aiRoute()
    case 'settings':
      if (b) return undefined
      if (a) search.s = a
      return '/einstellungen'
    default:
      return undefined
  }
}

function decodeQuery(
  route: Route,
  params: URLSearchParams,
  search: Bag,
  book: AddressBook,
  scope: { org?: string | undefined; site?: string | undefined },
  lookup: (kind: NumberKind, ws: string, n: string) => string | undefined,
) {
  const siteOf = (value: string) => {
    if (uuid.test(value)) return value
    const [first, second] = value.split('/')
    if (second !== undefined) {
      const org = first && book.orgId(first)
      return org ? book.siteId(org, second) : undefined
    }
    const owner = scope.org ?? (scope.site ? book.site(scope.site)?.org : undefined)
    return owner ? book.siteId(owner, value) : undefined
  }
  for (const [name, value] of params) {
    if (route === '/audit' && search.ansicht === 'automation' && name === 'site') continue
    const key = queryNames.from(name) ?? name
    if (key === 'ws') {
      search.filter = siteOf(value) ?? 'invalid'
      continue
    }
    if (!(key in searchSchema.shape) || key in search) continue
    if (key === 'org') search.org = uuid.test(value) ? value : (book.orgId(value) ?? 'invalid')
    else if (key === 'site') search.site = siteOf(value) ?? 'invalid'
    else {
      const kind = objectKind(route, key)
      search[key] =
        kind && scope.site && digits.test(value) ? (lookup(kind, scope.site, value) ?? 'invalid') : value
    }
  }
}

// Old hash addresses (#/audit?site=…) stay valid for at least two releases. The
// invitation and OAuth tokens move into the fragment and never reach a path or query.
export type Legacy =
  | { kind: 'view'; route: Route; search: Search }
  | { kind: 'invite'; token: string }
  | { kind: 'consent'; request: string }
export function readLegacyHash(hash: string): Legacy | undefined {
  if (!hash.startsWith('#/')) return undefined
  const [path = '', query = ''] = hash.slice(1).split(/\?(.*)/s, 2)
  const values = new URLSearchParams(query)
  if (path === '/einladung') {
    const token = values.getAll('invite')
    return token.length === 1 && token[0]
      ? { kind: 'invite', token: token[0] }
      : { kind: 'invite', token: '' }
  }
  if (path === '/oauth/authorize') {
    const request = values.getAll('request')
    return { kind: 'consent', request: request.length === 1 && request[0] ? request[0] : '' }
  }
  const route = routes.find((r) => r === path)
  if (!route) return { kind: 'view', route: '/dashboard', search: {} }
  return { kind: 'view', route, search: searchSchema.parse(defaultParseSearch('?' + query)) }
}

// The request of a self-hosted installation that waits for its payer. The page
// stands alone, so it is read before the views of a session.
export function connectRequest(pathname: string) {
  const [, first, second, ...more] = pathname.split('/')
  const search: Bag = {}
  return !more.length && first === 'connect' && personalRoute(first, second, search)
    ? text(search.entry)
    : undefined
}

export const currentAddress = () => location.pathname + location.search

// A translated old address waits here until the session data can place it.
let pending: Decoded | undefined
let since = 0
const waiting = new Set<() => void>()
export const pendingView = {
  set(route: Route, search: Search) {
    pending = { route, search }
    since = Date.now()
    for (const listener of waiting) listener()
  },
  read: () => pending,
  age: () => Date.now() - since,
  // A new snapshot makes the waiting view try again.
  retry() {
    if (!pending) return
    pending = { ...pending }
    for (const listener of waiting) listener()
  },
  clear() {
    pending = undefined
    for (const listener of waiting) listener()
  },
  subscribe(listener: () => void) {
    waiting.add(listener)
    return () => {
      waiting.delete(listener)
    }
  },
}
