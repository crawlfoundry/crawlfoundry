import { createContext, useContext } from 'react'
import { z } from 'zod'
import { UrlOrder, UrlKind } from '@crawlfoundry/contracts/reader'
import { AuditCriterion } from '@crawlfoundry/contracts/audit-insights'
import { StructuredType } from '@crawlfoundry/contracts/evidence'
import { OrderCursor, OrderKind, OrderOrigin } from '@crawlfoundry/contracts/orders'
import { JobCursor, OperationState } from '@crawlfoundry/contracts/audit'
import {
  Criterion,
  KeywordStatus,
  ListName,
  Market,
  TagName,
  SavedViewName,
  LocalVolumeState,
} from '@crawlfoundry/contracts/keywords'
import { PlaceCode } from '@crawlfoundry/contracts/market-places'
import { CandidateSort } from '@crawlfoundry/contracts/keyword-discovery'
import { AnswerOrigin } from '@crawlfoundry/contracts/visibility-summary'
import { Assistant, CitationOwner, CitationSort } from '@crawlfoundry/contracts/visibility-citations'
import { DocumentReportType } from '@crawlfoundry/contracts/market-reports'
import { TargetLinkReportType, TargetReportType } from '@crawlfoundry/contracts/target-report'
import {
  RankFlag,
  RankingSort,
  RankMeasurement,
  Relation,
  SerpType,
} from '@crawlfoundry/contracts/rankings'
import { IndexAge, IndexMove } from '@crawlfoundry/contracts/index-monitor'
import { formerRange, ranges } from './period-range.ts'
import type { WorkspaceOverview, Dashboard } from '@crawlfoundry/contracts/audit'
import type { Tone } from '@crawlfoundry/ui'
import type { workspaceApi } from './api.ts'
import type { Feed } from './live.ts'
import type { Feature } from '@crawlfoundry/contracts/modules'
import type { Label, Locale, Translate } from './messages.ts'

const settingsAliases = new Map([
  ['benachrichtigungen', 'notifications'],
  ['agenten', 'agents'],
  ['zugriff', 'access'],
  ['verbindungen', 'connections'],
  ['allgemein', 'general'],
  ['exporte', 'exports'],
  ['archiv', 'archive'],
])
export const searchSchema = z.object({
  marketDoc: z.uuid().optional().catch('invalid'),
  areaDoc: z.uuid().optional().catch('invalid'),
  // Local rankings: Google Maps instead of organic results (path).
  arSurface: z.literal('maps').optional().catch(undefined),
  linkDoc: z.uuid().optional().catch('invalid'),
  // One saved additional module of the domain overview. Both values open it together.
  reportDoc: z.uuid().optional().catch('invalid'),
  modul: DocumentReportType.exclude([...TargetReportType.options, ...TargetLinkReportType.options])
    .optional()
    .catch(undefined),
  linkScope: z.enum(['domain', 'host', 'directory', 'page']).optional().catch(undefined),
  linkSort: z
    .enum([
      'from',
      'to',
      'anchor',
      'follow',
      'status',
      'first',
      'lost',
      'group',
      'total',
      'active',
      'new',
      'domains',
    ])
    .optional()
    .catch(undefined),
  // Backlinks: one list of the situation, its sort column, text search, page size
  // and an earlier day to read the situation as of (ADR 0010).
  // One folder or page of the checked domain, shared by domain overview and backlinks.
  tgScope: z.enum(['host', 'folder', 'page']).optional().catch(undefined),
  tgPath: z.string().max(600).optional().catch(undefined),
  blDomain: z.string().max(253).optional().catch(undefined),
  blTable: z.enum(['domains', 'links', 'anchors', 'pages']).optional().catch(undefined),
  blSort: z.string().max(20).optional().catch(undefined),
  blText: z.string().max(200).optional().catch(undefined),
  blSize: z.enum(['10', '25', '50', '100']).optional().catch(undefined),
  blAt: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .catch(undefined),
  // Competitor analysis: the view, the pair of a duel (path), the keyword comparison
  // and the metric of the history (ADR 0010).
  cpView: z.enum(['topics', 'keywords', 'duel']).optional().catch(undefined),
  // The tab of the domain overview (path).
  doTab: z.enum(['opportunities', 'rankings', 'market', 'history']).optional().catch(undefined),
  // A full list of the domain overview, its sort column (minus: descending) and
  // quick filter. Page and text filter use page and filter.
  doList: z
    .enum(['keywords', 'chances', 'pages', 'rivals', 'referrers', 'anchors', 'linkPages', 'gap'])
    .optional()
    .catch(undefined),
  doSort: z
    .string()
    .regex(/^-?[a-z]{1,16}$/i)
    .optional()
    .catch(undefined),
  doShow: z.enum(['top3', 'top10', 'new', 'up', 'down']).optional().catch(undefined),
  cpA: z.string().max(253).optional().catch(undefined),
  cpB: z.string().max(253).optional().catch(undefined),
  cpRel: z.enum(['gap', 'shared', 'weaker', 'stronger']).optional().catch(undefined),
  cpMetric: z
    .enum(['visibility', 'top10', 'position', 'traffic', 'keywords', 'paid', 'domains'])
    .optional()
    .catch(undefined),
  cpScale: z.enum(['log']).optional().catch(undefined),
  cpGroup: z.enum(['topic', 'list', 'term']).optional().catch(undefined),
  // Every page reads the value as one of the six fixed-day steps (period.ts), or the
  // calendar months of the stored reports.
  zeit: z.preprocess(
    (v) => (v === 'all' ? '30' : typeof v === 'number' ? String(v) : v),
    z.enum(['7', '28', '30', '60', '84', '90', '180', '365', '480', 'all']).optional().catch(undefined),
  ),
  auditLens: z
    .enum(['index', 'content', 'links', 'structure', 'issues', 'technical', 'directory'])
    .optional()
    .catch(undefined),
  auditCriterion: AuditCriterion.optional().catch(undefined),
  auditFolder: z.string().max(600).optional().catch(undefined),
  auditMap: z.enum(['graph', 'depth']).optional().catch(undefined),
  auditSpan: z.enum(['7d', '30d', '90d', '6m', '12m', '16m']).optional().catch(undefined),
  auditSide: z.enum(['in', 'out']).optional().catch(undefined),
  auditArea: z.enum(['navigation', 'footer', 'content']).optional().catch(undefined),
  auditSeverity: z.enum(['error', 'warning', 'info']).optional().catch(undefined),
  auditDetail: z
    .enum(['overview', 'findings', 'content', 'links', 'performance', 'structure', 'history'])
    .optional()
    .catch(undefined),
  // Rule set 13. The Site Audit's desktop view. Absent means mobile (ADR 0010).
  // Rankings read it the other way round: absent means desktop.
  device: z.enum(['desktop', 'mobile']).optional().catch(undefined),
  // The product-wide period of a page head (period-range.ts) and the comparison
  // with the previous period.
  range: z.preprocess(formerRange, z.enum(ranges).optional().catch(undefined)),
  compare: z.literal('1').optional().catch(undefined),
  quelle: z.enum(['b', 'g', 'a']).optional().catch(undefined),
  ansicht: z
    .enum([
      'websites',
      'jobs',
      'planned',
      'automation',
      'services',
      'history',
      'urls',
      'findings',
      'karten',
      'leistung',
      'index',
      'daten',
      'chancen',
      'seiten',
      'links',
      'statistik',
      'vergleich',
      'wettbewerber',
      'messungen',
      'keywords',
      'suchergebnisse',
      'bestand',
      'papierkorb',
    ])
    .optional()
    .catch(undefined),
  s: z.preprocess(
    (v) => (typeof v === 'string' ? (settingsAliases.get(v) ?? v) : v),
    z
      .enum([
        'general',
        'notifications',
        'agents',
        'crawler',
        'access',
        'account',
        'operator',
        'modules',
        'connections',
        'exports',
        'archive',
        'github',
        'security',
        'providers',
        'payments',
        'system',
        'users',
        'organizations',
        'connect',
        'registration',
      ])
      .optional()
      .catch(undefined),
  ),
  cursor: z.string().max(80).optional().catch('invalid'),
  rule: z.string().max(40).optional().catch('invalid'),
  report: z.string().optional().catch('invalid'),
  url: z.string().optional().catch('invalid'),
  order: UrlOrder.optional().catch(undefined),
  direction: z.enum(['asc', 'desc']).optional().catch(undefined),
  kind: UrlKind.optional().catch(undefined),
  page: z.coerce.number().int().min(1).max(10000).optional().catch(undefined),
  org: z.string().max(64).optional().catch(undefined),
  // The page of one client, and all websites of the dashboard without clients.
  kunde: z.uuid().optional().catch(undefined),
  liste: z.literal('all').optional().catch(undefined),
  filter: z.string().max(64).optional().catch(undefined),
  markup: StructuredType.optional().catch(undefined),
  status: z.string().max(30).optional().catch(undefined),
  site: z.string().optional().catch('invalid'),
  task: z.string().optional().catch('invalid'),
  dienst: OrderKind.optional().catch(undefined),
  ausloeser: OrderOrigin.optional().catch(undefined),
  zuordnung: z.literal('mine').optional().catch(undefined),
  position: z.union([JobCursor, OrderCursor]).optional().catch(undefined),
  job: z.string().optional().catch('invalid'),
  tab: z.enum(['besucher', 'google', 'ki', 'agenten']).optional().catch(undefined),
  google: z
    .union([z.uuid(), z.literal('cancelled'), z.literal('failed')])
    .optional()
    .catch(undefined),
  // The return from GitHub (repository-connect.tsx).
  github: z.enum(['choose', 'ready', 'failed', 'taken']).optional().catch(undefined),
  entry: z.string().max(64).optional().catch('invalid'),
  term: z.string().optional().catch('invalid'),
  // Google index of the website: the kind of change, the age of the check, text,
  // sort column (minus: descending) and page size. The status uses status.
  ixMove: IndexMove.optional().catch(undefined),
  ixAge: IndexAge.optional().catch(undefined),
  ixText: z.string().max(200).optional().catch(undefined),
  ixSort: z
    .string()
    .regex(/^-?(clicks|path|checked|since)$/)
    .optional()
    .catch(undefined),
  ixSize: z.enum(['25', '50', '100']).optional().catch(undefined),
  rivals: z.string().max(1280).optional().catch(undefined),
  origin: z.enum(['research', 'tracking', 'database']).optional().catch(undefined),
  action: z.enum(['plan', 'wirkung', 'laeufe', 'agenten', 'einrichtung']).optional().catch(undefined),
  kwPreset: z.enum(['standard', 'potenzial', 'ranking']).optional().catch(undefined),
  kwFilter: z
    .enum(['tracked', 'untracked', 'missing', 'easy', 'top3', 'top10', 'up', 'down', 'new'])
    .optional()
    .catch(undefined),
  kwGoal: z.coerce.number().int().min(1).max(10).optional().catch(undefined),
  // Keyword research (keyword discovery): run number in the path, view and filters
  // in the query (ADR 0010).
  kwRun: z.coerce.number().int().min(1).max(2147483647).optional().catch(undefined),
  kwList: z.enum(['questions', 'topics', 'ai']).optional().catch(undefined),
  kwSort: CandidateSort.optional().catch(undefined),
  kwAsc: z.literal('1').optional().catch(undefined),
  kwText: z.string().max(400).optional().catch(undefined),
  // Ranges "from-to" with either side open, lists comma separated.
  kwOut: z.string().max(400).optional().catch(undefined),
  kwVolume: z
    .string()
    .regex(/^\d{0,11}-\d{0,11}$/)
    .optional()
    .catch(undefined),
  kwDifficulty: z
    .string()
    .regex(/^\d{0,3}-\d{0,3}$/)
    .optional()
    .catch(undefined),
  kwCpc: z
    .string()
    .regex(/^\d{0,9}-\d{0,9}$/)
    .optional()
    .catch(undefined),
  kwWords: z
    .string()
    .regex(/^\d{0,2}-\d{0,2}$/)
    .optional()
    .catch(undefined),
  kwIntent: z
    .string()
    .regex(/^[a-z,]{1,80}$/)
    .optional()
    .catch(undefined),
  kwFrom: z
    .string()
    .regex(/^[a-z_,]{1,200}$/)
    .optional()
    .catch(undefined),
  // One or several topics of the run, comma separated.
  kwTopic: z
    .string()
    .regex(/^[0-9a-f]{16}(,[0-9a-f]{16}){0,19}$/)
    .optional()
    .catch(undefined),
  kwWord: z.string().max(20).optional().catch(undefined),
  kwShow: z.enum(['new', 'questions', 'ai', 'easy', 'volume']).optional().catch(undefined),
  // How kwText compares: the phrase begins with it or equals it. Else it contains it.
  kwMatch: z.enum(['starts', 'exact']).optional().catch(undefined),
  // Only the rows one purchase delivered.
  kwOrder: z.uuid().toLowerCase().optional().catch(undefined),
  // AI searches: chosen model and prompt columns by their position.
  kwModel: z
    .string()
    .regex(/^[0-9,]{1,40}$/)
    .optional()
    .catch(undefined),
  kwPrompt: z
    .string()
    .regex(/^[0-9,]{1,80}$/)
    .optional()
    .catch(undefined),
  kwSize: z.coerce
    .number()
    .pipe(z.union([z.literal(25), z.literal(50), z.literal(100)]))
    .optional()
    .catch(undefined),
  kwMarket: Market.shape.market.optional().catch(undefined),
  kwLanguage: Market.shape.language.optional().catch(undefined),
  kwDevice: Market.shape.device.optional().catch(undefined),
  kwLocation: Market.shape.location.unwrap().optional().catch(undefined),
  // AI citations: origin of the answers, assistant, kind of link, group, search and table.
  ztView: z.literal('domains').optional().catch(undefined),
  ztOrigin: AnswerOrigin.optional().catch(undefined),
  ztSource: Assistant.optional().catch(undefined),
  ztKind: z.literal('read').optional().catch(undefined),
  ztOwner: CitationOwner.optional().catch(undefined),
  ztText: z.string().max(200).optional().catch(undefined),
  ztSort: CitationSort.optional().catch(undefined),
  ztSize: z.enum(['25', '50', '100']).optional().catch(undefined),
  // Rankings table: quick filter, sort, page size and column filters (ADR 0010).
  rkShow: z
    .enum(['top10', 'up', 'down', 'new', 'lost', 'flagged', 'notFound'])
    .optional()
    .catch(undefined),
  rkSort: RankingSort.optional().catch(undefined),
  rkSize: z.coerce
    .number()
    .pipe(z.union([z.literal(10), z.literal(25), z.literal(50), z.literal(100)]))
    .optional()
    .catch(undefined),
  // Several values of one column separated by "|", "~" stands for national or no topic.
  rkTag: z.string().max(800).optional().catch(undefined),
  rkUrl: z.string().max(200).optional().catch(undefined),
  rkNoUrl: z.string().max(200).optional().catch(undefined),
  rkPos: z
    .string()
    .regex(/^\d{0,3}-\d{0,3}$/)
    .optional()
    .catch(undefined),
  rkDelta: z
    .string()
    .regex(/^(-?\d{1,2})?_(-?\d{1,2})?$/)
    .optional()
    .catch(undefined),
  rkFlag: RankFlag.optional().catch(undefined),
  rkMeasured: RankMeasurement.optional().catch(undefined),
  rkLayout: z.enum(['heatmap', 'streuung']).optional().catch(undefined),
  rkGroup: z.enum(['verzeichnisse', 'themen']).optional().catch(undefined),
  rkGroupSort: z
    .enum(['keywords', 'position', 'change', 'volume', 'traffic', 'name'])
    .optional()
    .catch(undefined),
  rkCPage: z.coerce.number().int().min(1).max(10000).optional().catch(undefined),
  rkFeature: SerpType.optional().catch(undefined),
  rkChanged: z.literal('1').optional().catch(undefined),
  rkRelation: Relation.optional().catch(undefined),
  rkConflict: z.literal('1').optional().catch(undefined),
  rkPlace: z.string().max(800).optional().catch(undefined),
  rkTopic: z.string().max(800).optional().catch(undefined),
  rnDepth: z.coerce.number().int().min(1).max(100).optional().catch(undefined),
  // Keyword database view, columns and filters.
  kwPage: z.coerce.number().int().min(1).max(10000).optional().catch(undefined),
  kbMode: z.enum(['matrix', 'topics', 'board']).optional().catch(undefined),
  kbSort: Criterion.optional().catch(undefined),
  kbAsc: z.literal('1').optional().catch(undefined),
  kbSize: z.coerce.number().int().min(5).max(100).optional().catch(undefined),
  kbCols: z.string().max(400).optional().catch(undefined),
  kbList: ListName.optional().catch(undefined),
  kbStatus: KeywordStatus.optional().catch(undefined),
  kbTag: TagName.optional().catch(undefined),
  // Several values: intents and priorities with commas, topics with "|" ("~": none).
  kbIntent: z
    .string()
    .regex(/^[a-z,]{1,80}$/)
    .optional()
    .catch(undefined),
  kbTopic: z.string().max(3400).optional().catch(undefined),
  kbPriority: z
    .string()
    .regex(/^[a-z,]{1,40}$/)
    .optional()
    .catch(undefined),
  kbData: z.literal('missing').optional().catch(undefined),
  // Ranges as from-to, either side may be empty.
  kbVolume: z
    .string()
    .regex(/^\d{0,11}-\d{0,11}$/)
    .optional()
    .catch(undefined),
  kbDifficulty: z
    .string()
    .regex(/^\d{0,3}-\d{0,3}$/)
    .optional()
    .catch(undefined),
  // "none": keywords without a position.
  kbPosition: z
    .string()
    .regex(/^(?:none|\d{0,3}-\d{0,3})$/)
    .optional()
    .catch(undefined),
  // In cents.
  kbCpc: z
    .string()
    .regex(/^\d{0,9}-\d{0,9}$/)
    .optional()
    .catch(undefined),
  kbPotential: z
    .string()
    .regex(/^\d{0,11}-\d{0,11}$/)
    .optional()
    .catch(undefined),
  // Change in percent, either side may be negative.
  kbMomentum: z
    .string()
    .regex(/^(?:-?\d{1,7})?-(?:-?\d{1,7})?$/)
    .optional()
    .catch(undefined),
  kbCompetition: z
    .string()
    .regex(/^\d{0,3}-\d{0,3}$/)
    .optional()
    .catch(undefined),
  kbView: SavedViewName.optional().catch(undefined),
  // The town whose search volume stands beside the national one, by its number.
  kbPlace: z.coerce.number().pipe(PlaceCode).optional().catch(undefined),
  kbLocal: z
    .string()
    .regex(/^\d{0,11}-\d{0,11}$/)
    .optional()
    .catch(undefined),
  kbLocalState: LocalVolumeState.optional().catch(undefined),
  // A check of any domain by its number inside the paying organization (path).
  check: z.coerce.number().int().min(1).max(2147483647).optional().catch(undefined),
  tool: z.enum(['keywords', 'prompts', 'links', 'check', 'checker']).optional().catch(undefined),
  from: z.enum(['jobs', 'history', 'organization', 'action', 'activity']).optional().catch(undefined),
  // Coming back from the page of a payment provider: the purchase, or that it was left.
  payment: z
    .union([z.uuid(), z.literal('cancelled')])
    .optional()
    .catch(undefined),
  // Coming from a connected installation to top up. It names the link that leads back.
  connect: z.uuid().optional().catch(undefined),
})
export type Search = z.infer<typeof searchSchema>
// The dashboard address holds two areas: "All jobs" (jobs, planned) and the
// dashboard itself (websites, services). Title, tabs and navigation follow this.
export const jobsArea = (ansicht: Search['ansicht']) => ansicht === 'jobs' || ansicht === 'planned'
export const routes = [
  '/',
  '/dashboard',
  '/organisation',
  '/organisation/neu',
  '/org',
  '/org/kunden',
  '/org/aktivitaet',
  '/org/team',
  '/org/guthaben',
  '/org/rechnungen',
  '/org/berichte',
  '/betreiber',
  '/start',
  '/einladung',
  '/passwort',
  '/adresse',
  '/oauth/authorize',
  '/verbinden',
  '/konto',
  '/org/einstellungen',
  '/uebersicht',
  '/audit',
  '/action',
  '/lauf',
  '/keywords',
  '/datenbank',
  '/keyword',
  '/rankings',
  '/gebiet',
  '/backlinks',
  '/wissen',
  '/content',
  '/berichte',
  '/domain',
  '/domains',
  '/ki/prompts',
  '/ki/explorer',
  '/ki/checker',
  '/ki/tracking',
  '/ki/zitate',
  '/tools',
  '/einstellungen',
] as const
export type Route = (typeof routes)[number]
export const pageTitles = {
  '/': 'dashboard',
  '/dashboard': 'dashboard',
  '/organisation': 'organization',
  '/organisation/neu': 'orgNew',
  '/org': 'orgHome',
  '/org/kunden': 'orgClients',
  '/org/aktivitaet': 'orgActivity',
  '/org/team': 'orgTeam',
  '/org/guthaben': 'orgFunds',
  '/org/rechnungen': 'ciTitle',
  '/org/berichte': 'orgCustomerReports',
  '/betreiber': 'adArea',
  '/start': 'osTitle',
  '/einladung': 'orgInvitation',
  '/passwort': 'rsTitle',
  '/adresse': 'emTitle',
  '/oauth/authorize': 'oauthTitle',
  '/verbinden': 'cnAsk',
  '/konto': 'settings',
  '/org/einstellungen': 'settings',
  '/uebersicht': 'overview',
  '/audit': 'audit',
  '/action': 'acTitle',
  '/lauf': 'run',
  '/einstellungen': 'settings',
  '/keywords': 'keywordResearch',
  '/datenbank': 'keywordLibrary',
  '/keyword': 'kwDetails',
  '/rankings': 'rankings',
  '/gebiet': 'arTitle',
  '/backlinks': 'blTitle',
  '/wissen': 'knTitle',
  '/content': 'ctTitle',
  '/berichte': 'rpTitle',
  '/domain': 'domainOverview',
  '/domains': 'competition',
  '/ki/prompts': 'aiPrompts',
  '/ki/explorer': 'aiExplorer',
  '/ki/checker': 'aiCheck',
  '/ki/tracking': 'visibility',
  '/ki/zitate': 'ztTitle',
  '/tools': 'tools',
} as const satisfies Record<Route, Label>
export const optionalPages: Partial<Record<Route, Feature>> = {
  '/domain': 'competition',
  '/keywords': 'keywords',
  '/datenbank': 'keywords',
  '/keyword': 'keywords',
  '/rankings': 'keywords',
  '/gebiet': 'keywords',
  '/backlinks': 'backlinks',
  '/wissen': 'knowledge',
  '/content': 'content',
  '/berichte': 'reports',
  '/domains': 'competition',
  '/ki/prompts': 'visibility',
  '/ki/explorer': 'visibility',
  '/ki/checker': 'visibility',
  '/ki/tracking': 'visibility',
  '/ki/zitate': 'visibility',
}
export type Go = (path: Route, search?: Search, replace?: boolean) => void
export type Shell = {
  t: Translate
  // SEO data is paid from the balance at Crawl Foundry, prices show in euros.
  linked: boolean
  locale: Locale
  dark: boolean
  toggleTheme: () => void
  toggleLocale: () => void
}
export type Page = Shell & {
  client: ReturnType<typeof workspaceApi>
  filterText: string
  setFilterText: (text: string, target?: '/datenbank' | '/keywords', website?: WorkspaceOverview) => void
  // Without archived websites, except an open one. They are read only.
  data: Dashboard
  archived: WorkspaceOverview[]
  site: WorkspaceOverview
  path: Route
  search: Search
  go: Go
  feed: Feed
  generation: number
  connected: boolean
  // A demo instance: sign-in picks a demo role instead of a password.
  demo: boolean
  // This service sells to self-hosted installations of its customers.
  sellsConnect: boolean
  // This installation buys through a former pairing, which has no Connect page.
  formerConnect: boolean
  openSite: (site: WorkspaceOverview, path?: Route, query?: Search) => void
  // The readable address of a view for real links (paths.ts). Use it for href,
  // copy and new-tab targets. go and openSite remain the way to navigate.
  href: (path: Route, search?: Search) => string
}
export type SessionPage = Omit<Page, 'client' | 'site' | 'filterText' | 'setFilterText'> & {
  site?: WorkspaceOverview
}
export const SessionContext = createContext<SessionPage | null>(null)
export function useSessionPage() {
  const area = useContext(SessionContext)
  const page = useContext(PageContext)
  if (!area && !page) throw new Error('Missing session')
  return area ?? page!
}
export const PageContext = createContext<Page | null>(null)
export function usePage() {
  const value = useContext(PageContext)
  if (!value) throw new Error('Missing page context')
  return value
}
export function displayDate(timestamp: number | undefined, locale: Locale) {
  return timestamp === undefined
    ? '–'
    : new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(timestamp)
}
export function elapsed(start: number, end: number, locale: string) {
  const ms = end - start
  if (ms < 0) return '–'
  if (ms < 1000) return ms.toLocaleString(locale) + ' ms'
  if (ms < 60000) return (ms / 1000).toLocaleString(locale, { maximumFractionDigits: 2 }) + ' s'
  return (
    Math.floor(ms / 60000).toLocaleString(locale) +
    ' min ' +
    Math.floor((ms % 60000) / 1000).toLocaleString(locale) +
    ' s'
  )
}
export const statusTone: Record<OperationState, Tone> = {
  queued: 'neutral',
  running: 'teal',
  completed: 'teal',
  cancelled: 'neutral',
  acceptance_unknown: 'amber',
  blocked: 'red',
  failed: 'red',
  unresolved: 'red',
}
export function isBlocked(status: OperationState) {
  return statusTone[status] === 'red' || status === 'acceptance_unknown'
}
export const underway = (status: OperationState) => status === 'queued' || status === 'running'
export function jobCount(site: WorkspaceOverview, condition: (status: OperationState) => boolean) {
  if (!site.counts) return site.operations.filter((op) => condition(op.status)).length
  return OperationState.options.reduce(
    (n, status) => n + (condition(status) ? (site.counts?.[status] ?? 0) : 0),
    0,
  )
}
export function groups(sites: WorkspaceOverview[]) {
  const result = new Map<string, WorkspaceOverview[]>()
  for (const site of sites) {
    const list = result.get(site.organizationId) ?? []
    list.push(site)
    result.set(site.organizationId, list)
  }
  return [...result.values()].flatMap((list) =>
    list[0] ? [{ org: list[0].organizationId, name: list[0].organization, sites: list }] : [],
  )
}
