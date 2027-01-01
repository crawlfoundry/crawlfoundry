import { SourceInput, SourceText } from '@crawlfoundry/contracts/agent/knowledge'
import { ConfirmMarket, MarketQuote, MarketOrder } from '@crawlfoundry/contracts/market-orders'
import { TaskCreated } from '@crawlfoundry/contracts/task-work'
import { QuietPurchaseCents, quietPurchaseHeader } from '@crawlfoundry/contracts/account'
import { Cancellation } from '@crawlfoundry/contracts/cancellation'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { keywordRates } from '@crawlfoundry/core/dataforseo'
import type { SupplierScope, SupplierSource } from '@crawlfoundry/core/market-supplier'
import {
  MarketOffers,
  MarketReceipt,
  RequestedSelection,
  TakeMarket,
  QuoteMarket,
} from '@crawlfoundry/contracts/market-library'
import {
  buyMarket,
  cancelOrder,
  quoteMarket,
  fetchMarket,
  marketOffers,
  takeMarket,
  marketSeriesService,
  type MarketLibrary,
} from '@crawlfoundry/core'
import {
  MarketSeries,
  MarketSeriesCommand,
  MarketSeriesPage,
  QuoteMarketSeries,
} from '@crawlfoundry/contracts/market-series'
import { z } from 'zod'
import {
  SaveCheck,
  Visibility,
  VisibilityQuery,
  VisibilityAction,
  VisibilityState,
} from '@crawlfoundry/contracts/visibility'
import {
  AdoptedRivals,
  AdoptRivals,
  AssistantChoice,
  AssistantDefaults,
  MeasurementQuery,
  Measurements,
  VisibilitySummary,
  VisibilitySummaryQuery,
} from '@crawlfoundry/contracts/visibility-summary'
import {
  CitationDetail,
  CitationDetailQuery,
  CitationExport,
  CitationExportQuery,
  CitationQuery,
  VisibilityCitations,
} from '@crawlfoundry/contracts/visibility-citations'
import {
  AnswerChanges,
  AnswerDetail,
  AnswerExport,
  AnswerExportQuery,
  AnswerHistory,
  AnswerHistoryQuery,
  AnswerResults,
  AssignTopic,
  BrandReport,
  BrandReportQuery,
  ChangeQuery,
  MarkTopics,
  MoveTopics,
  NamedRival,
  NamedRivals,
  OwnBrand,
  QuestionBatchResult,
  ResultQuery,
  RivalNames,
  SaveOwnBrand,
  ShareQuery,
  TopicChange,
  TopicFigures,
  TopicQuery,
  TopicUndo,
  TopicsMarked,
  TopicUndone,
  VoiceCourse,
} from '@crawlfoundry/contracts/visibility-export'
import { VisibilitySchedulePage } from '@crawlfoundry/contracts/visibility-schedule'
import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  AreaNow,
  AreaQuote,
  AreaPreviewInput,
  AreaChangeInput,
  AreaSchedulePage,
  AreaScheduleResult,
  AskAreaNow,
  PreviewShown,
  LocalDays,
  LocalDaysQuery,
  LocalOverview,
  LocalOverviewQuery,
  LocalQuery,
  LocalRivals,
  LocalSuggestionQuery,
  LocalSuggestions,
  LocalTaskInput,
  MeasureShown,
  Kind,
  DocumentId,
  Browse,
  KnowledgePage,
  KnowledgeSelection,
  Index,
  Stored,
  Removed,
  SaveDocument,
  DeleteDocument,
} from '@crawlfoundry/contracts/documents'
import {
  balanceArea,
  balanceMarket,
  Fault,
  shownVisibility,
  withoutSupplier,
  type VisibilityService,
  areaNowService,
  readLocalDays,
  readLocalOverview,
  readLocalRivals,
  suggestLocalKeywords,
  openLocalTask,
  areaScheduleService,
  visibility,
  adoptRivals,
  changeQuestions,
  markTopics,
  moveTopics,
  exportCitations,
  listRivals,
  nameRival,
  readAnswerChanges,
  readAnswerDetail,
  readAnswerHistory,
  readAnswerExport,
  readAnswerResults,
  readBrandReport,
  readCitationQuestions,
  readCitations,
  readOwnBrand,
  readTopics,
  assistantDefaults,
  readMeasurements,
  readVisibilitySummary,
  readVoiceCourse,
  saveOwnBrand,
  undoTopics,
  browseDocuments,
  readBriefing,
  readSource,
  readDocument,
  storeDocument,
  deleteDocument,
} from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'
import { measuredRoutes } from './visibility-measured.ts'
import { contentComparison, type ComparisonCall } from '@crawlfoundry/core/content-comparison'
import { comparisonRoutes } from './content-comparison.ts'

const SeriesPage = z.strictObject({ page: z.int().min(1).max(9999) })

export function documentRoutes(
  { db, actor }: Services,
  runs: VisibilityService,
  library?: MarketLibrary,
  supplier?: SupplierSource,
  rates?: RateCard | ((s: SupplierScope) => RateCard | undefined),
  // The Cloud card. Every customer pays its checks from the balance.
  hosted?: RateCard,
  comparisons: ComparisonCall = contentComparison(db),
) {
  if (supplier) runs.attachSupplier?.(supplier)
  const series = marketSeriesService(db, supplier)
  // An installation profile resolves rates for each workspace. A file profile has one card.
  const fixedRates =
    typeof rates === 'function'
      ? undefined
      : (rates ?? (supplier && typeof supplier !== 'function' ? keywordRates(supplier) : undefined))
  const areas = areaScheduleService(db, typeof rates === 'function' ? rates : () => fixedRates, hosted)
  const now = areaNowService(db, areas)
  return (
    new Hono()
      .basePath('/api/v1/workspaces/:workspaceId/documents')
      .use('*', async (c, next) => {
        if (new URL(c.req.url).search) throw new Fault('invalid_request')
        if (!c.req.header('X-Crawl-Session') || !c.req.header('X-Crawl-Access'))
          throw new Fault('forbidden')
        await next()
      })
      .post(
        '/read-source',
        validator('json', (raw) => input(SourceInput, raw)),
        async (c) => {
          const site = input(WorkspaceId, c.req.param('workspaceId'))
          const from = c.req.valid('json')
          const source =
            'url' in from ? from : { name: from.name, bytes: Buffer.from(from.base64, 'base64') }
          return respond(c, SourceText, await readSource(db, await actor(c.req.raw), site, source), 200)
        },
      )
      .post(
        '/visibility-runs',
        validator('json', (raw) => input(VisibilityAction, raw)),
        async (c) =>
          respond(
            c,
            VisibilityState,
            shownVisibility(
              await runs.change(
                await actor(c.req.raw),
                input(WorkspaceId, c.req.param('workspaceId')),
                c.req.valid('json'),
                c.req.raw.signal,
                supplier,
              ),
            ),
            200,
          ),
      )
      .post(
        '/visibility-schedule',
        validator('json', (raw) => input(z.strictObject({}), raw)),
        async (c) =>
          respond(
            c,
            VisibilitySchedulePage,
            await runs.schedulePage(
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
            ),
            200,
          ),
      )
      .post(
        '/visibility',
        validator('json', (raw) => input(VisibilityQuery, raw)),
        async (c) =>
          respond(
            c,
            Visibility,
            await visibility(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/visibility-defaults',
        validator('json', (raw) => input(AssistantChoice.partial(), raw)),
        async (c) =>
          respond(
            c,
            AssistantDefaults,
            await assistantDefaults(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              runs,
              c.req.valid('json').providers,
            ),
            200,
          ),
      )
      .route('/', measuredRoutes({ db, actor }))
      .route('/comparisons', comparisonRoutes(actor, comparisons))
      .post(
        '/visibility-measurements',
        validator('json', (raw) => input(MeasurementQuery, raw)),
        async (c) =>
          respond(
            c,
            Measurements,
            await readMeasurements(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/visibility-summary',
        validator('json', (raw) => input(VisibilitySummaryQuery, raw)),
        async (c) =>
          respond(
            c,
            VisibilitySummary,
            await readVisibilitySummary(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/visibility-results',
        validator('json', (raw) => input(ResultQuery, raw)),
        async (c) =>
          respond(
            c,
            AnswerResults,
            await readAnswerResults(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/visibility-changes',
        validator('json', (raw) => input(ChangeQuery, raw)),
        async (c) =>
          respond(
            c,
            AnswerChanges,
            await readAnswerChanges(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/visibility-answer',
        validator('json', (raw) => input(z.strictObject({ id: DocumentId }), raw)),
        async (c) =>
          respond(
            c,
            AnswerDetail,
            await readAnswerDetail(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json').id,
            ),
            200,
          ),
      )
      .post(
        '/visibility-history',
        validator('json', (raw) => input(AnswerHistoryQuery, raw)),
        async (c) =>
          respond(
            c,
            AnswerHistory,
            await readAnswerHistory(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/visibility-brand-report',
        validator('json', (raw) => input(BrandReportQuery, raw)),
        async (c) =>
          respond(
            c,
            BrandReport,
            await readBrandReport(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/visibility-citations',
        validator('json', (raw) => input(CitationQuery, raw)),
        async (c) =>
          respond(
            c,
            VisibilityCitations,
            await readCitations(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/visibility-citation',
        validator('json', (raw) => input(CitationDetailQuery, raw)),
        async (c) =>
          respond(
            c,
            CitationDetail,
            await readCitationQuestions(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/visibility-citation-export',
        validator('json', (raw) => input(CitationExportQuery, raw)),
        async (c) =>
          respond(
            c,
            CitationExport,
            await exportCitations(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/visibility-answer-export',
        validator('json', (raw) => input(AnswerExportQuery, raw)),
        async (c) =>
          respond(
            c,
            AnswerExport,
            await readAnswerExport(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/visibility-topics',
        validator('json', (raw) => input(TopicQuery, raw)),
        async (c) =>
          respond(
            c,
            TopicFigures,
            await readTopics(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/visibility-voice',
        validator('json', (raw) => input(ShareQuery, raw)),
        async (c) =>
          respond(
            c,
            VoiceCourse,
            await readVoiceCourse(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/visibility-topic-move',
        validator('json', (raw) => input(MoveTopics, raw)),
        async (c) =>
          respond(
            c,
            TopicChange,
            await moveTopics(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/visibility-topic-mark',
        validator('json', (raw) => input(MarkTopics, raw)),
        async (c) =>
          respond(
            c,
            TopicsMarked,
            await markTopics(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/visibility-topic-assign',
        validator('json', (raw) => input(AssignTopic, raw)),
        async (c) =>
          respond(
            c,
            QuestionBatchResult,
            await changeQuestions(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              {
                action: 'topic',
                ...c.req.valid('json'),
              },
            ),
            200,
          ),
      )
      .post(
        '/visibility-topic-undo',
        validator('json', (raw) => input(TopicUndo, raw)),
        async (c) =>
          respond(
            c,
            TopicUndone,
            await undoTopics(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/visibility-brand',
        validator('json', (raw) => input(z.strictObject({}), raw)),
        async (c) =>
          respond(
            c,
            OwnBrand,
            await readOwnBrand(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
            ),
            200,
          ),
      )
      .post(
        '/visibility-brand-save',
        validator('json', (raw) => input(SaveOwnBrand, raw)),
        async (c) =>
          respond(
            c,
            OwnBrand,
            await saveOwnBrand(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/visibility-rival-names',
        validator('json', (raw) => input(z.strictObject({}), raw)),
        async (c) =>
          respond(
            c,
            NamedRivals,
            await listRivals(db, await actor(c.req.raw), input(WorkspaceId, c.req.param('workspaceId'))),
            200,
          ),
      )
      .post(
        '/visibility-rival-rename',
        validator('json', (raw) => input(RivalNames, raw)),
        async (c) =>
          respond(
            c,
            NamedRival,
            await nameRival(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/visibility-rivals',
        validator('json', (raw) => input(AdoptRivals, raw)),
        async (c) =>
          respond(
            c,
            AdoptedRivals,
            await adoptRivals(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/market-offers',
        validator('json', (raw) => input(RequestedSelection, raw)),
        async (c) =>
          respond(
            c,
            MarketOffers,
            await marketOffers(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
              library,
              supplier,
            ),
            200,
          ),
      )
      .post(
        '/quote-market',
        validator('json', (raw) => input(QuoteMarket, raw)),
        async (c) => {
          const user = await actor(c.req.raw)
          return respond(
            c,
            MarketQuote,
            await withoutSupplier(
              db,
              user,
              await quoteMarket(
                db,
                user,
                input(WorkspaceId, c.req.param('workspaceId')),
                c.req.valid('json'),
                supplier,
              ),
              balanceMarket,
            ),
            200,
          )
        },
      )
      .post(
        '/market-series',
        validator('json', (raw) => input(SeriesPage, raw)),
        async (c) =>
          respond(
            c,
            MarketSeriesPage,
            await series.list(
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json').page,
            ),
            200,
          ),
      )
      .post(
        '/preview-market-series',
        validator('json', (raw) => input(QuoteMarketSeries, raw)),
        async (c) =>
          respond(
            c,
            MarketSeries,
            await series.preview(
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/change-market-series',
        validator('json', (raw) => input(MarketSeriesCommand, raw)),
        async (c) =>
          respond(
            c,
            MarketSeries,
            await series.change(
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/area-schedules',
        validator('json', (raw) => input(SeriesPage, raw)),
        async (c) =>
          respond(
            c,
            AreaSchedulePage,
            await areas.list(
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json').page,
            ),
            200,
          ),
      )
      .post(
        '/preview-area-schedule',
        validator('json', (raw) => input(AreaPreviewInput, raw)),
        async (c) => {
          const user = await actor(c.req.raw)
          return respond(
            c,
            AreaQuote,
            await withoutSupplier(
              db,
              user,
              await areas.preview(
                user,
                input(WorkspaceId, c.req.param('workspaceId')),
                c.req.valid('json'),
              ),
              balanceArea,
            ),
            200,
          )
        },
      )
      .post(
        '/change-area-schedule',
        validator('json', (raw) => input(AreaChangeInput, raw)),
        async (c) =>
          respond(
            c,
            AreaScheduleResult,
            await areas.change(
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/area-now',
        validator('json', (raw) => input(AskAreaNow, raw)),
        async (c) =>
          respond(
            c,
            AreaNow,
            await now.read(
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/preview-area-now',
        validator('json', (raw) => input(PreviewShown, raw)),
        async (c) => {
          const user = await actor(c.req.raw)
          const site = input(WorkspaceId, c.req.param('workspaceId'))
          const quote = await now.preview(user, site, c.req.valid('json'))
          return respond(c, AreaQuote, await withoutSupplier(db, user, quote, balanceArea), 200)
        },
      )
      .post(
        '/local-overview',
        validator('json', (raw) => input(LocalOverviewQuery, raw)),
        async (c) => {
          const user = await actor(c.req.raw)
          const site = input(WorkspaceId, c.req.param('workspaceId'))
          const found = await readLocalOverview(db, user, site, c.req.valid('json'))
          return respond(c, LocalOverview, found, 200)
        },
      )
      .post(
        '/local-days',
        validator('json', (raw) => input(LocalDaysQuery, raw)),
        async (c) => {
          const user = await actor(c.req.raw)
          const site = input(WorkspaceId, c.req.param('workspaceId'))
          return respond(c, LocalDays, await readLocalDays(db, user, site, c.req.valid('json')), 200)
        },
      )
      .post(
        '/local-suggestions',
        validator('json', (raw) => input(LocalSuggestionQuery, raw)),
        async (c) => {
          const user = await actor(c.req.raw)
          const site = input(WorkspaceId, c.req.param('workspaceId'))
          const found = await suggestLocalKeywords(db, user, site, c.req.valid('json'))
          return respond(c, LocalSuggestions, found, 200)
        },
      )
      .post(
        '/local-task',
        validator('json', (raw) => input(LocalTaskInput, raw)),
        async (c) => {
          const user = await actor(c.req.raw)
          const site = input(WorkspaceId, c.req.param('workspaceId'))
          const hands = { reader: user, writer: user }
          return respond(c, TaskCreated, await openLocalTask(db, hands, site, c.req.valid('json')), 200)
        },
      )
      .post(
        '/local-rivals',
        validator('json', (raw) => input(LocalQuery.pick({ id: true, band: true }), raw)),
        async (c) => {
          const user = await actor(c.req.raw)
          const site = input(WorkspaceId, c.req.param('workspaceId'))
          return respond(c, LocalRivals, await readLocalRivals(db, user, site, c.req.valid('json')), 200)
        },
      )
      .post(
        '/measure-area',
        validator('json', (raw) => input(MeasureShown, raw)),
        async (c) =>
          respond(
            c,
            AreaScheduleResult,
            await now.measure(
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/buy-market',
        validator('json', (raw) => input(ConfirmMarket, raw)),
        async (c) =>
          respond(
            c,
            MarketOrder,
            await buyMarket(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
              supplier,
              input(QuietPurchaseCents.optional(), c.req.header(quietPurchaseHeader)),
            ),
            200,
          ),
      )
      // Stops a running purchase. Nothing was stored, so nothing is charged.
      .post('/market-orders/:orderId/cancel', async (c) =>
        respond(
          c,
          Cancellation,
          await cancelOrder(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            'market',
            input(z.uuid(), c.req.param('orderId')),
          ),
          200,
        ),
      )
      .post(
        '/take-market',
        validator('json', (raw) => input(TakeMarket, raw)),
        async (c) =>
          respond(
            c,
            MarketReceipt,
            await takeMarket(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
              library,
            ),
            200,
          ),
      )
      .post(
        '/fetch-market',
        validator('json', (raw) => input(TakeMarket, raw)),
        async (c) =>
          respond(
            c,
            MarketReceipt,
            await fetchMarket(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
              library,
            ),
            200,
          ),
      )
      .post(
        '/browse',
        validator('json', (raw) => input(Browse, raw)),
        async (c) =>
          respond(
            c,
            Index,
            await browseDocuments(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/briefing',
        validator('json', (raw) => input(KnowledgeSelection, raw)),
        async (c) => {
          const site = input(WorkspaceId, c.req.param('workspaceId'))
          const page = await readBriefing(db, await actor(c.req.raw), site, c.req.valid('json'))
          return respond(c, KnowledgePage, page, 200)
        },
      )
      .get('/:kind/:id', async (c) =>
        respond(
          c,
          Stored,
          await readDocument(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            input(Kind, c.req.param('kind')),
            input(DocumentId, c.req.param('id')),
          ),
          200,
        ),
      )
      .post(
        '/save',
        validator('json', (raw) => input(SaveDocument.or(SaveCheck), raw)),
        async (c) =>
          respond(
            c,
            Stored,
            await storeDocument(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/remove',
        validator('json', (raw) => input(DeleteDocument, raw)),
        async (c) =>
          respond(
            c,
            Removed,
            await deleteDocument(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
  )
}
export type DocumentApi = ApplyGlobalResponse<
  ReturnType<typeof documentRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
