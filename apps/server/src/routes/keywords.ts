import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { z } from 'zod'
import {
  OrderId,
  KeywordOrder,
  KeywordOrders,
  KeywordQuote,
  ConfirmOrder,
  QuoteRequest,
  type RateCard,
} from '@crawlfoundry/contracts/keyword-orders'
import {
  CampaignCommand,
  CampaignWindow,
  CampaignMatrix,
  RankCampaign,
  RankCampaigns,
  RankHistory,
} from '@crawlfoundry/contracts/rank-campaigns'
import { UrlInput } from '@crawlfoundry/contracts/reader'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  BulkKeywords,
  BulkResult,
  Comparison,
  ComparisonQuery,
  ContentRankings,
  CreateListInput,
  DeleteListResult,
  DeleteSavedViewResult,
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
} from '@crawlfoundry/contracts/keywords'
import {
  Fault,
  keywordOrderService,
  type KeywordPolicy,
  comparison,
  contentRankings,
  suggest,
  suggestQuestions,
  suggestionStatus,
  lookupKeywords,
  library,
  keyword,
  keywordResults,
  importKeywords,
  modifyKeywords,
  addReading,
} from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

export function keywordRoutes(
  { db: base, actor }: Services,
  set?: string,
  rates?: RateCard | KeywordPolicy,
  direct?: DirectAutocomplete,
) {
  const orders = keywordOrderService(base, rates)
  const { db } = orders
  return new Hono()
    .basePath('/api/v1/workspaces/:workspaceId/keywords')
    .use('*', async (c, next) => {
      if (new URL(c.req.url).search) throw new Fault('invalid_request')
      if (!c.req.header('X-Crawl-Session') || !c.req.header('X-Crawl-Access'))
        throw new Fault('forbidden')
      await next()
    })
    .get('/campaigns/page/:page', async (c) =>
      respond(
        c,
        RankCampaigns,
        await orders.campaigns.list(
          await actor(c.req.raw),
          input(WorkspaceId, c.req.param('workspaceId')),
          input(
            z
              .string()
              .regex(/^[1-9]\d{0,3}$/)
              .transform(Number),
            c.req.param('page'),
          ),
        ),
        200,
      ),
    )
    .get('/campaigns/:id/runs', async (c) =>
      respond(
        c,
        RankHistory,
        await orders.campaigns.runs(
          await actor(c.req.raw),
          input(WorkspaceId, c.req.param('workspaceId')),
          input(OrderId, c.req.param('id')),
        ),
        200,
      ),
    )
    .post(
      '/campaigns/:id/matrix',
      validator('json', (raw) => input(CampaignWindow, raw)),
      async (c) =>
        respond(
          c,
          CampaignMatrix,
          await orders.campaigns.matrix(
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            input(OrderId, c.req.param('id')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/campaigns',
      validator('json', (raw) => input(CampaignCommand, raw)),
      async (c) =>
        respond(
          c,
          RankCampaign,
          await orders.campaigns.change(
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .get('/orders', async (c) =>
      respond(
        c,
        KeywordOrders,
        await orders.list(await actor(c.req.raw), input(WorkspaceId, c.req.param('workspaceId'))),
        200,
      ),
    )
    .post(
      '/quotes',
      validator('json', (raw) => input(QuoteRequest, raw)),
      async (c) =>
        respond(
          c,
          KeywordQuote,
          await orders.quote(
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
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
          ),
          202,
        ),
    )
    .get('/content/:auditId/:urlId', async (c) =>
      respond(
        c,
        ContentRankings,
        await contentRankings(db, await actor(c.req.raw), input(UrlInput, c.req.param())),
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
          await library(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            { kind: 'matrix', input: c.req.valid('json') },
          ),
          200,
        ),
    )
    .get('/lists', async (c) =>
      respond(
        c,
        KeywordLists,
        await library(
          db,
          await actor(c.req.raw),
          input(WorkspaceId, c.req.param('workspaceId')),
          { kind: 'lists' },
        ),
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
        await library(
          db,
          await actor(c.req.raw),
          input(WorkspaceId, c.req.param('workspaceId')),
          { kind: 'views' },
        ),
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
      '/import',
      validator('json', (raw) => input(ImportKeywords, raw)),
      async (c) =>
        respond(
          c,
          MutationResult,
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
}
export type KeywordApi = ApplyGlobalResponse<
  ReturnType<typeof keywordRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
