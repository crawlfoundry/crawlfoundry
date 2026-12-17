import { createContext, useContext } from 'react'
import { z } from 'zod'
import { UrlOrder, UrlKind } from '@crawlfoundry/contracts/reader'
import { AuditCriterion } from '@crawlfoundry/contracts/audit-insights'
import { StructuredType } from '@crawlfoundry/contracts/evidence'
import { OrderCursor, OrderKind, OrderOrigin } from '@crawlfoundry/contracts/orders'
import { JobCursor, OperationState } from '@crawlfoundry/contracts/audit'
import { Market } from '@crawlfoundry/contracts/keywords'
import { DocumentReportType } from '@crawlfoundry/contracts/market-reports'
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
])
export const searchSchema = z.object({
  marketDoc: z.uuid().optional().catch('invalid'),
  areaDoc: z.uuid().optional().catch('invalid'),
  linkDoc: z.uuid().optional().catch('invalid'),
  // One saved additional module of the domain overview. Both values open it together.
  reportDoc: z.uuid().optional().catch('invalid'),
  modul: DocumentReportType.optional().catch(undefined),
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
  linkSample: z.literal('alpenrad').optional().catch(undefined),
  zeit: z.preprocess(
    (v) => (v === 'all' || v === '28' || v === 28 ? '30' : typeof v === 'number' ? String(v) : v),
    z.enum(['7', '28', '30', '60', '90', '180', '365', '480', 'all']).optional().catch(undefined),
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
  auditExample: z.string().max(40).optional().catch('invalid'),
  // Rule set 13. The Site Audit's desktop view. Absent means mobile (ADR 0010).
  device: z.enum(['desktop']).optional().catch(undefined),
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
  entry: z.string().max(64).optional().catch('invalid'),
  term: z.string().optional().catch('invalid'),
  rivals: z.string().max(1280).optional().catch(undefined),
  origin: z.enum(['research', 'tracking', 'database']).optional().catch(undefined),
  action: z.enum(['plan', 'wirkung', 'laeufe', 'agenten']).optional().catch(undefined),
  kwPreset: z.enum(['standard', 'potenzial', 'ranking']).optional().catch(undefined),
  kwFilter: z
    .enum(['tracked', 'untracked', 'missing', 'easy', 'top3', 'top10', 'up', 'down', 'new'])
    .optional()
    .catch(undefined),
  kwGoal: z.coerce.number().int().min(1).max(10).optional().catch(undefined),
  kwMode: z.enum(['kwSimilar', 'kwQuestions', 'kwTopics']).optional().catch(undefined),
  kwMarket: Market.shape.market.optional().catch(undefined),
  kwLanguage: Market.shape.language.optional().catch(undefined),
  kwDevice: Market.shape.device.optional().catch(undefined),
  kwLocation: Market.shape.location.unwrap().optional().catch(undefined),
  rnView: z
    .enum(['rnAll', 'kwRankHistory', 'rnPages', 'rnChecks', 'rnRivals'])
    .optional()
    .catch(undefined),
  rnGroup: z.enum(['url', 'topic', 'directory', 'multi', 'switch']).optional().catch(undefined),
  rnDepth: z.coerce.number().int().min(1).max(100).optional().catch(undefined),
  kwPage: z.coerce.number().int().min(1).max(10000).optional().catch(undefined),
  kwSource: z
    .enum(['library', 'search', 'landing', 'related', 'autocomplete', 'questions', 'audit'])
    .optional()
    .catch(undefined),
  tool: z.enum(['keywords', 'prompts', 'links', 'check']).optional().catch(undefined),
  from: z.enum(['jobs', 'history', 'organization', 'action', 'activity']).optional().catch(undefined),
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
  '/org/berichte',
  '/betreiber',
  '/einladung',
  '/oauth/authorize',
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
  '/ki/tracking',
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
  '/org/berichte': 'orgCustomerReports',
  '/betreiber': 'operator',
  '/einladung': 'orgInvitation',
  '/oauth/authorize': 'oauthTitle',
  '/konto': 'account',
  '/org/einstellungen': 'gcOrganization',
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
  '/ki/tracking': 'aiTracking',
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
  '/ki/tracking': 'visibility',
}
export type Go = (path: Route, search?: Search, replace?: boolean) => void
export type Shell = {
  t: Translate
  locale: Locale
  dark: boolean
  toggleTheme: () => void
  toggleLocale: () => void
}
export type Page = Shell & {
  client: ReturnType<typeof workspaceApi>
  filterText: string
  setFilterText: (text: string, target?: '/datenbank' | '/keywords', website?: WorkspaceOverview) => void
  data: Dashboard
  site: WorkspaceOverview
  path: Route
  search: Search
  go: Go
  feed: Feed
  generation: number
  connected: boolean
  sample: boolean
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
