// The browser's only address module (ADR 0010). It translates the app's internal view
// state (route plus search) into readable paths and back. Addresses only select:
// every identifier resolved here is authorized again by the server.
import { AuditSearchTerm } from '@crawlfoundry/contracts/audit-insights'
import { searchSchema, type Route, type Search } from './context.ts'
import { adminIn, adminParts, setupParts } from './path-admin.ts'
import { settingsIn, settingsParts, siteSettingsIn, siteSettingsParts } from './path-settings.ts'
import { isSetupPage } from './setup-words.ts'
import {
  actionViews,
  auditViews,
  backlinkTabs,
  digits,
  domainTabs,
  isOrgRoute,
  isWorkspaceRoute,
  knowledgeViews,
  objectKind,
  orgAreas,
  overviewTabs,
  queryNames,
  orderIdentifier,
  encodeQuery,
  uuid,
  text,
  word,
  workspaceAreas,
  type AddressBook,
  type Bag,
  type Need,
  type NumberKind,
  type Personal,
  type WorkspaceRoute,
} from './path-words.ts'

export type { AddressBook, Need, NumberKind }
export const compactPath = (name: string) => `/displays/compact/${encodeURIComponent(name)}`

export function rankingTable(path: Route, search: Search, rkShow: NonNullable<Search['rkShow']>) {
  if (path !== '/rankings' || (search.ansicht && search.ansicht !== 'keywords')) return
  const filter = searchSchema.shape.rkShow.parse(rkShow)
  return filter ? { ...search, rkShow: filter, page: undefined } : undefined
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
  '/admin/organizations/$team',
  '/admin/payments/$setup',
  '/admin/providers/$setup',
  // Former addresses of the operator's pages. They still open and are rewritten to /admin.
  '/operator',
  '/operator/$section',
  '/betreiber',
  '/betreiber/$section',
  '/start',
  // The first setup of an installation. A visitor creates the account of the operator on /setup
  // and /setup/account, the code from the terminal never stands in an address.
  '/setup',
  '/setup/$page',
  '/setup/$page/$setup',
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
  '/o/$org/invoices',
  '/o/$org/reports',
  '/o/$org/settings',
  '/o/$org/settings/$section',
  '/o/$org/settings/connections/$service',
  '/o/$org/settings/agents/$n',
  '/o/$org/settings/agents/keys',
  '/o/$org/trash',
  '/o/$org/settings/agents/connect/$program',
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
  '/o/$org/w/$ws/keywords/trends',
  '/o/$org/w/$ws/keywords/k/$phrase',
  '/o/$org/w/$ws/keywords/results',
  '/o/$org/w/$ws/keywords/results/$phrase',
  '/o/$org/w/$ws/keywords/results/$phrase/$view',
  '/o/$org/w/$ws/rankings',
  '/o/$org/w/$ws/rankings/losses',
  '/o/$org/w/$ws/rankings/losses/$phrase',
  '/o/$org/w/$ws/local',
  '/o/$org/w/$ws/local/$n',
  '/o/$org/w/$ws/local/maps',
  '/o/$org/w/$ws/local/maps/$n',
  '/o/$org/w/$ws/backlinks',
  '/o/$org/w/$ws/backlinks/links',
  '/o/$org/w/$ws/backlinks/opportunities',
  '/o/$org/w/$ws/backlinks/opportunities/$list',
  '/o/$org/w/$ws/backlinks/analyses/$n',
  '/o/$org/w/$ws/knowledge',
  '/o/$org/w/$ws/knowledge/$n',
  '/o/$org/w/$ws/content',
  '/o/$org/w/$ws/content/page/$page',
  '/o/$org/w/$ws/content/planning',
  '/o/$org/w/$ws/content/planning/$phrase',
  '/o/$org/w/$ws/content/comparisons',
  '/o/$org/w/$ws/content/comparisons/$n',
  '/o/$org/w/$ws/content/compare',
  '/o/$org/w/$ws/content/compare/$page',
  // The former addresses of one audit. They open the same page with its newest figures.
  '/o/$org/w/$ws/content/runs/$n',
  '/o/$org/w/$ws/content/runs/$n/page/$page',
  '/o/$org/w/$ws/reports',
  '/o/$org/w/$ws/reports/$n',
  '/o/$org/w/$ws/approvals',
  '/o/$org/w/$ws/approvals/$n',
  '/o/$org/w/$ws/domain',
  '/o/$org/w/$ws/domain/$tab',
  '/o/$org/w/$ws/competitors',
  '/o/$org/w/$ws/competitors/studies',
  '/o/$org/w/$ws/competitors/studies/$n',
  '/o/$org/w/$ws/competitors/$n',
  '/o/$org/w/$ws/competitors/duel/$a/$b',
  '/o/$org/w/$ws/ai/prompts',
  '/o/$org/w/$ws/ai/prompts/$n',
  '/o/$org/w/$ws/ai/prompts/find',
  '/o/$org/w/$ws/ai/prompts/find/$n',
  '/o/$org/w/$ws/ai/explorer',
  '/o/$org/w/$ws/ai/checker',
  '/o/$org/w/$ws/ai/tracking',
  '/o/$org/w/$ws/ai/tracking/topics',
  '/o/$org/w/$ws/ai/citations',
  '/o/$org/w/$ws/ai/citations/domains',
  '/o/$org/w/$ws/chat',
  '/o/$org/w/$ws/chat/$chat',
  '/o/$org/w/$ws/trash',
  '/o/$org/w/$ws/settings',
  '/o/$org/w/$ws/settings/$section',
  '/o/$org/w/$ws/settings/connections/$service',
] as const

// Secrets stand only behind the # and never reach a server log: /invite#<token>,
// /reset#<token>, /email#<token>, /oauth/consent#<request> and /#handover=<code>, which opens
// the window for taking over a website on the first page (handover-link.ts).
export function invitationUrl(token: string) {
  const url = new URL('/invite', location.origin)
  url.hash = token
  return url.href
}
export const handoverMark = '#handover='

const resultViews: ReadonlySet<string> = new Set(searchSchema.shape.rsView.unwrap().unwrap().options)
// /o/<organization>/checks/17
const isCheck = (parts: readonly string[]) =>
  parts.length === 4 && parts[2] === 'checks' && digits.test(parts[3] ?? '')
// A host of the competitor pool in a duel address.
const host =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/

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
    if (route === '/org/einstellungen') parts.push(...settingsParts(rest, take))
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
    case '/start':
      return ['start']
    case '/einrichtung':
      return setupParts(rest, take)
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
    case '/betreiber':
      return adminParts(rest, take)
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

  const localParts = () => {
    const surface = take('arSurface')
    return surface === 'profiles'
      ? ['local', 'profiles']
      : object('areaDoc', 'document', surface ? ['local', 'maps'] : ['local'])
  }

  // A research run is addressed by its number inside the workspace.
  const researchParts = () => {
    const view = take('kwView')
    if (view === 'trends') return ['keywords', view]
    const run = take('kwRun')
    return run && digits.test(run) ? ['keywords', 'r', run] : ['keywords']
  }

  function reportParts(): string[] {
    const entry = text(rest.entry)
    if (entry === 'new' || entry === 'messung') {
      delete rest.entry
      return ['reports', entry === 'new' ? 'new' : 'measurement']
    }
    return object('entry', 'document', ['reports'])
  }
  // Finding questions is a keyword research seen from AI visibility and keeps its number.
  const promptParts = () => {
    if (!take('kfView')) return object('entry', 'document', ['ai', 'prompts'])
    const run = take('kwRun')
    return ['ai', 'prompts', 'find', ...(run && digits.test(run) ? [run] : [])]
  }
  const trackingParts = () => (take('kiView') ? ['ai', 'tracking', 'topics'] : ['ai', 'tracking'])
  const citationParts = () => (take('ztView') ? ['ai', 'citations', 'domains'] : ['ai', 'citations'])

  const backlinkParts = () => {
    const analysis = object('linkDoc', 'document', [])
    return ['backlinks', ...(analysis.length ? ['analyses', ...analysis] : backlinkTabs.to(rest))]
  }

  // A question of a program, by the number it has in this website.
  const approvalParts = () => {
    const question = text(rest.entry)
    return question && digits.test(question) ? ['approvals', String(take('entry'))] : ['approvals']
  }

  function rankingParts() {
    if (rest.ansicht !== 'rueckgaenge') return ['rankings']
    delete rest.ansicht
    const phrase = take('rkLoss')
    return ['rankings', 'losses', ...(phrase ? [segment(phrase)] : [])]
  }

  const keywordParts = () => {
    const term = take('term')
    return term ? ['keywords', 'k', segment(term)] : ['keywords']
  }

  const resultParts = () => {
    const parts = [take('term'), take('rsView')]
    return ['keywords', 'results', ...(parts[0] ? parts.flatMap((p) => (p ? segment(p) : [])) : [])]
  }

  function contentParts(): string[] {
    delete rest.report
    const view = take('coView')
    if (view === 'comparisons') {
      const n = take('comparison')
      return ['content', view, ...(n && digits.test(n) ? [n] : [])]
    }
    if (view === 'planning') {
      const phrase = take('term')
      return ['content', view, ...(phrase ? [segment(phrase)] : [])]
    }
    const base = view ? ['content', view] : ['content']
    const url = text(rest.url)
    if (!url || !uuid.test(url)) return base
    delete rest.url
    return [...(view ? base : ['content', 'page']), '~' + url.toLowerCase()]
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
    if (view === 'studies' && !rest.entry) {
      const study = text(rest.cpStudy)
      delete rest.cpView
      delete rest.cpStudy
      return ['competitors', view, ...(study && digits.test(study) ? [study] : [])]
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
    case '/keyword':
      return keywordParts()
    case '/ergebnisse':
      return resultParts()
    case '/rankings':
      return rankingParts()
    case '/gebiet':
      return localParts()
    case '/backlinks':
      return backlinkParts()
    case '/wissen': {
      if (rest.entry === 'new' || rest.entry === 'proposal') return ['knowledge', String(take('entry'))]
      const entry = object('entry', 'document', ['knowledge'])
      if (rest.entry || entry.length > 1) return entry
      const view = knowledgeViews.to(take('status'))
      return view ? ['knowledge', view] : ['knowledge']
    }
    case '/freigaben':
      return approvalParts()
    case '/berichte':
      return reportParts()
    case '/content':
      return contentParts()
    case '/domains':
      return competitorParts()
    case '/ki/prompts':
      return promptParts()
    case '/einstellungen':
      return siteSettingsParts(rest, take)
    case '/keywords':
      return researchParts()
    case '/domain': {
      // A tab of the domain overview has its own address.
      const tab = take('doTab')
      return tab && domainTabs.includes(tab) ? ['domain', tab] : ['domain']
    }
    case '/ki/zitate':
      return citationParts()
    case '/ki/tracking':
      return trackingParts()
    case '/chat': {
      const chat = take('chat')
      return chat && uuid.test(chat) ? ['chat', '~' + chat] : ['chat']
    }
    case '/datenbank':
    case '/ki/explorer':
    case '/ki/checker':
    case '/papierkorb':
      return workspaceAreas[route].split('/')
  }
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

function viewParams(parts: string[], params: URLSearchParams) {
  const lab = (parts[4] === 'ai' && parts[5] === 'lab') || (parts[4] === 'ki' && parts[5] === 'labor')
  return lab ? new URLSearchParams() : params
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
        const site = area === 'schedules' && ws ? querySlug(book, missing, orgSlug, ws) : undefined
        if (missing.length) return { missing }
        if (site) {
          route = '/audit'
          search.ansicht = 'automation'
          search.site = site
          delete search.org
          params = new URLSearchParams(params)
          params.delete('site')
          scope = { site }
        }
      } else {
        const decoded = orgAreaRoute(area, book)
        if (!decoded) return { missing }
        route = decoded
        search.org = org
        if (area === 'settings' ? !settingsIn(parts.slice(3), search) : parts.length > (area ? 3 : 2))
          return { missing }
      }
    }
  } else {
    const [first, second, ...more] = adminIn(parts, search)
    if (more.length) return { missing }
    const personal = personalRoute(first, second, search)
    if (!personal) return { missing }
    route = personal
  }
  decodeQuery(route, viewParams(parts, params), search, book, scope, lookup, missing)
  if (route === '/audit' && !AuditSearchTerm.safeParse(search.term).success) delete search.term
  if (missing.some((need) => need.kind === 'slug')) return { missing }
  return { state: { route, search: searchSchema.parse(search) }, missing }
}

function orgAreaRoute(area: string | undefined, book: AddressBook): Route | undefined {
  const entry = Object.entries(orgAreas).find(([, a]) => a === (area ?? ''))
  if (!entry) return undefined
  if (entry[0] === '/org' || entry[0] === '/organisation')
    return book.directory ? '/org' : '/organisation'
  return entry[0] as Route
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
  if (first === 'start' && !second) return '/start'
  if (first === 'setup') {
    // Any other page opens the setup where it goes on.
    if (isSetupPage(second)) search.s = second
    return '/einrichtung'
  }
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
    betreiber: '/betreiber',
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
    if (a === 'trends' && !b) {
      search.kwView = a
      return '/keywords'
    }
    if (a === 'k' && b && !c) {
      search.term = b
      return '/keyword'
    }
    if (a === 'results' && !d && (!c || resultViews.has(c))) {
      if (b) search.term = b
      if (c) search.rsView = c
      return '/ergebnisse'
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
    if (a === 'planning') {
      if (c !== undefined) return undefined
      search.coView = a
      if (b) search.term = b
      return '/content'
    }
    if (a === 'comparisons') {
      if (c !== undefined || (b && (!digits.test(b) || Number(b) > 2147483647))) return undefined
      search.coView = a
      if (b) search.comparison = b
      return '/content'
    }
    if (a === 'compare') {
      if (c !== undefined || (b && !(b.startsWith('~') && uuid.test(b.slice(1))))) return undefined
      search.coView = a
      if (b) search.url = b.slice(1)
      return '/content'
    }
    const former = a === 'runs'
    if (former && !(b && digits.test(b))) return undefined
    if (former && c === undefined) return '/content'
    const [kind, page, more] = former ? [c, d, e] : [a, b, c]
    if (kind !== 'page' || !page?.startsWith('~') || !uuid.test(page.slice(1)) || more) return undefined
    search.url = page.slice(1)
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
    if (a === 'studies') {
      if (c || (b && !digits.test(b))) return undefined
      search.cpView = a
      if (b) search.cpStudy = b
      return '/domains'
    }
    return !b && object('entry', 'document', a) ? '/domains' : undefined
  }

  function aiRoute(): Route | undefined {
    if (a === 'checker' && !b) return '/ki/checker'
    if (a === 'prompts' && b === 'find') {
      if (d || (c && !digits.test(c))) return undefined
      search.kfView = b
      if (c) search.kwRun = c
      return '/ki/prompts'
    }
    if (a === 'prompts') return !c && object('entry', 'document', b) ? '/ki/prompts' : undefined
    if (a === 'citations' && !c && (!b || b === 'domains')) {
      if (b) search.ztView = 'domains'
      return '/ki/zitate'
    }
    if (a === 'lab') {
      search.coView = 'comparisons'
      return '/content'
    }
    if (a === 'tracking' && !c && (!b || b === 'topics')) {
      if (b) search.kiView = 'topics'
      return '/ki/tracking'
    }
    return a === 'explorer' && !b ? '/ki/explorer' : undefined
  }

  function knowledgeRoute(): Route | undefined {
    if (b) return undefined
    const view = a && knowledgeViews.from(a)
    if (view) search.status = view
    else if (a === 'new' || a === 'proposal') search.entry = a
    else if (!object('entry', 'document', a)) return undefined
    return '/wissen'
  }

  function localRoute(): Route | undefined {
    if (a === 'profiles') {
      search.arSurface = 'profiles'
      return b ? undefined : '/gebiet'
    }
    if (a !== 'maps') return !b && object('areaDoc', 'document', a) ? '/gebiet' : undefined
    search.arSurface = 'maps'
    return !c && object('areaDoc', 'document', b) ? '/gebiet' : undefined
  }

  function backlinkRoute(): Route | undefined {
    if (c !== undefined) return undefined
    const known =
      a === 'analyses' ? b && object('linkDoc', 'document', b) : backlinkTabs.from(a, b, search)
    return known ? '/backlinks' : undefined
  }

  function rankingRoute(): Route | undefined {
    if (a === undefined) return '/rankings'
    if (a !== 'losses' || c !== undefined) return undefined
    search.ansicht = 'rueckgaenge'
    if (b !== undefined) search.rkLoss = b
    return '/rankings'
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
      return rankingRoute()
    case 'local':
      return localRoute()
    case 'backlinks':
      return backlinkRoute()
    case 'knowledge':
      return knowledgeRoute()
    case 'reports':
      return reportRoute()
    case 'approvals':
      if (a === undefined) return '/freigaben'
      if (b !== undefined || !digits.test(a)) return undefined
      search.entry = a
      return '/freigaben'
    case 'content':
      return contentRoute()
    case 'domain':
      if (a === undefined) return '/domain'
      if (b !== undefined || !domainTabs.includes(a)) return undefined
      search.doTab = a
      return '/domain'
    case 'competitors':
      return competitorRoute()
    case 'ki':
      if (a !== 'labor') return undefined
      search.coView = 'comparisons'
      return '/content'
    case 'ai':
      return aiRoute()
    case 'chat':
      if (a && (b || !a.startsWith('~') || !uuid.test(a.slice(1)))) return undefined
      if (a) search.chat = a.slice(1)
      return '/chat'
    case 'trash':
      return a === undefined ? '/papierkorb' : undefined
    case 'settings':
      return !c && siteSettingsIn(a, b, search) ? '/einstellungen' : undefined
    default:
      return undefined
  }
}

function querySlug(book: AddressBook, missing: Need[], org: string, ws?: string) {
  if (!org || org.length > 40 || ws === '' || (ws && ws.length > 100)) return undefined
  const owner = book.orgId(org)
  const current = owner && ws ? book.siteId(owner, ws) : owner
  if (current) return current
  const moved = book.moved(org, ws)
  if (moved === undefined) missing.push(ws ? { kind: 'slug', org, ws } : { kind: 'slug', org })
  if (!moved) return undefined
  const team = book.orgId(moved.org)
  if (!ws) return team
  return team && moved.ws ? book.siteId(team, moved.ws) : undefined
}

function decodeQuery(
  route: Route,
  params: URLSearchParams,
  search: Bag,
  book: AddressBook,
  scope: { org?: string | undefined; site?: string | undefined },
  lookup: (kind: NumberKind, ws: string, n: string) => string | undefined,
  missing: Need[],
) {
  const siteOf = (value: string) => {
    if (uuid.test(value)) return value
    const [first, second] = value.split('/')
    if (second !== undefined) return first ? querySlug(book, missing, first, second) : undefined
    const owner = scope.org ?? (scope.site ? book.site(scope.site)?.org : undefined)
    const org = owner && book.orgSlug(owner)
    return org ? querySlug(book, missing, org, value) : undefined
  }
  for (const [name, value] of params) {
    if (name.includes('\0') || value.includes('\0')) continue
    if (route === '/audit' && search.ansicht === 'automation' && name === 'site') continue
    const key = queryNames.from(name) ?? name
    if (key === 'comparison' || (key === 'cvStep' && search.coView !== 'comparisons')) continue
    if (key === 'ws') {
      search.filter = siteOf(value) ?? 'invalid'
      continue
    }
    if (!(key in searchSchema.shape) || key in search) continue
    if (key === 'org')
      search.org = uuid.test(value) ? value : (querySlug(book, missing, value) ?? 'invalid')
    else if (key === 'orderAgent' || key === 'receipt') search[key] = orderIdentifier(value)
    else if (key === 'site') search.site = siteOf(value) ?? 'invalid'
    else {
      const kind = objectKind(route, key)
      search[key] =
        kind && scope.site && digits.test(value) ? (lookup(kind, scope.site, value) ?? 'invalid') : value
    }
  }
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
export { pendingView, readLegacyHash, type Legacy } from './old-addresses.ts'
export { connectFunds } from './connect-funds-address.ts'
