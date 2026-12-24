import { ConfirmMarket, MarketQuote, MarketOrder } from '@crawlfoundry/contracts/market-orders'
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
import { AnswerExport, AnswerExportQuery } from '@crawlfoundry/contracts/visibility-export'
import { VisibilitySchedulePage } from '@crawlfoundry/contracts/visibility-schedule'
import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  AreaQuote,
  AreaQuoteRequest,
  AreaScheduleCommand,
  AreaSchedulePage,
  AreaScheduleResult,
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
  Fault,
  type VisibilityService,
  areaScheduleService,
  visibility,
  adoptRivals,
  exportCitations,
  readAnswerExport,
  readCitationQuestions,
  readCitations,
  readVisibilitySummary,
  browseDocuments,
  readBriefing,
  readDocument,
  storeDocument,
  deleteDocument,
} from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

const SeriesPage = z.strictObject({ page: z.int().min(1).max(9999) })

export function documentRoutes(
  { db, actor }: Services,
  runs: VisibilityService,
  library?: MarketLibrary,
  supplier?: SupplierSource,
  rates?: RateCard | ((s: SupplierScope) => RateCard | undefined),
  // The Cloud card. Every customer pays its checks from the balance.
  hosted?: RateCard,
) {
  if (supplier) runs.attachSupplier?.(supplier)
  const series = marketSeriesService(db, supplier)
  // An installation profile resolves rates for each workspace. A file profile has one card.
  const fixedRates =
    typeof rates === 'function'
      ? undefined
      : (rates ?? (supplier && typeof supplier !== 'function' ? keywordRates(supplier) : undefined))
  const areas = areaScheduleService(db, typeof rates === 'function' ? rates : () => fixedRates, hosted)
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
        '/visibility-runs',
        validator('json', (raw) => input(VisibilityAction, raw)),
        async (c) =>
          respond(
            c,
            VisibilityState,
            await runs.change(
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
              c.req.raw.signal,
              supplier,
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
        async (c) =>
          respond(
            c,
            MarketQuote,
            await quoteMarket(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
              supplier,
            ),
            200,
          ),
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
        validator('json', (raw) => input(AreaQuoteRequest, raw)),
        async (c) =>
          respond(
            c,
            AreaQuote,
            await areas.preview(
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/change-area-schedule',
        validator('json', (raw) => input(AreaScheduleCommand, raw)),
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
        async (c) =>
          respond(
            c,
            KnowledgePage,
            await readBriefing(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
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
