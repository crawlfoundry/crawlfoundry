// The words of the address module: which area and which query name stands for which internal
// value. Only paths.ts reads and builds addresses with them.
import type { Route } from './context.ts'

export type Personal =
  | '/'
  | '/dashboard'
  | '/organisation/neu'
  | '/betreiber'
  | '/start'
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
  wirkung: 'impact',
  meldungen: 'reports',
  laeufe: 'runs',
  agenten: 'agents',
  einrichtung: 'setup',
})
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
  kbData: 'nodata',
  kbVolume: 'searches',
  kbDifficulty: 'kd',
  kbPriority: 'priority',
  kbPosition: 'ranked',
  kbCpc: 'click',
  kbPotential: 'potential',
  kbMomentum: 'momentum',
  kbCompetition: 'competition',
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
  ztOrigin: 'channel',
  ztSource: 'assistant',
  ztKind: 'links',
  ztOwner: 'owner',
  ztText: 'address',
  ztSort: 'sorted',
  ztSize: 'lines',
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
  cpRel: 'versus',
  cpMetric: 'metric',
  cpScale: 'scale',
  cpGroup: 'grouping',
  binWho: 'who',
})
