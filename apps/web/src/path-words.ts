// The words of the address module: which area and which query name stands for which internal
// value. Only paths.ts and path-settings.ts use them.
import type { Route } from './context.ts'

// What a readable identifier in an address looks like.
export const digits = /^[1-9]\d{0,9}$/
export const word = /^[a-z][a-z0-9-]{0,39}$/
export type Bag = Record<string, unknown>
export type NumberKind = 'run' | 'document' | 'package'

export type Personal =
  | '/'
  | '/dashboard'
  | '/organisation/neu'
  | '/betreiber'
  | '/start'
  | '/einrichtung'
  | '/einladung'
  | '/passwort'
  | '/adresse'
  | '/oauth/authorize'
  | '/verbinden'
  | '/konto'
  | '/tools'
export type OrgRoute =
  | '/org'
  | '/organisation'
  | '/org/kunden'
  | '/org/aktivitaet'
  | '/org/team'
  | '/org/guthaben'
  | '/org/rechnungen'
  | '/org/berichte'
  | '/org/einstellungen'
  | '/org/papierkorb'
export const orgAreas = {
  '/org': '',
  '/organisation': '',
  '/org/kunden': 'clients',
  '/org/aktivitaet': 'activity',
  '/org/team': 'team',
  '/org/guthaben': 'funds',
  '/org/rechnungen': 'invoices',
  '/org/berichte': 'reports',
  '/org/einstellungen': 'settings',
  '/org/papierkorb': 'trash',
} as const satisfies Record<OrgRoute, string>
export type WorkspaceRoute = Exclude<Route, Personal | OrgRoute | '/lauf'>
export const workspaceAreas = {
  '/uebersicht': '',
  '/audit': 'audit',
  '/action': 'actions',
  '/keywords': 'keywords',
  '/datenbank': 'keywords/library',
  '/keyword': 'keywords/k',
  '/ergebnisse': 'keywords/results',
  '/rankings': 'rankings',
  '/gebiet': 'local',
  '/backlinks': 'backlinks',
  '/wissen': 'knowledge',
  '/content': 'content',
  '/berichte': 'reports',
  '/freigaben': 'approvals',
  '/domain': 'domain',
  '/domains': 'competitors',
  '/ki/prompts': 'ai/prompts',
  '/ki/explorer': 'ai/explorer',
  '/ki/checker': 'ai/checker',
  '/ki/tracking': 'ai/tracking',
  '/ki/zitate': 'ai/citations',
  '/chat': 'chat',
  '/papierkorb': 'trash',
  '/einstellungen': 'settings',
} as const satisfies Record<WorkspaceRoute, string>
export const isOrgRoute = (route: Route): route is OrgRoute => route in orgAreas
export const isWorkspaceRoute = (route: Route): route is WorkspaceRoute => route in workspaceAreas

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
export const overviewTabs = words({
  besucher: 'visitors',
  ziele: 'goals',
  google: 'search',
  ki: 'ai',
  agenten: 'agents',
})
export const auditViews = words({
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
export const domainTabs: readonly string[] = ['opportunities', 'rankings', 'market', 'history', 'checks']
export const actionViews = words({
  vorschlaege: 'suggestions',
  wirkung: 'impact',
  meldungen: 'reports',
  laeufe: 'runs',
  agenten: 'agents',
  einrichtung: 'setup',
})
export const knowledgeViews = words({ note: 'notes', sources: 'sources', usage: 'usage' })
// The tabs of the backlinks and the lists of their opportunities.
export const backlinkTabs = {
  to(rest: Record<string, unknown>) {
    const { blView, blWin, ansicht, blTable } = rest
    delete rest.blView
    delete rest.blWin
    // Pages without links had an address of their own.
    if (ansicht === 'seiten') {
      delete rest.ansicht
      return ['opportunities', 'pages']
    }
    if (blView === 'chances')
      return ['opportunities', ...(blWin === 'lost' || blWin === 'pages' ? [blWin] : [])]
    // A list belongs to the tab of the links.
    return blView === 'links' || blTable ? ['links'] : []
  },
  from(tab: string | undefined, list: string | undefined, search: Record<string, unknown>) {
    if (tab === undefined) return true
    if (tab === 'links') search.blView = tab
    else if (tab === 'opportunities') search.blView = 'chances'
    else return false
    if (list === undefined) return true
    if (tab === 'links' || (list !== 'lost' && list !== 'pages')) return false
    search.blWin = list
    return true
  },
}
// Query names in English. Values keep their internal form.
export const queryNames = words({
  zeit: 'period',
  kunde: 'client',
  liste: 'sites',
  quelle: 'source',
  ansicht: 'view',
  s: 'section',
  dienst: 'service',
  ausloeser: 'trigger',
  zuordnung: 'assigned',
  odArea: 'family',
  odState: 'state',
  odAgents: 'agents',
  odFrom: 'since',
  modul: 'module',
  tgScope: 'scope',
  tgPath: 'under',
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
  adMonth: 'month',
  report: 'report',
  task: 'task',
  kwList: 'list',
  kwSort: 'sort',
  kwAsc: 'asc',
  kwText: 'q',
  kwOut: 'without',
  kwVolume: 'volume',
  kwTrend: 'trend',
  kwDifficulty: 'difficulty',
  kwCpc: 'cpc',
  kwIntent: 'intent',
  kwWords: 'words',
  kwFrom: 'src',
  kwTopic: 'topic',
  tcLook: 'results',
  tcSort: 'topicsort',
  tcText: 'topicname',
  tcStep: 'step',
  cvStep: 'chapter',
  tcVolume: 'demand',
  tcDifficulty: 'effort',
  tcOpen: 'cluster',
  kwWord: 'word',
  kwShow: 'quick',
  kwMatch: 'match',
  kwModel: 'model',
  tpModels: 'models',
  kwOrder: 'purchase',
  kwPrompt: 'prompt',
  kwSize: 'rows',
  trShow: 'only',
  trSort: 'sequence',
  trText: 'phrase',
  trLayout: 'as',
  dcList: 'collection',
  dcText: 'target',
  dcKind: 'targets',
  dcAuthority: 'authority',
  dcTraffic: 'visitors',
  dcSpam: 'spam',
  dcSort: 'ordering',
  dcLayout: 'display',
  arPlace: 'spot',
  lpBusiness: 'business',
  lpAgainst: 'beside',
  lpShow: 'reviews',
  lpText: 'mentions',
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
  rkLoss: 'lost',
  rkLossAt: 'at',
  rkLossKind: 'decline',
  rkLossSort: 'sorting',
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
  kbQuestion: 'isquestion',
  kbSerp: 'resulttype',
  kbData: 'nodata',
  kbVolume: 'searches',
  kbDifficulty: 'kd',
  kbPriority: 'priority',
  kbPosition: 'ranked',
  kbCurrency: 'currency',
  kbCpc: 'click',
  kbPotential: 'potential',
  kbMomentum: 'momentum',
  kbCompetition: 'competition',
  kbAi: 'airequests',
  kbView: 'saved',
  kbPlace: 'town',
  kbLocal: 'local',
  kbLocalState: 'localstate',
  kbSupplier: 'supplier',
  blDomain: 'of',
  blTable: 'table',
  blSort: 'column',
  blText: 'find',
  blSize: 'limit',
  blAt: 'asof',
  blBand: 'strength',
  blKind: 'linktype',
  blPlace: 'placement',
  blOrigin: 'known',
  blOpen: 'open',
  ztOrigin: 'channel',
  ztSource: 'assistant',
  ztKind: 'links',
  ztOwner: 'owner',
  ztText: 'address',
  ztSort: 'sorted',
  ztSize: 'lines',
  ztItem: 'linked',
  kfShow: 'result',
  kfText: 'question',
  kfSort: 'questionsort',
  kfSize: 'questions',
  kfOnly: 'demanded',
  kfBy: 'findsort',
  kfItem: 'candidate',
  glChannel: 'via',
  glFrom: 'start',
  glTo: 'end',
  glShow: 'figure',
  glUnit: 'unit',
  kiTopic: 'about',
  kiWithout: 'lacking',
  kiMark: 'marked',
  kiSort: 'arranged',
  spView: 'speed',
  spMetric: 'vital',
  spBeside: 'against',
  spText: 'pagepath',
  spShow: 'pages',
  spSort: 'speedsort',
  spSize: 'amount',
  cwShow: 'waiting',
  ixMove: 'change',
  ixAge: 'checked',
  ixText: 'contains',
  ixSort: 'ordered',
  ixSize: 'shown',
  doList: 'expand',
  doSort: 'arrange',
  doShow: 'subset',
  cpOpen: 'chosen',
  cpRel: 'versus',
  cpFrom: 'basis',
  cpSort: 'rankedby',
  cpRivals: 'opponents',
  cpMin: 'atleast',
  cpHidden: 'hidden',
  cpMetric: 'metric',
  cpScale: 'scale',
  cpGroup: 'grouping',
  cpHost: 'competitor',
  cpTopic: 'articletopic',
  cpShow: 'articles',
  cpFind: 'articlesearch',
  cpOrder: 'articlesby',
  coLook: 'look',
  coWhy: 'why',
  coAll: 'every',
  coSort: 'sortkey',
  coSize: 'rowcount',
  coPart: 'part',
  binWho: 'who',
})

// Pages of the website settings that went away, with the page that took their place.
const formerSections = new Map([
  ['agents', 'access'],
  ['notifications', 'crawler'],
])
export const websiteSection = (section: string) => formerSections.get(section) ?? section

// Internal search keys that carry an object of a workspace. In the query the object
// appears by its number. A number that cannot be found keeps the identifier, so the
// view still answers "not available".
export function objectKind(route: Route, key: string): NumberKind | undefined {
  if (key === 'task') return 'package'
  if (key === 'marketDoc' || key === 'areaDoc' || key === 'linkDoc' || key === 'reportDoc')
    return 'document'
  if (key === 'report' || key === 'entry') {
    if (route === '/audit') return 'run'
    if (
      key === 'entry' &&
      ['/backlinks', '/domain', '/domains', '/wissen', '/berichte', '/ki/prompts'].includes(route)
    )
      return 'document'
  }
  return undefined
}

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

export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const text = (value: unknown) =>
  typeof value === 'string'
    ? value
    : typeof value === 'number' || typeof value === 'boolean'
      ? String(value)
      : undefined

// Connections and agent runs have no public number. Keep their full key across bookmarks.
function orderReference(raw: string) {
  const agent = raw.startsWith('agent:')
  const id = agent ? raw.slice(6) : raw
  if (!uuid.test(id)) return raw
  const bytes = id.replaceAll('-', '').match(/../g) ?? []
  const key = btoa(String.fromCharCode(...bytes.map((b) => parseInt(b, 16))))
  return (agent ? 'agent:' : '') + key.replaceAll('+', '-').replaceAll('/', '_').slice(0, 22)
}

export function orderIdentifier(value: string) {
  if (!/^(agent:)?[\w-]{22}$/.test(value)) return value
  const bytes = atob(value.slice(-22).replaceAll('-', '+').replaceAll('_', '/'))
  const hex = Array.from(bytes, (b) => b.charCodeAt(0).toString(16).padStart(2, '0')).join('')
  return value.slice(0, -22) + hex.replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5')
}

export function encodeQuery(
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
    else if (key === 'orderAgent' || key === 'receipt') value = orderReference(raw)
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
