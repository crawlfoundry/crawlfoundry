import {
  SearchRowPage,
  SearchRowSyncResult,
  type SearchRowQuery,
  type SearchRowSyncRequest,
} from '@crawlfoundry/contracts/analytics'
import { OrderPage, type OrderQuery } from '@crawlfoundry/contracts/orders'
import { OrderAttention, type AttentionQuery } from '@crawlfoundry/contracts/order-attention'
import { type ConfirmMarket, MarketQuote, MarketOrder } from '@crawlfoundry/contracts/market-orders'
import { Cancellation } from '@crawlfoundry/contracts/cancellation'
import {
  MarketOffers,
  MarketReceipt,
  type MarketSelection,
  type TakeMarket,
  type QuoteMarket,
} from '@crawlfoundry/contracts/market-library'
import {
  SourceState,
  Behavior,
  Candidates,
  ConnectResult,
  type SourceFeature,
  type Login,
  type Attach,
  type Refresh,
  type UpdateRequest,
  type DailyChange,
  DailyState,
  UpdateReceipt,
  PeriodResult,
  type PeriodRequest,
  type Disconnect,
  type BehaviorQuery,
  type CheckQuery,
  CheckResult,
  type VisitorQuery,
  VisitorResult,
  type VitalPageQuery,
  VitalPageResult,
  type RecordedVitalsQuery,
  RecordedVitals,
} from '@crawlfoundry/contracts/sources'
import { AuditPreferences, type SaveAuditPreferences } from '@crawlfoundry/contracts/audit-preferences'
import {
  MarketSeries,
  MarketSeriesPage,
  type MarketSeriesCommand,
  type QuoteMarketSeries,
} from '@crawlfoundry/contracts/market-series'
import type { GoogleApi } from '@crawlfoundry/server/google'
import {
  OAuthStart,
  AccountList,
  GoogleFound,
  InspectionResult,
  InspectionHistory,
  SitemapResult,
  type HistoryRequest,
  type Inspect,
  type GoogleChange,
  type GoogleFind,
  GoogleChoices,
  type GoogleChoicesRequest,
  type GoogleRequest,
  type GoogleProvider,
  type Forget,
} from '@crawlfoundry/contracts/google'
import { Connections, type RemoveConnection } from '@crawlfoundry/contracts/connections'
import type { SourceApi } from '@crawlfoundry/server/sources'
import {
  Visibility,
  type VisibilityQuery,
  type SaveCheck,
  type VisibilityAction,
  VisibilityState,
} from '@crawlfoundry/contracts/visibility'
import { VisibilitySchedulePage } from '@crawlfoundry/contracts/visibility-schedule'
import { hc } from 'hono/client'
import {
  AreaRunReport,
  LocalBusinessPage,
  AreaLocations,
  MapsResolution,
  type LocalBusinessCommand,
  KnowledgePage,
  type KnowledgeSelection,
  Index,
  Stored,
  Removed,
  type Kind,
  type Browse,
  type DocumentId,
  type SaveDocument,
  type DeleteDocument,
} from '@crawlfoundry/contracts/documents'
import type { DocumentApi } from '@crawlfoundry/server/documents'
import {
  type FindingQuery,
  Comparison as AuditComparison,
  FindingPage,
  UrlEvidence,
  UrlWindow,
  type UrlQuery,
} from '@crawlfoundry/contracts/reader'
import {
  AuditDetails,
  ActionList,
  ActionPackage,
  WorkTeam,
  SearchWorkPackage,
  type CreateSearchWork,
  type ManageWork,
  WorkPackage,
  Updated,
  type CreatePackage,
  type DecidePackage,
  type ChangeExample,
  type PackageTarget,
  DataWorkList,
  DataWorkPackage,
  type ChangeDataWork,
} from '@crawlfoundry/contracts/evidence'
import { AuditInsights, type AuditInsightQuery } from '@crawlfoundry/contracts/audit-insights'
import type { AuditInsightsApi } from '@crawlfoundry/server/audit-insights'
import type { AuditStatsApi } from '@crawlfoundry/server/audit-stats'
import type { AuditCrawlLogApi } from '@crawlfoundry/server/audit-crawl-log'
import type { AuditPerformanceApi } from '@crawlfoundry/server/audit-performance'
import { AuditDevices } from '@crawlfoundry/contracts/audit-devices'
import { AuditCrawlLog, type CrawlLogQuery } from '@crawlfoundry/contracts/audit-crawl-log'
import {
  AuditPerformance,
  PerformanceSettings,
  type AuditPerformanceQuery,
} from '@crawlfoundry/contracts/audit-performance'
import {
  AuditStats,
  OrganizationAudits,
  type AuditStatsQuery,
} from '@crawlfoundry/contracts/audit-stats'
import type { AuditApi } from '@crawlfoundry/server/audit'
import {
  Settings,
  Readers,
  Revoked,
  type PreferencePatch,
  type RegisterSite,
  RegisteredSite,
} from '@crawlfoundry/contracts/settings'
import {
  ArrangedOverview,
  Modules,
  type ArrangeOverview,
  type Toggle,
} from '@crawlfoundry/contracts/modules'
import {
  BulkResult,
  type BulkKeywords,
  Comparison,
  type ComparisonQuery,
  type CreateListInput,
  DeleteListResult,
  DeleteSavedViewResult,
  Detail,
  Library,
  KeywordLists,
  KeywordMatrix,
  type KeywordMatrixQuery,
  KeywordMatches,
  KeywordResults,
  type KeywordResultsQuery,
  type KeywordLookup,
  ContentRankings,
  type ListId,
  ListMutationResult,
  ImportResult,
  MutationResult,
  type KeywordId,
  type Filter,
  type ModifyKeywords,
  type ImportKeywords,
  type AddReading,
  type SavedViewId,
  SavedViewMutationResult,
  SavedViews,
  type SaveViewInput,
  type UpdateListInput,
  type CreateTagInput,
  DeleteTagResult,
  KeywordScatter,
  type KeywordScatterQuery,
  KeywordSpread,
  type KeywordSpreadQuery,
  KeywordTags,
  KeywordStages,
  type SaveStagesInput,
  ListPreview,
  type ListPreviewQuery,
  SerpMoves,
  type TagId,
  TagMutationResult,
  type UpdateTagInput,
} from '@crawlfoundry/contracts/keywords'
import { KeywordOrder, type ConfirmOrder } from '@crawlfoundry/contracts/keyword-orders'
import type { KeywordApi } from '@crawlfoundry/server/keywords'
import type { PlaceApi } from '@crawlfoundry/server/places'
import type { BusinessApi } from '@crawlfoundry/server/businesses'
import type { LocalVolumeApi } from '@crawlfoundry/server/local-volume'
import {
  LocalVolumeOrder,
  LocalVolumeOrders,
  LocalVolumeQuote,
  QuoteLocalVolume,
  type AskLocalVolume,
  type ConfirmLocalVolume,
} from '@crawlfoundry/contracts/local-volume'
import { PlacePage, type PlaceQuery } from '@crawlfoundry/contracts/market-places'
import type { SettingsApi } from '@crawlfoundry/server/settings'
import type { SessionApi } from '@crawlfoundry/server/session'
import type { OAuthApi } from '@crawlfoundry/server/oauth'
import {
  OAuthConnections,
  OAuthDecisionResult,
  OAuthRequestPreview,
  type OAuthRequestDecision,
} from '@crawlfoundry/contracts/oauth'
import {
  Accepted,
  AuditSummary,
  Dashboard,
  JobPage,
  type JobQuery,
  Operation,
  type AuditStart,
  type SiteImport,
  type SiteCrawl,
  SiteCrawlStatus,
  PublicStatus,
  type PublicApproval,
  type PublicAudit,
  type PublicSchedule,
} from '@crawlfoundry/contracts/audit'
import {
  Problem,
  type Site,
  type OperationId,
  type AuditId,
  type UrlId,
} from '@crawlfoundry/contracts/access'
import {
  Capabilities,
  SessionState,
  SetupChecked,
  type DemoProfile,
  type SetupInput,
  OperatorDiagnostics,
  AutomaticBackup,
  BackupRequested,
} from '@crawlfoundry/contracts/session'

import type { ExportQuery } from '@crawlfoundry/contracts/audit-export'
import type { AccountApi } from '@crawlfoundry/server/account'
import {
  AccountState,
  AccountResult,
  AccountSessions,
  EmailConfirmed,
  quietPurchaseHeader,
  type AccountChange,
} from '@crawlfoundry/contracts/account'
import { bare, read, RequestError } from './api-response.ts'
import { keywordOrderClient } from './keyword-order-client.ts'
import { visibilityClient } from './visibility-client.ts'
import { webmasterClient } from './webmaster-client.ts'
import { areaClient } from './area-client.ts'
import { goalsClient } from './goals-client.ts'
export {
  read,
  RequestError,
  retryOf,
  recentProblems,
  errorLabel,
  missingSource,
  type RecentProblem,
} from './api-response.ts'

// The header is absent for explicit consent. The idempotency key and quoted
// amount remain identical if the same order needs manual review.
export function quietHeaders(total?: number): Record<string, string> {
  return total === undefined ? {} : { [quietPurchaseHeader]: String(total) }
}

const audit = hc<AuditApi>('/').api.v1
const sessions = hc<SessionApi>('/').api.v1
const { account, 'email-change': emailChange } = hc<AccountApi>('/').api.v1
export const api = {
  account: (session: string, signal: AbortSignal) =>
    read(account.$get({}, { init: { signal }, headers: { 'X-Crawl-Session': session } }), AccountState),
  sessions: (session: string, signal: AbortSignal) =>
    read(
      account.sessions.$get({}, { init: { signal }, headers: { 'X-Crawl-Session': session } }),
      AccountSessions,
    ),
  changeAccount: (session: string, json: AccountChange) =>
    read(account.$post({ json }, { headers: { 'X-Crawl-Session': session } }), AccountResult),
  confirmEmail: (token: string) => read(emailChange.$post({ json: { token } }), EmailConfirmed),
  // Asks for the code alone, so nobody fills in an account that the code cannot open.
  checkSetup: (code: string) => read(sessions.setup.check.$post({ json: { code } }), SetupChecked),
  setup: (json: SetupInput) => read(sessions.setup.$post({ json }), SessionState),
  status: (session: string, signal: AbortSignal) =>
    read(
      sessions.operator.$get(
        {},
        { init: { signal }, headers: { 'X-Crawl-Session': session, 'X-Crawl-Diagnostics': '1' } },
      ),
      OperatorDiagnostics,
    ),
  backup: (session: string, signal: AbortSignal) =>
    read(
      sessions.operator.backup.$get({}, { init: { signal }, headers: { 'X-Crawl-Session': session } }),
      AutomaticBackup,
    ),
  backUp: (session: string) =>
    read(
      sessions.operator.backup.$post({}, { headers: { ...bare.headers, 'X-Crawl-Session': session } }),
      BackupRequested,
    ),
  capabilities: () => read(sessions.capabilities.$get(), Capabilities),
  login: (email: string, password: string) =>
    read(sessions.login.$post({ json: { email, password } }), SessionState),
  demo: (profile: DemoProfile) => read(sessions.demo.$post({ json: { profile } }), SessionState),
  logout: (session: string) =>
    read(
      sessions.logout.$post({}, { headers: { ...bare.headers, 'X-Crawl-Session': session } }),
      SessionState,
    ),
  jobs: (session: string, json: JobQuery, signal: AbortSignal) =>
    read(
      audit.dashboard.jobs.$post(
        { json },
        { init: { signal }, headers: { 'X-Crawl-Session': session } },
      ),
      JobPage,
    ),
  orders: (session: string, json: OrderQuery, signal: AbortSignal) =>
    read(
      audit.dashboard.orders.$post(
        { json },
        { init: { signal }, headers: { 'X-Crawl-Session': session } },
      ),
      OrderPage,
    ),
  attention: (session: string, json: AttentionQuery, signal: AbortSignal) =>
    read(
      audit.dashboard.orders.attention.$post(
        { json },
        { init: { signal }, headers: { 'X-Crawl-Session': session } },
      ),
      OrderAttention,
    ),
  dashboard: (signal: AbortSignal) => read(audit.dashboard.$get({}, { init: { signal } }), Dashboard),
  organizationAudits: (session: string, organizationId: string, signal: AbortSignal) =>
    read(
      hc<AuditStatsApi>('/').api.v1.organizations[':organizationId'].audits.$get(
        { param: { organizationId } },
        { init: { signal }, headers: { 'X-Crawl-Session': session } },
      ),
      OrganizationAudits,
    ),
  oauthPreview: (session: string, request: string, signal: AbortSignal) =>
    read(
      hc<OAuthApi>('/').api.v1.oauth.request.preview.$post(
        { json: { request } },
        { init: { signal }, headers: { 'X-Crawl-Session': session } },
      ),
      OAuthRequestPreview,
    ),
  oauthDecide: (session: string, json: OAuthRequestDecision) =>
    read(
      hc<OAuthApi>('/').api.v1.oauth.request.decide.$post(
        { json },
        { headers: { 'X-Crawl-Session': session } },
      ),
      OAuthDecisionResult,
    ),
}

// Bind both reads and retries to the identity that opened the view.
export function workspaceApi(session: string, { workspaceId, accessRevision }: Site) {
  const headers = { 'X-Crawl-Session': session, 'X-Crawl-Access': accessRevision }
  const audit = hc<AuditApi>('/', { headers }).api.v1
  const insights = hc<AuditInsightsApi>('/', { headers }).api.v1.workspaces[':workspaceId'].audits[
    ':auditId'
  ].insights
  const google = hc<GoogleApi>('/', { headers }).api.v1.workspaces[':workspaceId'].google
  const performance = hc<AuditPerformanceApi>('/', { headers }).api.v1.workspaces[':workspaceId']
  const sources = hc<SourceApi>('/', { headers }).api.v1.workspaces[':workspaceId'].sources
  const https = sources['public-https']
  const records = hc<DocumentApi>('/', { headers }).api.v1.workspaces[':workspaceId'].documents
  const terms = hc<KeywordApi>('/', { headers }).api.v1.workspaces[':workspaceId'].keywords
  const businesses = hc<BusinessApi>('/', { headers }).api.v1.workspaces[':workspaceId'].keywords
    .businesses
  const volumes = hc<LocalVolumeApi>('/', { headers }).api.v1.workspaces[':workspaceId'].keywords[
    'local-volume'
  ]
  const towns = hc<PlaceApi>('/', { headers }).api.v1.workspaces[':workspaceId'].keywords.places
  const settings = hc<SettingsApi>('/', { headers }).api.v1.workspaces[':workspaceId'].settings
  const param = { workspaceId }
  const auditPrefs = audit.workspaces[':workspaceId']['audit-preferences']
  const readAuditPreferences = async (pending: Promise<Response>) => {
    const result = await read(pending, AuditPreferences)
    if (result.workspaceId !== workspaceId) throw new RequestError('proxy')
    return result
  }
  const readSeries = async (pending: Promise<Response>, id?: string) => {
    const result = await read(pending, MarketSeries)
    if (result.workspaceId !== workspaceId || (id !== undefined && result.id !== id))
      throw new RequestError('proxy')
    return result
  }
  return {
    auditPreferences: (signal: AbortSignal) =>
      readAuditPreferences(auditPrefs.$get({ param }, { init: { signal } })),
    saveAuditPreferences: (json: SaveAuditPreferences) =>
      readAuditPreferences(auditPrefs.$post({ param, json })),
    marketSeries: async (page: number, signal: AbortSignal) => {
      const result = await read(
        records['market-series'].$post({ param, json: { page } }, { init: { signal } }),
        MarketSeriesPage,
      )
      if (result.workspaceId !== workspaceId) throw new RequestError('proxy')
      return result
    },
    previewMarketSeries: (json: QuoteMarketSeries) =>
      readSeries(records['preview-market-series'].$post({ param, json })),
    changeMarketSeries: (json: MarketSeriesCommand) =>
      readSeries(records['change-market-series'].$post({ param, json }), json.id),
    ...areaClient(headers, param),
    localVolumeQuote: (json: AskLocalVolume, signal: AbortSignal) =>
      read(
        volumes.quotes.$post({ param, json: QuoteLocalVolume.parse(json) }, { init: { signal } }),
        LocalVolumeQuote,
      ),
    buyLocalVolume: (json: ConfirmLocalVolume) =>
      read(volumes.orders.$post({ param, json }), LocalVolumeOrder),
    localVolumeOrders: (signal: AbortSignal) =>
      read(volumes.orders.$get({ param }, { init: { signal } }), LocalVolumeOrders),
    places: (query: PlaceQuery, signal: AbortSignal) =>
      read(towns.$get({ param, query }, { init: { signal } }), PlacePage),
    searchAreaLocations: (q: string, signal?: AbortSignal) =>
      read(
        businesses.locations.$post({ param, json: { q } }, signal ? { init: { signal } } : {}),
        AreaLocations,
      ),
    resolveBusinessReference: (reference: string, signal?: AbortSignal) =>
      read(
        businesses.resolve.$post({ param, json: { reference } }, signal ? { init: { signal } } : {}),
        MapsResolution,
      ),
    businesses: (signal: AbortSignal) =>
      read(businesses.$get({ param }, { init: { signal } }), LocalBusinessPage),
    changeBusiness: (command: LocalBusinessCommand) =>
      read(businesses.$post({ param, json: command }), LocalBusinessPage),
    areaRun: (schedule: string, signal: AbortSignal) =>
      read(
        businesses.runs[':schedule'].$get({ param: { ...param, schedule } }, { init: { signal } }),
        AreaRunReport,
      ),
    requestPlaces: (market: PlaceQuery['market']) =>
      read(towns.$post({ param, json: { market } }), PlacePage),
    googleAccounts: (provider: GoogleProvider, signal: AbortSignal) =>
      read(
        google[':provider'].$get({ param: { workspaceId, provider } }, { init: { signal } }),
        AccountList,
      ),
    googleBegin: (json: GoogleRequest) => read(google.begin.$post({ param, json }), OAuthStart),
    googleFind: (json: GoogleFind, signal: AbortSignal) =>
      read(google.find.$post({ param, json }, { init: { signal } }), GoogleFound),
    googleChoices: (json: GoogleChoicesRequest, signal: AbortSignal) =>
      read(google.choices.$post({ param, json }, { init: { signal } }), GoogleChoices),
    googleChange: (json: GoogleChange) => read(google.change.$post({ param, json }), AccountList),
    googleForget: (json: Forget) => read(google.forget.$post({ param, json }), AccountList),
    inspectionHistory: async (json: HistoryRequest, signal: AbortSignal) => {
      const result = await read(
        google.history.$post({ param, json }, { init: { signal } }),
        InspectionHistory,
      )
      if (result.workspaceId !== workspaceId || result.source !== json.source)
        throw new RequestError('proxy')
      return result
    },
    googleSitemaps: async (json: HistoryRequest) => {
      const data = await read(google.sitemaps.$post({ param, json }), SitemapResult)
      if (data.workspaceId !== workspaceId || data.source !== json.source)
        throw new RequestError('proxy')
      return data
    },
    googleInspect: (json: Inspect) => read(google.inspect.$post({ param, json }), InspectionResult),
    googleSearchRows: async (json: SearchRowQuery, signal?: AbortSignal) => {
      const data = await read(
        google['search-rows'].$post({ param, json }, signal ? { init: { signal } } : undefined),
        SearchRowPage,
      )
      if (data.workspaceId !== workspaceId) throw new RequestError('proxy')
      return data
    },
    googleSyncSearchRows: async (json: SearchRowSyncRequest) => {
      const data = await read(google['search-rows'].sync.$post({ param, json }), SearchRowSyncResult)
      if (data.ok && data.workspaceId !== workspaceId) throw new RequestError('proxy')
      return data
    },
    source: (feature: SourceFeature, signal: AbortSignal) =>
      read(
        sources[':feature'].$get({ param: { workspaceId, feature } }, { init: { signal } }),
        SourceState,
      ),
    publicStatus: async (signal: AbortSignal) => {
      const result = await read(https.$get({ param }, { init: { signal } }), PublicStatus)
      if (result.workspaceId !== workspaceId) throw new RequestError('proxy')
      return result
    },
    publicStart: (key: string, json: PublicAudit) =>
      read(https.start.$post({ param, json }, { headers: { 'Idempotency-Key': key } }), Accepted),
    schedulePublic: async (json: PublicSchedule) => {
      const result = await read(https.schedule.$post({ param, json }), PublicStatus)
      if (
        result.workspaceId !== workspaceId ||
        result.approval?.approvalId !== json.approvalId ||
        result.approval.cadence !== json.cadence ||
        result.approval.schedule?.firstAt !== json.firstAt ||
        result.approval.schedule.runs !== json.runs ||
        result.approval.schedule.pageLimit !== json.pageLimit ||
        result.approval.schedule.sitemap !== json.sitemap ||
        result.approval.schedule.scope?.maxDepth !== json.scope?.maxDepth ||
        JSON.stringify(result.approval.schedule.scope?.include) !==
          JSON.stringify(json.scope?.include) ||
        JSON.stringify(result.approval.schedule.scope?.exclude) !== JSON.stringify(json.scope?.exclude)
      )
        throw new RequestError('proxy')
      return result
    },
    revokePublic: async (json: PublicApproval) => {
      const result = await read(https.revoke.$post({ param, json }), PublicStatus)
      if (
        result.workspaceId !== workspaceId ||
        result.approval?.approvalId !== json.approvalId ||
        result.approval.state !== 'revoked'
      )
        throw new RequestError('proxy')
      return result
    },
    sourceSites: (json: Login) => read(sources.sites.$post({ param, json }), Candidates),
    sourceConnect: (json: Attach) => read(sources.connect.$post({ param, json }), ConnectResult),
    sourceSchedule: async (json: DailyChange, signal?: AbortSignal) => {
      const result = await read(
        sources.schedule.$post({ param, json }, signal ? { init: { signal } } : {}),
        DailyState,
      )
      if (result.workspaceId !== workspaceId || result.id !== json.id || result.feature !== json.feature)
        throw new RequestError('proxy')
      return result
    },
    updateSource: async (json: UpdateRequest, signal: AbortSignal) => {
      const result = await read(
        sources.update.$post({ param, json }, { init: { signal } }),
        UpdateReceipt,
      )
      if (
        result.workspaceId !== workspaceId ||
        result.key !== json.key ||
        result.feature !== json.feature
      )
        throw new RequestError('proxy')
      return result
    },
    sourcePeriod: async (json: PeriodRequest, signal: AbortSignal) => {
      const result = await read(
        sources.period.$post({ param, json }, { init: { signal } }),
        PeriodResult,
      )
      if (
        result.workspaceId !== workspaceId ||
        result.key !== json.key ||
        result.span !== json.span ||
        result.feature !== json.feature ||
        result.selection?.snapshotAt !== json.selection?.snapshotAt ||
        result.selection?.saved?.span !== json.selection?.saved?.span ||
        result.selection?.saved?.at !== json.selection?.saved?.at ||
        result.selection?.index !== json.selection?.index ||
        result.selection?.group !== json.selection?.group
      )
        throw new RequestError('proxy')
      return result
    },
    sourceRefresh: (json: Refresh) => read(sources.refresh.$post({ param, json }), SourceState),
    sourceDisconnect: (json: Disconnect) => read(sources.disconnect.$post({ param, json }), SourceState),
    liveVisitors: async (json: VisitorQuery, signal: AbortSignal) => {
      const value = await read(sources.live.$post({ param, json }, { init: { signal } }), VisitorResult)
      if (
        value.workspaceId !== workspaceId ||
        value.id !== json.id ||
        value.fetchedAt !== json.fetchedAt
      )
        throw new RequestError('proxy')
      return value
    },
    verifyVisitors: async (json: CheckQuery, signal: AbortSignal) => {
      const value = await read(sources.verify.$post({ param, json }, { init: { signal } }), CheckResult)
      if (value.workspaceId !== workspaceId || value.id !== json.id) throw new RequestError('proxy')
      return value
    },
    pageVitals: (json: VitalPageQuery, signal: AbortSignal) =>
      read(sources.vitals.$post({ param, json }, { init: { signal } }), VitalPageResult),
    recordedVitals: async (json: RecordedVitalsQuery, signal: AbortSignal) => {
      const value = await read(
        sources['saved-vitals'].$post({ param, json }, { init: { signal } }),
        RecordedVitals,
      )
      if (
        value.workspaceId !== workspaceId ||
        value.id !== json.id ||
        value.fetchedAt !== json.fetchedAt
      )
        throw new RequestError('proxy')
      return value
    },
    behavior: (json: BehaviorQuery, signal: AbortSignal) =>
      read(sources.behavior.$post({ param, json }, { init: { signal } }), Behavior),
    visibility: (json: VisibilityQuery, signal: AbortSignal) =>
      read(records.visibility.$post({ param, json }, { init: { signal } }), Visibility),
    ...visibilityClient(records, param),
    ...webmasterClient(headers, param),
    ...goalsClient(headers, param),
    visibilityRuns: (json: VisibilityAction, signal?: AbortSignal) =>
      read(
        records['visibility-runs'].$post({ param, json }, signal ? { init: { signal } } : {}),
        VisibilityState,
      ),
    visibilitySchedule: (signal?: AbortSignal) =>
      read(
        records['visibility-schedule'].$post({ param, json: {} }, signal ? { init: { signal } } : {}),
        VisibilitySchedulePage,
      ),
    marketOffers: (json: MarketSelection, signal: AbortSignal) =>
      read(records['market-offers'].$post({ param, json }, { init: { signal } }), MarketOffers),
    quoteMarket: (json: QuoteMarket) =>
      read(records['quote-market'].$post({ param, json }), MarketQuote),
    buyMarket: (json: ConfirmMarket, quietCents?: number) =>
      read(
        records['buy-market'].$post({ param, json }, { headers: quietHeaders(quietCents) }),
        MarketOrder,
      ),
    takeMarket: (json: TakeMarket) => read(records['take-market'].$post({ param, json }), MarketReceipt),
    fetchMarket: (json: TakeMarket) =>
      read(records['fetch-market'].$post({ param, json }), MarketReceipt),
    // Stops a market order before it reaches the supplier. Only what was already
    // delivered and stored is charged, the rest of the reservation is released.
    cancelMarket: (orderId: string) =>
      read(
        records['market-orders'][':orderId'].cancel.$post({ param: { ...param, orderId } }, bare),
        Cancellation,
      ),
    browse: (json: Browse, signal: AbortSignal) =>
      read(records.browse.$post({ param, json }, { init: { signal } }), Index),
    briefing: (json: KnowledgeSelection, signal: AbortSignal) =>
      read(records.briefing.$post({ param, json }, { init: { signal } }), KnowledgePage),
    document: (kind: Kind, id: DocumentId, signal: AbortSignal) =>
      read(
        records[':kind'][':id'].$get({ param: { workspaceId, kind, id } }, { init: { signal } }),
        Stored,
      ),
    save: (json: SaveDocument | SaveCheck) => read(records.save.$post({ param, json }), Stored),
    remove: (json: DeleteDocument) => read(records.remove.$post({ param, json }), Removed),
    connections: (signal: AbortSignal) =>
      read(settings.connections.$get({ param }, { init: { signal } }), Connections),
    removeConnection: (json: RemoveConnection) =>
      read(settings.connections.remove.$post({ param, json }), Connections),
    modules: (signal: AbortSignal) =>
      read(settings.modules.$get({ param }, { init: { signal } }), Modules),
    toggleModule: (json: Toggle) => read(settings.modules.$post({ param, json }), Modules),
    arrangeOverview: (json: ArrangeOverview) =>
      read(settings.overview.$post({ param, json }), ArrangedOverview),
    compare: (json: ComparisonQuery, signal: AbortSignal) =>
      read(terms.compare.$post({ param, json }, { init: { signal } }), Comparison),
    contentRankings: (auditId: AuditId, urlId: UrlId, since: number, signal: AbortSignal) =>
      read(
        terms.content[':auditId'][':urlId'].$get(
          { param: { workspaceId, auditId, urlId }, query: { since: String(since) } },
          { init: { signal } },
        ),
        ContentRankings,
      ),
    ...keywordOrderClient(terms, param),
    confirmKeywordOrder: (json: ConfirmOrder, key: string, quietCents?: number) =>
      read(
        terms.orders.$post(
          { param, json },
          { headers: { 'Idempotency-Key': key, ...quietHeaders(quietCents) } },
        ),
        KeywordOrder,
      ),
    lookupKeywords: (json: KeywordLookup, signal: AbortSignal) =>
      read(terms.lookup.$post({ param, json }, { init: { signal } }), KeywordMatches),
    keywordResults: (json: KeywordResultsQuery, signal: AbortSignal) =>
      read(terms.results.$post({ param, json }, { init: { signal } }), KeywordResults),
    library: (json: Filter, signal: AbortSignal) =>
      read(terms.search.$post({ param, json }, { init: { signal } }), Library),
    keywordMatrix: (json: KeywordMatrixQuery, signal: AbortSignal) =>
      read(terms.matrix.$post({ param, json }, { init: { signal } }), KeywordMatrix),
    keywordLists: (signal: AbortSignal) =>
      read(terms.lists.$get({ param }, { init: { signal } }), KeywordLists),
    createKeywordList: (json: CreateListInput) =>
      read(terms.lists.$post({ param, json }), ListMutationResult),
    updateKeywordList: (listId: ListId, json: UpdateListInput) =>
      read(terms.lists[':listId'].$patch({ param: { workspaceId, listId }, json }), ListMutationResult),
    deleteKeywordList: (listId: ListId) =>
      read(terms.lists[':listId'].$delete({ param: { workspaceId, listId } }), DeleteListResult),
    keywordViews: (signal: AbortSignal) =>
      read(terms.views.$get({ param }, { init: { signal } }), SavedViews),
    createKeywordView: (json: SaveViewInput) =>
      read(terms.views.$post({ param, json }), SavedViewMutationResult),
    updateKeywordView: (viewId: SavedViewId, json: SaveViewInput) =>
      read(
        terms.views[':viewId'].$patch({ param: { workspaceId, viewId }, json }),
        SavedViewMutationResult,
      ),
    deleteKeywordView: (viewId: SavedViewId) =>
      read(terms.views[':viewId'].$delete({ param: { workspaceId, viewId } }), DeleteSavedViewResult),
    keywordStages: (signal: AbortSignal) =>
      read(terms.stages.$get({ param }, { init: { signal } }), KeywordStages),
    saveKeywordStages: (json: SaveStagesInput) =>
      read(
        terms.stages.$put({ param, json: { stages: json.stages, moves: json.moves ?? [] } }),
        KeywordStages,
      ),
    keywordTags: (signal: AbortSignal) =>
      read(terms.tags.$get({ param }, { init: { signal } }), KeywordTags),
    createKeywordTag: (json: CreateTagInput) =>
      read(terms.tags.$post({ param, json }), TagMutationResult),
    updateKeywordTag: (tagId: TagId, json: UpdateTagInput) =>
      read(terms.tags[':tagId'].$patch({ param: { workspaceId, tagId }, json }), TagMutationResult),
    deleteKeywordTag: (tagId: TagId) =>
      read(terms.tags[':tagId'].$delete({ param: { workspaceId, tagId } }), DeleteTagResult),
    previewKeywordList: (json: ListPreviewQuery, signal: AbortSignal) =>
      read(terms['list-preview'].$post({ param, json }, { init: { signal } }), ListPreview),
    keywordScatter: (json: KeywordScatterQuery, signal: AbortSignal) =>
      read(terms.scatter.$post({ param, json }, { init: { signal } }), KeywordScatter),
    keywordSpread: (json: KeywordSpreadQuery, signal: AbortSignal) =>
      read(terms.spread.$post({ param, json }, { init: { signal } }), KeywordSpread),
    keywordSerpMoves: (id: KeywordId, signal: AbortSignal) =>
      read(terms['serp-moves'].$post({ param, json: { id } }, { init: { signal } }), SerpMoves),
    keyword: (id: KeywordId, signal: AbortSignal) =>
      read(terms[':id'].$get({ param: { workspaceId, id } }, { init: { signal } }), Detail),
    importKeywords: (json: ImportKeywords) => read(terms.import.$post({ param, json }), ImportResult),
    modifyKeywords: (json: ModifyKeywords) => read(terms.modify.$post({ param, json }), MutationResult),
    bulkKeywords: (json: BulkKeywords) => read(terms.bulk.$post({ param, json }), BulkResult),
    addReading: (json: AddReading) => read(terms.readings.$post({ param, json }), MutationResult),
    settings: (signal: AbortSignal) => read(settings.$get({ param }, { init: { signal } }), Settings),
    register: (json: RegisterSite) => read(settings.sites.$post({ param, json }), RegisteredSite),
    preferences: (json: PreferencePatch) => read(settings.$post({ param, json }), Settings),
    readers: (signal: AbortSignal) =>
      read(settings.readers.$get({ param }, { init: { signal } }), Readers),
    oauthConnections: (signal: AbortSignal) =>
      read(
        hc<OAuthApi>('/', { headers }).api.v1.workspaces[':workspaceId'].oauth.connections.$get(
          { param },
          { init: { signal } },
        ),
        OAuthConnections,
      ),
    revokeReader: (id: string) => read(settings.readers.revoke.$post({ param, json: { id } }), Revoked),
    cancelAudit: (operationId: OperationId) =>
      read(
        audit.workspaces[':workspaceId'].operations[':operationId'].cancel.$post({
          param: { workspaceId, operationId },
          json: { confirmed: true },
        }),
        Operation,
      ),
    operation: (operationId: OperationId, signal: AbortSignal) =>
      read(
        audit.workspaces[':workspaceId'].operations[':operationId'].$get(
          { param: { workspaceId, operationId } },
          { init: { signal } },
        ),
        Operation,
      ),
    auditStats: (query: AuditStatsQuery, signal: AbortSignal) =>
      read(
        hc<AuditStatsApi>('/', { headers }).api.v1.workspaces[':workspaceId']['audit-stats'].$get(
          { param: { workspaceId }, query },
          { init: { signal } },
        ),
        AuditStats,
      ),
    crawlLog: (query: CrawlLogQuery, signal: AbortSignal) =>
      read(
        hc<AuditCrawlLogApi>('/', { headers }).api.v1.workspaces[':workspaceId']['audit-crawl-log'].$get(
          { param: { workspaceId }, query },
          { init: { signal } },
        ),
        AuditCrawlLog,
      ),
    performance: (auditId: AuditId, query: AuditPerformanceQuery, signal: AbortSignal) =>
      read(
        performance.audits[':auditId'].performance.$get(
          { param: { workspaceId, auditId }, query },
          { init: { signal } },
        ),
        AuditPerformance,
      ),
    // Rule set 13. The desktop view of one run.
    devices: (auditId: AuditId, signal: AbortSignal) =>
      read(
        performance.audits[':auditId'].devices.$get(
          { param: { workspaceId, auditId } },
          { init: { signal } },
        ),
        AuditDevices,
      ),
    performanceSettings: (signal: AbortSignal) =>
      read(
        performance['audit-performance'].$get({ param: { workspaceId } }, { init: { signal } }),
        PerformanceSettings,
      ),
    savePerformanceSettings: (labPages: number) =>
      read(
        performance['audit-performance'].$put({ param: { workspaceId }, json: { labPages } }),
        PerformanceSettings,
      ),
    // Streamed file of one run: the whole audit or one rule, as CSV or an agent brief.
    exportAudit: async (auditId: AuditId, query: ExportQuery, signal: AbortSignal) => {
      const named = Object.entries(query).flatMap(([key, value]) => (value ? [[key, value]] : []))
      const params = new URLSearchParams(named)
      const response = await fetch(
        `/api/v1/workspaces/${workspaceId}/audits/${auditId}/export?${params}`,
        { headers, signal },
      ).catch(() => {
        throw new RequestError('network')
      })
      if (!response.ok) return read(Promise.resolve(response), Problem).then(() => '')
      return response.text()
    },
    insights: (auditId: AuditId, query: AuditInsightQuery, signal: AbortSignal) =>
      read(
        insights.$get({ param: { workspaceId, auditId }, query }, { init: { signal } }),
        AuditInsights,
      ),
    summary: (auditId: AuditId, signal: AbortSignal) =>
      read(
        audit.workspaces[':workspaceId'].audits[':auditId'].$get(
          { param: { workspaceId, auditId } },
          { init: { signal } },
        ),
        AuditSummary,
      ),
    compareAudits: (
      beforeAuditId: AuditId,
      afterAuditId: AuditId,
      query: FindingQuery,
      signal: AbortSignal,
    ) =>
      read(
        audit.workspaces[':workspaceId'].audits[':beforeAuditId'].compare[':afterAuditId'].$get(
          { param: { workspaceId, beforeAuditId, afterAuditId }, query },
          { init: { signal } },
        ),
        AuditComparison,
      ),
    findings: (auditId: AuditId, query: FindingQuery, signal: AbortSignal) =>
      read(
        audit.workspaces[':workspaceId'].audits[':auditId'].findings.$get(
          { param: { workspaceId, auditId }, query },
          { init: { signal } },
        ),
        FindingPage,
      ),
    urls: (auditId: AuditId, query: UrlQuery, signal: AbortSignal) =>
      read(
        audit.workspaces[':workspaceId'].audits[':auditId'].urls.$get(
          { param: { workspaceId, auditId }, query },
          { init: { signal } },
        ),
        UrlWindow,
      ),
    url: (auditId: AuditId, urlId: UrlId, signal: AbortSignal) =>
      read(
        audit.workspaces[':workspaceId'].audits[':auditId'].urls[':urlId'].$get(
          { param: { workspaceId, auditId, urlId } },
          { init: { signal } },
        ),
        UrlEvidence,
      ),
    details: (auditId: AuditId, signal: AbortSignal) =>
      read(
        audit.workspaces[':workspaceId'].audits[':auditId'].details.$get(
          { param: { workspaceId, auditId } },
          { init: { signal } },
        ),
        AuditDetails,
      ),
    packages: (signal: AbortSignal) =>
      read(
        audit.workspaces[':workspaceId']['work-packages'].$get(
          { param: { workspaceId } },
          { init: { signal } },
        ),
        ActionList,
      ),
    workTeam: (signal: AbortSignal) =>
      read(
        audit.workspaces[':workspaceId']['work-team'].$get(
          { param: { workspaceId } },
          { init: { signal } },
        ),
        WorkTeam,
      ),
    dataWork: (signal: AbortSignal) =>
      read(
        audit.workspaces[':workspaceId']['work-packages'].data.$get(
          { param: { workspaceId } },
          { init: { signal } },
        ),
        DataWorkList,
      ),
    createDataWork: () =>
      read(
        audit.workspaces[':workspaceId']['work-packages'].data.$post({
          param: { workspaceId },
          json: {},
        }),
        DataWorkList,
      ),
    changeDataWork: (packageId: PackageTarget['packageId'], json: ChangeDataWork) =>
      read(
        audit.workspaces[':workspaceId']['work-packages'][':packageId'].data.$post({
          param: { workspaceId, packageId },
          json,
        }),
        DataWorkPackage,
      ),
    createSearchWork: (json: CreateSearchWork) =>
      read(
        audit.workspaces[':workspaceId']['work-packages'].search.$post({ param: { workspaceId }, json }),
        SearchWorkPackage,
      ),
    task: (packageId: PackageTarget['packageId'], signal: AbortSignal) =>
      read(
        audit.workspaces[':workspaceId']['work-packages'][':packageId'].$get(
          { param: { workspaceId, packageId } },
          { init: { signal } },
        ),
        ActionPackage,
      ),
    createPackage: (json: CreatePackage) =>
      read(
        audit.workspaces[':workspaceId']['work-packages'].$post({ param: { workspaceId }, json }),
        WorkPackage,
      ),
    decide: (packageId: PackageTarget['packageId'], json: DecidePackage | ManageWork) =>
      read(
        audit.workspaces[':workspaceId']['work-packages'][':packageId'].decision.$post({
          param: { workspaceId, packageId },
          json,
        }),
        ActionPackage,
      ),
    edit: (json: ChangeExample) =>
      read(audit.workspaces[':workspaceId'].sample.$post({ param: { workspaceId }, json }), Updated),
    importSite: (key: string, json: SiteImport) =>
      read(
        audit.workspaces[':workspaceId'].imports.$post(
          { param, json },
          { headers: { 'Idempotency-Key': key } },
        ),
        Accepted,
      ),
    start: (key: string, json: AuditStart) =>
      read(
        audit.workspaces[':workspaceId'].audits.$post(
          { param: { workspaceId }, json },
          { headers: { 'Idempotency-Key': key } },
        ),
        Accepted,
      ),
    crawlStatus: async (signal: AbortSignal) => {
      const result = await read(
        audit.workspaces[':workspaceId'].crawl.$get({ param: { workspaceId } }, { init: { signal } }),
        SiteCrawlStatus,
      )
      if (result.workspaceId !== workspaceId) throw new RequestError('proxy')
      return result
    },
    crawl: (key: string, json: SiteCrawl) =>
      read(
        audit.workspaces[':workspaceId'].crawls.$post(
          { param: { workspaceId }, json },
          { headers: { 'Idempotency-Key': key } },
        ),
        Accepted,
      ),
  }
}
