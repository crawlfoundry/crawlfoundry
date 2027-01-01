import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { z } from 'zod'
import { QuietPurchaseCents, quietPurchaseHeader } from '@crawlfoundry/contracts/account'
import {
  BatchOrders,
  BatchQuote,
  BatchQuoteRequest,
  ConfirmBatch,
  KeywordOrder,
  KeywordOrders,
  KeywordQuote,
  ConfirmOrder,
  QuoteRequest,
  type RateCard,
} from '@crawlfoundry/contracts/keyword-orders'
import { UrlInput } from '@crawlfoundry/contracts/reader'
import {
  ConfirmKeywordData,
  KeywordDataOrders,
  KeywordDataQuote,
  KeywordDataQuoteRequest,
  SupplierOrders,
} from '@crawlfoundry/contracts/data-suppliers'
import { Cancellation } from '@crawlfoundry/contracts/cancellation'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  BulkKeywords,
  BulkResult,
  Comparison,
  ComparisonQuery,
  ContentRankingPeriod,
  ContentRankings,
  CreateListInput,
  DeleteListResult,
  DeleteSavedViewResult,
  FromQuestions,
  QuestionsSaved,
  type DirectAutocomplete,
  Suggestions,
  SuggestionQuery,
  SuggestionStatus,
  KeywordId,
  KeywordLists,
  KeywordMatrix,
  KeywordMatrixQuery,
  ListId,
  ListMutationResult,
  Filter,
  ImportKeywords,
  ImportResult,
  ModifyKeywords,
  AddReading,
  MutationResult,
  Library,
  KeywordLookup,
  KeywordMatches,
  KeywordResultsQuery,
  KeywordResults,
  Detail,
  SavedViewId,
  SavedViewMutationResult,
  SavedViews,
  SaveViewInput,
  UpdateListInput,
  CreateTagInput,
  DeleteTagResult,
  KeywordScatter,
  KeywordScatterQuery,
  KeywordSpread,
  KeywordSpreadQuery,
  KeywordTags,
  KeywordStages,
  SaveStagesInput,
  ListPreview,
  ListPreviewQuery,
  SerpMoves,
  SerpMovesQuery,
  TagId,
  TagMutationResult,
  UpdateTagInput,
} from '@crawlfoundry/contracts/keywords'
import {
  cancelOrder,
  Fault,
  keywordBatches,
  keywordDataService,
  keywordOrderService,
  type KeywordPolicy,
  comparison,
  contentRankings,
  suggest,
  suggestQuestions,
  saveQuestions,
  suggestionStatus,
  lookupKeywords,
  library,
  keyword,
  keywordResults,
  importKeywords,
  modifyKeywords,
  addReading,
  keywordTags,
  createKeywordTag,
  keywordStages,
  saveKeywordStages,
  updateKeywordTag,
  deleteKeywordTag,
  previewKeywordList,
  keywordScatter,
  keywordSpread,
  keywordSerpMoves,
  balanceBatch,
  balanceQuote,
  withoutSupplier,
} from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, sessionOnly, type FailureStatus } from '../transport.ts'

export function keywordRoutes(
  { db: base, actor }: Services,
  set?: string,
  rates?: RateCard | KeywordPolicy,
  direct?: DirectAutocomplete,
) {
  const orders = keywordOrderService(base, rates)
  const batches = keywordBatches(orders)
  const data = keywordDataService(orders.db, orders, batches)
  const { db } = orders
  const person = sessionOnly(actor)
  return (
    new Hono()
      .basePath('/api/v1/workspaces/:workspaceId/keywords')
      .use('*', async (c, next) => {
        if (!c.req.header('X-Crawl-Session') || !c.req.header('X-Crawl-Access'))
          throw new Fault('forbidden')
        await next()
      })
      .get(
        '/content/:auditId/:urlId',
        validator('query', (raw) => input(ContentRankingPeriod, raw)),
        async (c) => {
          const { since } = c.req.valid('query')
          const target = input(UrlInput, c.req.param())
          const rows = await contentRankings(
            db,
            await actor(c.req.raw),
            target,
            since === undefined ? undefined : Number(since),
          )
          return respond(c, ContentRankings, rows, 200)
        },
      )
      .use('*', async (c, next) => {
        if (new URL(c.req.url).search) throw new Fault('invalid_request')
        await next()
      })
      .get('/orders', async (c) =>
        respond(
          c,
          KeywordOrders,
          await orders.list(await actor(c.req.raw), input(WorkspaceId, c.req.param('workspaceId'))),
          200,
        ),
      )
      // Stops a running order. Nothing was published, so nothing is charged.
      .post('/orders/:orderId/cancel', async (c) =>
        respond(
          c,
          Cancellation,
          await cancelOrder(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            'keywords',
            input(z.uuid(), c.req.param('orderId')),
          ),
          200,
        ),
      )
      .post(
        '/quotes',
        validator('json', (raw) => input(QuoteRequest, raw)),
        async (c) => {
          const user = await actor(c.req.raw)
          return respond(
            c,
            KeywordQuote,
            await withoutSupplier(
              db,
              user,
              await orders.quote(
                user,
                input(WorkspaceId, c.req.param('workspaceId')),
                c.req.valid('json'),
              ),
              balanceQuote,
            ),
            200,
          )
        },
      )
      .post(
        '/orders',
        validator('json', (raw) => input(ConfirmOrder, raw)),
        async (c) =>
          respond(
            c,
            KeywordOrder,
            await orders.admit(
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              input(z.uuid(), c.req.header('Idempotency-Key')),
              c.req.valid('json'),
              input(QuietPurchaseCents.optional(), c.req.header(quietPurchaseHeader)),
            ),
            202,
          ),
      )
      // More than 100 keywords: one preview and one confirmation for up to ten orders.
      .post(
        '/quotes/batch',
        validator('json', (raw) => input(BatchQuoteRequest, raw)),
        async (c) => {
          const user = await actor(c.req.raw)
          return respond(
            c,
            BatchQuote,
            await withoutSupplier(
              db,
              user,
              await batches.quote(
                user,
                input(WorkspaceId, c.req.param('workspaceId')),
                c.req.valid('json'),
              ),
              balanceBatch,
            ),
            200,
          )
        },
      )
      .post(
        '/orders/batch',
        validator('json', (raw) => input(ConfirmBatch, raw)),
        async (c) =>
          respond(
            c,
            BatchOrders,
            await batches.admit(
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              input(z.uuid(), c.req.header('Idempotency-Key')),
              c.req.valid('json'),
            ),
            202,
          ),
      )
      // Search volumes from the leading supplier and once from the other one for what is missing. One
      // price and one consent, but an order and a receipt for each supplier. Programs buy from the
      // second supplier once its operator allows it.
      .post(
        '/quotes/data',
        validator('json', (raw) => input(KeywordDataQuoteRequest, raw)),
        async (c) => {
          const user = await person(c.req.raw)
          const site = input(WorkspaceId, c.req.param('workspaceId'))
          const quote = await data.quote(user, site, c.req.valid('json'))
          const first = quote.first && (await withoutSupplier(db, user, quote.first, balanceBatch))
          return respond(c, KeywordDataQuote, { ...quote, first }, 200)
        },
      )
      .get('/orders/data', async (c) =>
        respond(
          c,
          SupplierOrders,
          await data.list(await person(c.req.raw), input(WorkspaceId, c.req.param('workspaceId'))),
          200,
        ),
      )
      .post(
        '/orders/data',
        validator('json', (raw) => input(ConfirmKeywordData, raw)),
        async (c) =>
          respond(
            c,
            KeywordDataOrders,
            await data.confirm(
              await person(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              input(z.uuid(), c.req.header('Idempotency-Key')),
              c.req.valid('json'),
            ),
            202,
          ),
      )
      .post('/orders/data/:orderId/cancel', async (c) =>
        respond(
          c,
          Cancellation,
          await cancelOrder(
            db,
            await person(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            'discovery',
            input(z.uuid(), c.req.param('orderId')),
          ),
          200,
        ),
      )
      .post(
        '/compare',
        validator('json', (raw) => input(ComparisonQuery, raw)),
        async (c) =>
          respond(
            c,
            Comparison,
            await comparison(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/lookup',
        validator('json', (raw) => input(KeywordLookup, raw)),
        async (c) =>
          respond(
            c,
            KeywordMatches,
            await lookupKeywords(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/results',
        validator('json', (raw) => input(KeywordResultsQuery, raw)),
        async (c) =>
          respond(
            c,
            KeywordResults,
            await keywordResults(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/search',
        validator('json', (raw) => input(Filter, raw)),
        async (c) =>
          respond(
            c,
            Library,
            await library(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/matrix',
        validator('json', (raw) => input(KeywordMatrixQuery, raw)),
        async (c) =>
          respond(
            c,
            KeywordMatrix,
            await library(db, await actor(c.req.raw), input(WorkspaceId, c.req.param('workspaceId')), {
              kind: 'matrix',
              input: c.req.valid('json'),
            }),
            200,
          ),
      )
      .get('/lists', async (c) =>
        respond(
          c,
          KeywordLists,
          await library(db, await actor(c.req.raw), input(WorkspaceId, c.req.param('workspaceId')), {
            kind: 'lists',
          }),
          200,
        ),
      )
      .post(
        '/lists',
        validator('json', (raw) => input(CreateListInput, raw)),
        async (c) =>
          respond(
            c,
            ListMutationResult,
            await modifyKeywords(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              { kind: 'createList', input: c.req.valid('json') },
            ),
            200,
          ),
      )
      .patch(
        '/lists/:listId',
        validator('json', (raw) => input(UpdateListInput, raw)),
        async (c) =>
          respond(
            c,
            ListMutationResult,
            await modifyKeywords(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              {
                kind: 'updateList',
                id: input(ListId, c.req.param('listId')),
                input: c.req.valid('json'),
              },
            ),
            200,
          ),
      )
      .delete('/lists/:listId', async (c) =>
        respond(
          c,
          DeleteListResult,
          await modifyKeywords(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            { kind: 'deleteList', id: input(ListId, c.req.param('listId')) },
          ),
          200,
        ),
      )
      .get('/views', async (c) =>
        respond(
          c,
          SavedViews,
          await library(db, await actor(c.req.raw), input(WorkspaceId, c.req.param('workspaceId')), {
            kind: 'views',
          }),
          200,
        ),
      )
      .post(
        '/views',
        validator('json', (raw) => input(SaveViewInput, raw)),
        async (c) =>
          respond(
            c,
            SavedViewMutationResult,
            await modifyKeywords(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              { kind: 'createView', input: c.req.valid('json') },
            ),
            200,
          ),
      )
      .patch(
        '/views/:viewId',
        validator('json', (raw) => input(SaveViewInput, raw)),
        async (c) =>
          respond(
            c,
            SavedViewMutationResult,
            await modifyKeywords(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              {
                kind: 'updateView',
                id: input(SavedViewId, c.req.param('viewId')),
                input: c.req.valid('json'),
              },
            ),
            200,
          ),
      )
      .get('/stages', async (c) =>
        respond(
          c,
          KeywordStages,
          await keywordStages(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
          ),
          200,
        ),
      )
      .put(
        '/stages',
        validator('json', (raw) => input(SaveStagesInput, raw)),
        async (c) =>
          respond(
            c,
            KeywordStages,
            await saveKeywordStages(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .get('/tags', async (c) =>
        respond(
          c,
          KeywordTags,
          await keywordTags(db, await actor(c.req.raw), input(WorkspaceId, c.req.param('workspaceId'))),
          200,
        ),
      )
      .post(
        '/tags',
        validator('json', (raw) => input(CreateTagInput, raw)),
        async (c) =>
          respond(
            c,
            TagMutationResult,
            await createKeywordTag(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .patch(
        '/tags/:tagId',
        validator('json', (raw) => input(UpdateTagInput, raw)),
        async (c) =>
          respond(
            c,
            TagMutationResult,
            await updateKeywordTag(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              input(TagId, c.req.param('tagId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .delete('/tags/:tagId', async (c) =>
        respond(
          c,
          DeleteTagResult,
          await deleteKeywordTag(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            input(TagId, c.req.param('tagId')),
          ),
          200,
        ),
      )
      .post(
        '/list-preview',
        validator('json', (raw) => input(ListPreviewQuery, raw)),
        async (c) =>
          respond(
            c,
            ListPreview,
            await previewKeywordList(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/scatter',
        validator('json', (raw) => input(KeywordScatterQuery, raw)),
        async (c) =>
          respond(
            c,
            KeywordScatter,
            await keywordScatter(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/spread',
        validator('json', (raw) => input(KeywordSpreadQuery, raw)),
        async (c) =>
          respond(
            c,
            KeywordSpread,
            await keywordSpread(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/serp-moves',
        validator('json', (raw) => input(SerpMovesQuery, raw)),
        async (c) =>
          respond(
            c,
            SerpMoves,
            await keywordSerpMoves(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .delete('/views/:viewId', async (c) =>
        respond(
          c,
          DeleteSavedViewResult,
          await modifyKeywords(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            { kind: 'deleteView', id: input(SavedViewId, c.req.param('viewId')) },
          ),
          200,
        ),
      )
      .post(
        '/bulk',
        validator('json', (raw) => input(BulkKeywords, raw)),
        async (c) =>
          respond(
            c,
            BulkResult,
            await modifyKeywords(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              { kind: 'bulk', input: c.req.valid('json') },
            ),
            200,
          ),
      )
      .get('/suggestions', async (c) =>
        respond(
          c,
          SuggestionStatus,
          await suggestionStatus(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            !!set,
            direct,
          ),
          200,
        ),
      )
      .post(
        '/suggest',
        validator('json', (raw) => input(SuggestionQuery, raw)),
        async (c) =>
          respond(
            c,
            Suggestions,
            await suggest(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              set,
              c.req.valid('json'),
              c.req.raw.signal,
              direct,
            ),
            200,
          ),
      )
      .post(
        '/suggest-questions',
        validator('json', (raw) => input(SuggestionQuery, raw)),
        async (c) =>
          respond(
            c,
            Suggestions,
            await suggestQuestions(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              set,
              c.req.valid('json'),
              c.req.raw.signal,
              direct,
            ),
            200,
          ),
      )
      .get('/:id', async (c) =>
        respond(
          c,
          Detail,
          await keyword(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            input(KeywordId, c.req.param('id')),
          ),
          200,
        ),
      )
      .post(
        '/from-questions',
        validator('json', (raw) => input(FromQuestions, raw)),
        async (c) =>
          respond(
            c,
            QuestionsSaved,
            await saveQuestions(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/import',
        validator('json', (raw) => input(ImportKeywords, raw)),
        async (c) =>
          respond(
            c,
            ImportResult,
            await importKeywords(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/modify',
        validator('json', (raw) => input(ModifyKeywords, raw)),
        async (c) =>
          respond(
            c,
            MutationResult,
            await modifyKeywords(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/readings',
        validator('json', (raw) => input(AddReading, raw)),
        async (c) =>
          respond(
            c,
            MutationResult,
            await addReading(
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
export type KeywordApi = ApplyGlobalResponse<
  ReturnType<typeof keywordRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
