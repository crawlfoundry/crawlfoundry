import { Readable } from 'node:stream'
import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import { KeywordId } from '@crawlfoundry/contracts/keywords'
import {
  AddCompetitor,
  AheadStarted,
  CannibalQuery,
  CompareAhead,
  CompetitorHeatmap,
  CompetitorHeatmapQuery,
  CompetitorOverlap,
  GroupQuery,
  HeatmapQuery,
  OrderKeywords,
  OverlapQuery,
  RankingCannibalization,
  RankingGroups,
  RankingHeatmap,
  RankingScatter,
  ScatterQuery,
  SerpKeywords,
  SerpKeywordsQuery,
  SerpOverview,
  SerpPage,
  SerpQuery,
  CompetitorQuery,
  CompetitorTimeline,
  CompetitorTimelineQuery,
  ExportQuery,
  MeasurePrice,
  MeasurePriceRequest,
  MeasureQuotes,
  MeasureRequest,
  RemoveView,
  RetryRequest,
  SuggestionQuery,
  SaveView,
  SavedViews,
  ViewArea,
  FixedCompetitors,
  HistoryQuery,
  KeywordHistory,
  KeywordTableQuery,
  LossDetail,
  LossDetailQuery,
  LossQuery,
  RankingCompetitors,
  RankingLosses,
  RankingMovers,
  RankingQuery,
  RankingSuggestions,
  RankingSummary,
  RankingTable,
  RankingTimeline,
  RemoveCompetitor,
  TimelineQuery,
} from '@crawlfoundry/contracts/rankings'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import {
  balanceMeasure,
  balanceMeasurePrice,
  Fault,
  withoutSupplier,
  type KeywordPolicy,
} from '@crawlfoundry/core'
import { rankingService } from '@crawlfoundry/core/rankings'
import { startBenchmark } from '@crawlfoundry/core/serp-benchmarks'
import type { Services } from '../services.ts'
import { input, respond, respondDownload, type FailureStatus } from '../transport.ts'

// Rankings read model of one workspace (docs/rankings-read.md). Bodies only,
// never query strings, and only for the signed-in app with its headers.
export function rankingRoutes({ actor, db }: Services, policy?: RateCard | KeywordPolicy) {
  const service = rankingService(db, policy)
  const site = (raw: string | undefined) => input(WorkspaceId, raw)
  return (
    new Hono()
      .basePath('/api/v1/workspaces/:workspaceId/rankings')
      .use('*', async (c, next) => {
        if (new URL(c.req.url).search) throw new Fault('invalid_request')
        if (!c.req.header('X-Crawl-Session') || !c.req.header('X-Crawl-Access'))
          throw new Fault('forbidden')
        await next()
      })
      .post(
        '/summary',
        validator('json', (raw) => input(RankingQuery, raw)),
        async (c) =>
          respond(
            c,
            RankingSummary,
            await service.summary(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/timeline',
        validator('json', (raw) => input(TimelineQuery, raw)),
        async (c) =>
          respond(
            c,
            RankingTimeline,
            await service.timeline(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/movers',
        validator('json', (raw) => input(RankingQuery, raw)),
        async (c) =>
          respond(
            c,
            RankingMovers,
            await service.movers(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/losses',
        validator('json', (raw) => input(LossQuery, raw)),
        async (c) =>
          respond(
            c,
            RankingLosses,
            await service.losses(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/losses/detail',
        validator('json', (raw) => input(LossDetailQuery, raw)),
        async (c) =>
          respond(
            c,
            LossDetail,
            await service.lossDetail(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // Opens public pages through the protected fetch service. It costs nothing.
      .post(
        '/keywords/:keywordId/ahead',
        validator('json', (raw) => input(CompareAhead, raw)),
        async (c) => {
          const [who, workspace] = [await actor(c.req.raw), site(c.req.param('workspaceId'))]
          const keywordId = input(KeywordId, c.req.param('keywordId'))
          const { url } = c.req.valid('json')
          const started = await startBenchmark(db, who, workspace, {
            ...{ keywordId, fresh: true },
            ...(url && { url }),
          })
          return respond(c, AheadStarted, { id: started?.id ?? null }, 200)
        },
      )
      .post(
        '/keywords',
        validator('json', (raw) => input(KeywordTableQuery, raw)),
        async (c) =>
          respond(
            c,
            RankingTable,
            await service.table(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/keywords/:keywordId/history',
        validator('json', (raw) => input(HistoryQuery, raw)),
        async (c) =>
          respond(
            c,
            KeywordHistory,
            await service.history(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              input(KeywordId, c.req.param('keywordId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/competitors',
        validator('json', (raw) => input(CompetitorQuery, raw)),
        async (c) =>
          respond(
            c,
            RankingCompetitors,
            await service.competitors(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/competitors/timeline',
        validator('json', (raw) => input(CompetitorTimelineQuery, raw)),
        async (c) =>
          respond(
            c,
            CompetitorTimeline,
            await service.competitorTimeline(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // Binding quotes for measuring a selection now. Confirming each quote
      // goes through the keyword orders route.
      // A free price preview from the tariff. Creates no quote.
      .post(
        '/measure/price',
        validator('json', (raw) => input(MeasurePriceRequest, raw)),
        async (c) => {
          const user = await actor(c.req.raw)
          return respond(
            c,
            MeasurePrice,
            await withoutSupplier(
              db,
              user,
              await service.measurePrice(user, site(c.req.param('workspaceId')), c.req.valid('json')),
              balanceMeasurePrice,
            ),
            200,
          )
        },
      )
      .post(
        '/measure/quotes',
        validator('json', (raw) => input(MeasureRequest, raw)),
        async (c) => {
          const user = await actor(c.req.raw)
          return respond(
            c,
            MeasureQuotes,
            await withoutSupplier(
              db,
              user,
              await service.measureQuotes(user, site(c.req.param('workspaceId')), c.req.valid('json')),
              balanceMeasure,
            ),
            200,
          )
        },
      )
      .post(
        '/measure/retry',
        validator('json', (raw) => input(RetryRequest, raw)),
        async (c) => {
          const user = await actor(c.req.raw)
          return respond(
            c,
            MeasureQuotes,
            await withoutSupplier(
              db,
              user,
              await service.retryQuotes(user, site(c.req.param('workspaceId')), c.req.valid('json')),
              balanceMeasure,
            ),
            200,
          )
        },
      )
      .post(
        '/suggestions',
        validator('json', (raw) => input(SuggestionQuery, raw)),
        async (c) =>
          respond(
            c,
            RankingSuggestions,
            await service.suggestions(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // Data depth (docs/rankings-read.md, "Data depth"): same selection as the table.
      .post(
        '/heatmap',
        validator('json', (raw) => input(HeatmapQuery, raw)),
        async (c) =>
          respond(
            c,
            RankingHeatmap,
            await service.heatmap(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/scatter',
        validator('json', (raw) => input(ScatterQuery, raw)),
        async (c) =>
          respond(
            c,
            RankingScatter,
            await service.scatter(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/groups',
        validator('json', (raw) => input(GroupQuery, raw)),
        async (c) =>
          respond(
            c,
            RankingGroups,
            await service.groups(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/cannibalization',
        validator('json', (raw) => input(CannibalQuery, raw)),
        async (c) =>
          respond(
            c,
            RankingCannibalization,
            await service.cannibalization(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/competitors/overlap',
        validator('json', (raw) => input(OverlapQuery, raw)),
        async (c) =>
          respond(
            c,
            CompetitorOverlap,
            await service.overlap(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/competitors/heatmap',
        validator('json', (raw) => input(CompetitorHeatmapQuery, raw)),
        async (c) =>
          respond(
            c,
            CompetitorHeatmap,
            await service.competitorHeatmap(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/serp',
        validator('json', (raw) => input(SerpQuery, raw)),
        async (c) =>
          respond(
            c,
            SerpOverview,
            await service.serp(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/serp/keywords',
        validator('json', (raw) => input(SerpKeywordsQuery, raw)),
        async (c) =>
          respond(
            c,
            SerpKeywords,
            await service.serpKeywords(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // Page 1 of the newest measurement of a keyword (provider data, plain text).
      .get('/keywords/:keywordId/serp', async (c) =>
        respond(
          c,
          SerpPage,
          await service.serpPage(
            await actor(c.req.raw),
            site(c.req.param('workspaceId')),
            input(KeywordId, c.req.param('keywordId')),
          ),
          200,
        ),
      )
      .get('/orders/:orderId/keywords', async (c) =>
        respond(
          c,
          OrderKeywords,
          await service.orderKeywords(
            await actor(c.req.raw),
            site(c.req.param('workspaceId')),
            input(RetryRequest.shape.orderId, c.req.param('orderId')),
          ),
          200,
        ),
      )
      // Saved views of the signed-in person for one table of the website.
      .get('/views/:area', async (c) =>
        respond(
          c,
          SavedViews,
          await service.views(
            await actor(c.req.raw),
            site(c.req.param('workspaceId')),
            input(ViewArea, c.req.param('area')),
          ),
          200,
        ),
      )
      .put(
        '/views',
        validator('json', (raw) => input(SaveView, raw)),
        async (c) =>
          respond(
            c,
            SavedViews,
            await service.saveView(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .delete(
        '/views',
        validator('json', (raw) => input(RemoveView, raw)),
        async (c) =>
          respond(
            c,
            SavedViews,
            await service.removeView(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .get('/competitors/fixed', async (c) =>
        respond(
          c,
          FixedCompetitors,
          await service.fixedCompetitors(await actor(c.req.raw), site(c.req.param('workspaceId'))),
          200,
        ),
      )
      // Adds a fixed competitor or changes its label. Needs edit access.
      .put(
        '/competitors/fixed',
        validator('json', (raw) => input(AddCompetitor, raw)),
        async (c) =>
          respond(
            c,
            FixedCompetitors,
            await service.addCompetitor(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .delete(
        '/competitors/fixed',
        validator('json', (raw) => input(RemoveCompetitor, raw)),
        async (c) =>
          respond(
            c,
            FixedCompetitors,
            await service.removeCompetitor(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/export',
        validator('json', (raw) => input(ExportQuery, raw)),
        async (c) => {
          const file = await service.exportCsv(
            await actor(c.req.raw),
            site(c.req.param('workspaceId')),
            c.req.valid('json'),
          )
          if (file.truncated) c.header('X-Crawl-Truncated', String(file.total))
          return respondDownload(c, {
            name: 'rankings.csv',
            type: 'text/csv; charset=utf-8',
            body: Readable.from([file.text]),
          })
        },
      )
  )
}
type Routes = ReturnType<typeof rankingRoutes>
export type RankingApi = ApplyGlobalResponse<Routes, { [S in FailureStatus]: { json: Problem } }>
