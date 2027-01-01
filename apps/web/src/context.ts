import { createContext, useContext } from 'react'
import { z } from 'zod'
import { OpportunityReason } from '@crawlfoundry/contracts/agent/content'
import { UrlOrder, UrlKind } from '@crawlfoundry/contracts/reader'
import { BacklinkOrigin, LinkKind, LinkPlace } from '@crawlfoundry/contracts/backlinks'
import { AuditCriterion } from '@crawlfoundry/contracts/audit-insights'
import { TrashWho } from '@crawlfoundry/contracts/trash'
import { StructuredType } from '@crawlfoundry/contracts/evidence'
import {
  AgentCounts,
  OrderAgentFilter,
  OrderCursor,
  OrderKind,
  OrderOrigin,
  OrderService,
} from '@crawlfoundry/contracts/orders'
import { RunState } from '@crawlfoundry/contracts/runs'
import { JobCursor, OperationState } from '@crawlfoundry/contracts/audit'
import {
  Criterion,
  ClickCurrency,
  KeywordStatus,
  ListName,
  Market,
  TagName,
  SavedViewName,
  LocalVolumeState,
} from '@crawlfoundry/contracts/keywords'
import { PlaceCode } from '@crawlfoundry/contracts/market-places'
import { DataSupplier } from '@crawlfoundry/contracts/data-suppliers'
import { CandidateKey, CandidateSort } from '@crawlfoundry/contracts/keyword-discovery'
import { Topic } from '@crawlfoundry/contracts/visibility'
import { studyFields } from './competitor-study-fields.ts'
import { TrendsInput } from '@crawlfoundry/contracts/agent/search-trends'
import { CheckQuery, ListingKey, ReviewShow, TrendShow } from '@crawlfoundry/contracts/evaluations'
import { CheckList } from '@crawlfoundry/contracts/agent/bulk-checks'
import { SearchTerm } from '@crawlfoundry/contracts/agent/common'
import { TopicSort } from '@crawlfoundry/contracts/research'
import { AnswerOrigin } from '@crawlfoundry/contracts/visibility-summary'
import { CitationOwner } from '@crawlfoundry/contracts/visibility-citations'
import {
  AssistantKey,
  MeasuredQuestionSort,
  MeasuredSourceSort,
} from '@crawlfoundry/contracts/visibility-measured'
import { DocumentReportType } from '@crawlfoundry/contracts/market-reports'
import { TargetLinkReportType, TargetReportType } from '@crawlfoundry/contracts/target-report'
import {
  LossKind,
  RankFlag,
  RankingSort,
  RankMeasurement,
  Relation,
  SerpType,
} from '@crawlfoundry/contracts/rankings'
import { GoogleReason } from '@crawlfoundry/contracts/provider-settings'
import { BingOutcome } from '@crawlfoundry/contracts/bing'
import { GoogleProvider } from '@crawlfoundry/contracts/google'
import { SpeedPageShow } from '@crawlfoundry/contracts/chrome-speed'
import { IndexAge, IndexMove } from '@crawlfoundry/contracts/index-monitor'
import { goalMeasures } from '@crawlfoundry/contracts/visitor-goals'
import { coreMetrics } from '@crawlfoundry/contracts/vitals'
import { formerRange, rankingRanges } from './period-range.ts'
import { allSetups } from './setup-words.ts'
import type { WorkspaceOverview, Dashboard } from '@crawlfoundry/contracts/audit'
import type { Tone } from '@crawlfoundry/ui'
import type { workspaceApi } from './api.ts'
import type { Feed } from './live.ts'
import type { Feature } from '@crawlfoundry/contracts/modules'
import type { Label, Locale, Translate } from './messages.ts'
import type { Theme } from '@crawlfoundry/contracts/session'

// The programs a person can connect, as the address names them (program-guide.ts).
export const guideWords = [
  'claude',
  'claude-code',
  'chatgpt',
  'codex',
  'grok-build',
  'antigravity',
  'own',
] as const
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
  // Local rankings: Google Maps or the business profiles instead of organic results (path).
  arSurface: z.enum(['maps', 'profiles']).optional().catch(undefined),
  // The place whose keywords the list shows, by the beginning of its key.
  arPlace: z
    .string()
    .regex(/^[0-9a-f]{8}$/)
    .optional()
    .catch(undefined),
  linkDoc: z.uuid().optional().catch('invalid'),
  chat: z.uuid().optional().catch('invalid'),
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
  // The tab of the area and the list of its opportunities (path).
  blView: z.enum(['links', 'chances']).optional().catch(undefined),
  blWin: z.enum(['lost', 'pages']).optional().catch(undefined),
  // Further filters of a list: authority by tens, kind and place of a link and its source.
  blBand: z
    .enum(['0', '10', '20', '30', '40', '50', '60', '70', '80', '90'])
    .optional()
    .catch(undefined),
  blKind: LinkKind.optional().catch(undefined),
  blPlace: LinkPlace.optional().catch(undefined),
  blOrigin: BacklinkOrigin.optional().catch(undefined),
  // The row whose links stand beside the list.
  blOpen: z.string().max(1000).optional().catch(undefined),
  // Competitor analysis: the view, the pair of a duel (path), the keyword comparison
  // and the metric of the history (ADR 0010).
  ...studyFields,
  // The tab of the domain overview (path).
  doTab: z
    .enum(['opportunities', 'rankings', 'market', 'history', 'checks'])
    .optional()
    .catch(undefined),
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
  // The opened keyword of the gap.
  cpOpen: z.string().max(200).optional().catch(undefined),
  cpRel: z.enum(['gap', 'shared', 'weaker', 'stronger', 'onlyUs']).optional().catch(undefined),
  // The keyword comparison: the saved lists or the tracked keywords, the sort column,
  // the compared domains, how many of them at least and the hidden keywords instead.
  cpFrom: z.enum(['lists', 'tracked']).optional().catch(undefined),
  cpSort: z
    .enum(['phrase', 'volume', 'traffic', 'difficulty', 'rivals', 'position', 'distance'])
    .optional()
    .catch(undefined),
  cpRivals: z
    .string()
    .regex(/^[a-z0-9.,-]{1,2600}$/)
    .optional()
    .catch(undefined),
  cpMin: z.coerce.number().int().min(2).max(10).optional().catch(undefined),
  cpHidden: z.literal('1').optional().catch(undefined),
  cpMetric: z
    .enum(['visibility', 'top10', 'position', 'traffic', 'keywords', 'paid', 'domains'])
    .optional()
    .catch(undefined),
  cpScale: z.enum(['log']).optional().catch(undefined),
  cpGroup: z.enum(['topic', 'list', 'term']).optional().catch(undefined),
  // Content views and their filters.
  coView: z.enum(['planning', 'compare', 'comparisons']).optional().catch(undefined),
  comparison: z.coerce.number().int().min(1).max(2147483647).optional().catch(undefined),
  cvStep: z.coerce.number().int().min(1).max(4).optional().catch(undefined),
  coLook: z.literal('map').optional().catch(undefined),
  coWhy: OpportunityReason.optional().catch(undefined),
  coAll: z.literal('1').optional().catch(undefined),
  coSort: z
    .string()
    .regex(/^-?(potential|score|clicks|position|title)$/)
    .optional()
    .catch(undefined),
  coSize: z.coerce
    .number()
    .pipe(z.union([z.literal(10), z.literal(25), z.literal(50), z.literal(100)]))
    .optional()
    .catch(undefined),
  coPart: z
    .enum(['topics', 'intent', 'structure', 'readability', 'freshness', 'links', 'sources'])
    .optional()
    .catch(undefined),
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
  // Only the loading times of real visitors know all devices together.
  device: z.enum(['desktop', 'mobile', 'all']).optional().catch(undefined),
  // The product-wide period of a page head (period-range.ts) and what its figures compare
  // with (comparison.ts). Older addresses only knew the period before.
  range: z.preprocess(formerRange, z.enum(rankingRanges).optional().catch(undefined)),
  compare: z.preprocess(
    (v) => (String(v) === '1' ? 'previous' : v),
    z.enum(['previous', 'year', 'none']).optional().catch(undefined),
  ),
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
      'rueckgaenge',
      'bestand',
      'papierkorb',
      'schluessel',
      'list',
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
        'tracking',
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
        'figures',
        'runs',
        'sales',
        'mode',
        'services',
        'sources',
        'legal',
        'website',
        'finish',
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
  // The jobs of one service, in one state, and the runs of agents by what they need.
  odArea: OrderService.optional().catch(undefined),
  odState: RunState.optional().catch(undefined),
  odAgents: AgentCounts.keyof().optional().catch(undefined),
  odFrom: z.coerce.number().int().min(0).max(8_640_000_000_000_000).optional().catch(undefined),
  orderAgent: OrderAgentFilter.optional().catch(undefined),
  receipt: z.uuid().optional().catch(undefined),
  position: z.union([JobCursor, OrderCursor]).optional().catch(undefined),
  job: z.string().optional().catch('invalid'),
  // budget: only on the page of a client.
  tab: z.enum(['besucher', 'ziele', 'google', 'ki', 'agenten', 'budget']).optional().catch(undefined),
  // The return from Google (connect-visit.ts).
  reason: GoogleReason.optional().catch(undefined),
  google: z
    .union([z.uuid(), z.enum(['partial', 'cancelled', 'failed'])])
    .optional()
    .catch(undefined),
  missing: GoogleProvider.optional().catch(undefined),
  // The return from Bing (connect-visit.ts).
  bing: BingOutcome.optional().catch(undefined),
  // The return from GitHub (repository-connect.tsx).
  github: z
    .enum(['choose', 'ready', 'failed', 'taken', 'cancelled', 'invite', 'empty', 'requested', 'saved'])
    .optional()
    .catch(undefined),
  entry: z.string().max(64).optional().catch('invalid'),
  // The program whose guide is open in the settings of an organization.
  guide: z.enum(guideWords).optional().catch(undefined),
  // The guided setup the operator has open, and the page inside its first open step.
  setup: z.enum(allSetups).optional().catch(undefined),
  // The month of the operator's bill.
  adMonth: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .optional()
    .catch(undefined),
  sheet: z.coerce.number().int().min(2).max(9).optional().catch(undefined),
  // The number of a connected program in the settings of its organization.
  agent: z.coerce.number().int().min(1).max(2147483647).optional().catch(undefined),
  term: z.string().optional().catch('invalid'),
  // Goals: the channel as its source names it, a part of the period, what the course shows and
  // whether in days or weeks.
  glChannel: z.string().trim().min(1).max(100).optional().catch(undefined),
  glFrom: z.iso.date().optional().catch(undefined),
  glTo: z.iso.date().optional().catch(undefined),
  glShow: z.enum(goalMeasures).optional().catch(undefined),
  glUnit: z.enum(['day', 'week']).optional().catch(undefined),
  // A result page (its phrase is term): its course over the months, or against the own page.
  rsView: z.enum(['history', 'compare']).optional().catch(undefined),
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
  // Loading times: lab or real visitors, the chosen value and the list of pages.
  spView: z.enum(['lab', 'real']).optional().catch(undefined),
  spMetric: z.enum(coreMetrics).optional().catch(undefined),
  // What the comparison with competitors shows instead of their loading times.
  spBeside: z.enum(['pages']).optional().catch(undefined),
  spText: z.string().max(200).optional().catch(undefined),
  spShow: SpeedPageShow.optional().catch(undefined),
  // Changes with an open step, on their way to the click.
  cwShow: z.enum(['report', 'google']).optional().catch(undefined),
  spSort: z
    .string()
    .regex(/^-?(path|lcp|inp|cls|change|clicks)$/)
    .optional()
    .catch(undefined),
  spSize: z.enum(['25', '50', '100']).optional().catch(undefined),
  rivals: z.string().max(1280).optional().catch(undefined),
  origin: z.enum(['research', 'tracking', 'database']).optional().catch(undefined),
  action: z
    .enum(['plan', 'vorschlaege', 'wirkung', 'meldungen', 'laeufe', 'agenten', 'einrichtung'])
    .optional()
    .catch(undefined),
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
  // Another view of keyword research (path). Search trends have a quick filter, a sort, a text
  // filter and a schedule instead of the table.
  kwView: z.literal('trends').optional().catch(undefined),
  trShow: TrendShow.optional().catch(undefined),
  trSort: TrendsInput.shape.sort.catch(undefined),
  trText: z.string().max(200).optional().catch(undefined),
  trLayout: z.literal('schedule').optional().catch(undefined),
  // The checks of many domains: list, words, conditions, order and view.
  dcList: CheckList.optional().catch(undefined),
  dcText: SearchTerm.optional().catch(undefined),
  dcKind: z.enum(['domain', 'page']).optional().catch(undefined),
  dcAuthority: z.coerce.number().int().min(0).max(100).optional().catch(undefined),
  dcTraffic: z.coerce.number().int().min(0).max(1_000_000_000).optional().catch(undefined),
  dcSpam: z.coerce.number().int().min(0).max(100).optional().catch(undefined),
  dcSort: CheckQuery.shape.sort.catch(undefined),
  dcLayout: z.literal('cloud').optional().catch(undefined),
  // Business profiles: the chosen listing and those beside it (listingKey), which reviews and a
  // word in them.
  lpBusiness: ListingKey.optional().catch(undefined),
  lpAgainst: z
    .string()
    .regex(/^[cp][\w-]{1,255}(?:,[cp][\w-]{1,255}){0,3}$/)
    .optional()
    .catch(undefined),
  lpShow: ReviewShow.exclude(['open']).optional().catch(undefined),
  lpText: SearchTerm.optional().catch(undefined),
  kwSort: CandidateSort.optional().catch(undefined),
  kwAsc: z.literal('1').optional().catch(undefined),
  kwText: z.string().max(400).optional().catch(undefined),
  // Ranges "from-to" with either side open, lists comma separated.
  kwOut: z.string().max(400).optional().catch(undefined),
  kwTrend: z
    .string()
    .regex(/^(?:-?\d{1,15})?\.\.(?:-?\d{1,15})?$/)
    .optional()
    .catch(undefined),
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
  // One or several topics of the run, comma separated. "none" stands for no topic.
  kwTopic: z
    .string()
    .regex(/^(?:none|[0-9a-f]{16})(?:,(?:none|[0-9a-f]{16})){0,19}$/)
    .optional()
    .catch(undefined),
  // The run shows its topics until its keywords are asked for: order, search, next steps, ranges
  // and the open topic.
  tcLook: z.enum(['topics', 'keywords']).optional().catch(undefined),
  tcSort: TopicSort.optional().catch(undefined),
  tcText: SearchTerm.optional().catch(undefined),
  tcStep: z
    .string()
    .regex(/^[a-z_,]{1,100}$/)
    .optional()
    .catch(undefined),
  tcVolume: z
    .string()
    .regex(/^\d{0,11}-\d{0,11}$/)
    .optional()
    .catch(undefined),
  tcDifficulty: z
    .string()
    .regex(/^\d{0,3}-\d{0,3}$/)
    .optional()
    .catch(undefined),
  tcOpen: z
    .string()
    .regex(/^[0-9a-f]{16}$/)
    .optional()
    .catch(undefined),
  kwWord: z.string().max(20).optional().catch(undefined),
  kwShow: z
    .enum(['chances', 'new', 'questions', 'ai', 'shared', 'easy', 'volume', 'hidden'])
    .optional()
    .catch(undefined),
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
  // Where the answers of the website overview come from.
  ztOrigin: AnswerOrigin.optional().catch(undefined),
  // AI visibility: the one assistant its figures are about.
  ztSource: AssistantKey.optional().catch(undefined),
  // Its questions: which ones, search and table. The open question is the entry.
  kfShow: z.enum(['missing', 'won', 'lost', 'open', 'paused']).optional().catch(undefined),
  kfText: z.string().max(200).optional().catch(undefined),
  kfSort: MeasuredQuestionSort.optional().catch(undefined),
  kfSize: z.enum(['10', '50', '100']).optional().catch(undefined),
  // Finding new questions (path). The run is kwRun, the open question goes by its key.
  kfView: z.literal('find').optional().catch(undefined),
  kfOnly: z.literal('demand').optional().catch(undefined),
  kfBy: z
    .enum(['question', '-question', 'volume', '-volume', 'trend', '-trend', 'ai', '-ai'])
    .optional()
    .catch(undefined),
  kfItem: CandidateKey.optional().catch(undefined),
  // Its sources: pages or websites, kind of link, group, search and table, and the open one.
  ztView: z.literal('domains').optional().catch(undefined),
  ztKind: z.literal('read').optional().catch(undefined),
  ztOwner: CitationOwner.optional().catch(undefined),
  ztText: z.string().max(200).optional().catch(undefined),
  ztSort: MeasuredSourceSort.optional().catch(undefined),
  ztSize: z.enum(['25', '50', '100']).optional().catch(undefined),
  ztItem: z.string().min(1).max(2048).optional().catch(undefined),
  // Its topics: the shown one, or the questions without one, and only marked topics.
  kiView: z.literal('topics').optional().catch(undefined),
  kiTopic: Topic.optional().catch(undefined),
  kiWithout: z.literal('topic').optional().catch(undefined),
  kiMark: z.literal('important').optional().catch(undefined),
  kiSort: z
    .enum(['important', 'topic', 'searches', 'questions', 'share', 'change'])
    .optional()
    .catch(undefined),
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
  // Losses: the chosen keyword by its words, by its id only where the words name several, the kind
  // of loss and the sort order ("-" for descending).
  rkLoss: z.string().max(180).optional().catch(undefined),
  // Market, language and place, for words that several keywords share: DE-de~Berlin.
  rkLossAt: z
    .string()
    .max(250)
    .regex(/^[A-Z]{2}-[a-z-]{2,10}(~.+)?$/)
    .optional()
    .catch(undefined),
  rkLossKind: LossKind.optional().catch(undefined),
  rkLossSort: z.enum(['loss', 'phrase', '-phrase', 'volume', '-volume']).optional().catch(undefined),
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
  kbQuestion: z.enum(['yes', 'no']).optional().catch(undefined),
  kbSerp: z
    .templateLiteral([z.enum(['with-', 'without-']), SerpType])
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
  kbCurrency: ClickCurrency.optional().catch(undefined),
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
  kbAi: z
    .string()
    .regex(/^\d{0,11}-\d{0,11}$/)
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
  // Whose figures the keyword table shows. Absent: the leading supplier, gaps filled by the other.
  kbSupplier: DataSupplier.optional().catch(undefined),
  // A check of any domain by its number inside the paying organization (path).
  check: z.coerce.number().int().min(1).max(2147483647).optional().catch(undefined),
  tool: z.enum(['keywords', 'prompts', 'links', 'check', 'checker']).optional().catch(undefined),
  // The Prompt Explorer asks the models of the website instead of the assistants.
  tpModels: z.literal('own').optional().catch(undefined),
  from: z
    .enum(['jobs', 'history', 'organization', 'action', 'activity', 'finish', 'overview'])
    .optional()
    .catch(undefined),
  // Trash: people, agents or one of them by the key the server names. The area uses filter.
  binWho: TrashWho.optional().catch(undefined),
  // Coming back from the page of a payment provider: the purchase, or that it was left.
  payment: z.uuid().or(z.literal('cancelled')).optional().catch(undefined),
  checkout: z.uuid().optional().catch(undefined),
  left: z.literal('1').optional().catch(undefined),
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
  '/einrichtung',
  '/einladung',
  '/passwort',
  '/adresse',
  '/oauth/authorize',
  '/verbinden',
  '/konto',
  '/org/einstellungen',
  '/org/papierkorb',
  '/uebersicht',
  '/audit',
  '/action',
  '/lauf',
  '/keywords',
  '/datenbank',
  '/keyword',
  '/ergebnisse',
  '/rankings',
  '/gebiet',
  '/backlinks',
  '/wissen',
  '/content',
  '/berichte',
  '/freigaben',
  '/domain',
  '/domains',
  '/ki/prompts',
  '/ki/explorer',
  '/ki/checker',
  '/ki/tracking',
  '/ki/zitate',
  '/tools',
  '/chat',
  '/papierkorb',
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
  '/einrichtung': 'fsTitle',
  '/einladung': 'orgInvitation',
  '/passwort': 'rsTitle',
  '/adresse': 'emTitle',
  '/oauth/authorize': 'oauthTitle',
  '/verbinden': 'cnAsk',
  '/konto': 'settings',
  '/org/einstellungen': 'settings',
  '/org/papierkorb': 'tbTitle',
  '/uebersicht': 'overview',
  '/audit': 'audit',
  '/action': 'acTitle',
  '/lauf': 'run',
  '/einstellungen': 'settings',
  '/keywords': 'keywordResearch',
  '/datenbank': 'keywordLibrary',
  '/keyword': 'kwDetails',
  '/ergebnisse': 'srpTitle',
  '/rankings': 'rankings',
  '/gebiet': 'arTitle',
  '/backlinks': 'blTitle',
  '/wissen': 'knTitle',
  '/content': 'ctTitle',
  '/berichte': 'rpTitle',
  '/freigaben': 'vaApprovals',
  '/domain': 'domainOverview',
  '/domains': 'competition',
  '/ki/prompts': 'visibility',
  '/ki/explorer': 'aiExplorer',
  '/ki/checker': 'aiCheck',
  '/ki/tracking': 'visibility',
  '/ki/zitate': 'visibility',
  '/tools': 'tools',
  '/chat': 'chatTitle',
  '/papierkorb': 'tbTitle',
} as const satisfies Record<Route, Label>
export const optionalPages: Partial<Record<Route, Feature>> = {
  '/domain': 'competition',
  '/keywords': 'keywords',
  '/datenbank': 'keywords',
  '/keyword': 'keywords',
  '/ergebnisse': 'keywords',
  '/rankings': 'keywords',
  '/gebiet': 'keywords',
  '/backlinks': 'backlinks',
  '/wissen': 'knowledge',
  '/content': 'content',
  '/berichte': 'reports',
  '/domains': 'competition',
  '/ki/prompts': 'visibility',
  '/ki/tracking': 'visibility',
  '/ki/zitate': 'visibility',
}
export type Go = (path: Route, search?: Search, replace?: boolean) => void
export type Shell = {
  t: Translate
  // SEO data is paid from the balance at Crawl Foundry, prices show in euros.
  linked: boolean
  locale: Locale
  // What the person chose and what the page shows. The device may decide between the two.
  theme: Theme
  dark: boolean
  setTheme: (theme: Theme) => void
  setLocale: (locale: Locale) => void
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
// A page without a dashboard, such as the one that connects a program, hands over its language.
export const WordsContext = createContext<Pick<Shell, 't' | 'locale'> | null>(null)
export function useWords() {
  const own = useContext(WordsContext)
  const area = useContext(SessionContext)
  const page = useContext(PageContext)
  const words = own ?? area ?? page
  if (!words) throw new Error('Missing words')
  return words
}
export function usePage() {
  const value = useContext(PageContext)
  if (!value) throw new Error('Missing page context')
  return value
}
export function displayDate(timestamp: number | undefined, locale: Locale, timeZone?: string) {
  return timestamp === undefined
    ? '–'
    : new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(
        timestamp,
      )
}
export function elapsed(start: number, end: number, locale: string) {
  const ms = end - start
  if (ms < 0) return '–'
  if (ms < 1000) return ms.toLocaleString(locale) + ' ms'
  if (ms < 60000) return (ms / 1000).toLocaleString(locale, { maximumFractionDigits: 2 }) + ' s'
  // Whole days and hours read faster than thousands of minutes.
  if (ms >= 172_800_000)
    return Math.floor(ms / 86_400_000).toLocaleString(locale, {
      style: 'unit',
      unit: 'day',
      unitDisplay: 'long',
    })
  if (ms >= 3_600_000)
    return `${Math.floor(ms / 3_600_000)} h ${Math.floor((ms % 3_600_000) / 60_000)} min`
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
