import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { z } from 'zod'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import { BulkSave } from '@crawlfoundry/contracts/agent/bulk-checks'
import { Cancellation } from '@crawlfoundry/contracts/cancellation'
import {
  AnswerOffer,
  AskEvaluation,
  BuyEvaluation,
  CandidatesInput,
  CheckCandidates,
  CheckedFilter,
  CheckMarked,
  CheckMarks,
  CheckPage,
  CheckPoints,
  CheckQuery,
  CheckSaved,
  CheckTargets,
  EvaluationBack,
  EvaluationOrdered,
  EvaluationOrders,
  EvaluationQuote,
  EvaluationRestored,
  EvaluationTrash,
  EvaluationTrashed,
  ProfileBoard,
  ProfileQuery,
  ReviewPage,
  ReviewQuery,
  TrendCourse,
  TrendPage,
  TrendQuery,
  WriteAnswer,
  WrittenAnswer,
} from '@crawlfoundry/contracts/evaluations'
import { cancelOrder, Fault } from '@crawlfoundry/core'
import type { EvaluationService } from '@crawlfoundry/core/evaluations'
import type { ReviewAnswers } from '@crawlfoundry/core/review-answers'
import type { Services } from '../services.ts'
import { input, programInput, respond, type FailureStatus } from '../transport.ts'

// Search trends, checks of many domains, listings and reviews for people in the browser.
export function evaluationRoutes(
  { db, actor }: Services,
  service: EvaluationService,
  answers: ReviewAnswers,
) {
  const site = (raw: string) => input(WorkspaceId, raw)
  return (
    new Hono()
      .basePath('/api/v1/workspaces/:workspaceId/evaluations')
      .use('*', async (c, next) => {
        if (!c.req.header('X-Crawl-Session') || !c.req.header('X-Crawl-Access'))
          throw new Fault('forbidden')
        if (c.req.header('Authorization')) throw new Fault('forbidden')
        if (new URL(c.req.url).search) throw new Fault('invalid_request')
        await next()
      })
      // Free of charge. Freezes the price for a few minutes. Names the field somebody typed wrong.
      .post(
        '/quotes',
        validator('json', (raw) => programInput(AskEvaluation, raw)),
        async (c) =>
          respond(
            c,
            EvaluationQuote,
            await service.quote(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/orders',
        validator('json', (raw) => input(BuyEvaluation, raw)),
        async (c) =>
          respond(
            c,
            EvaluationOrdered,
            await service.buy(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              input(z.uuid(), c.req.header('Idempotency-Key')),
              c.req.valid('json'),
            ),
            202,
          ),
      )
      .get('/orders', async (c) =>
        respond(
          c,
          EvaluationOrders,
          await service.orders(await actor(c.req.raw), site(c.req.param('workspaceId'))),
          200,
        ),
      )
      .post('/orders/:orderId/cancel', async (c) =>
        respond(
          c,
          Cancellation,
          await cancelOrder(
            db,
            await actor(c.req.raw),
            site(c.req.param('workspaceId')),
            'discovery',
            input(z.uuid(), c.req.param('orderId')),
          ),
          200,
        ),
      )
      .post(
        '/trash',
        validator('json', (raw) => input(EvaluationTrash, raw)),
        async (c) =>
          respond(
            c,
            EvaluationTrashed,
            await service.remove(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/trash/restore',
        validator('json', (raw) => input(EvaluationBack, raw)),
        async (c) =>
          respond(
            c,
            EvaluationRestored,
            await service.restore(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json').ids,
            ),
            200,
          ),
      )
      // Filters of a table do not fit into an address.
      .post(
        '/trends',
        validator('json', (raw) => input(TrendQuery, raw)),
        async (c) =>
          respond(
            c,
            TrendPage,
            await service.trends(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .get('/trends/:trendId', async (c) =>
        respond(
          c,
          TrendCourse,
          await service.trend(
            await actor(c.req.raw),
            site(c.req.param('workspaceId')),
            input(z.uuid(), c.req.param('trendId')),
          ),
          200,
        ),
      )
      .post(
        '/checks',
        validator('json', (raw) => input(CheckQuery, raw)),
        async (c) =>
          respond(
            c,
            CheckPage,
            await service.checks(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/checks/points',
        validator('json', (raw) => input(CheckedFilter, raw)),
        async (c) =>
          respond(
            c,
            CheckPoints,
            await service.points(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/checks/targets',
        validator('json', (raw) => input(CheckedFilter, raw)),
        async (c) =>
          respond(
            c,
            CheckTargets,
            await service.targets(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/checks/candidates',
        validator('json', (raw) => input(CandidatesInput, raw)),
        async (c) =>
          respond(
            c,
            CheckCandidates,
            await service.candidates(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/checks/save',
        validator('json', (raw) => programInput(BulkSave, raw)),
        async (c) =>
          respond(
            c,
            CheckSaved,
            await service.save(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/checks/marks',
        validator('json', (raw) => input(CheckMarks, raw)),
        async (c) =>
          respond(
            c,
            CheckMarked,
            await service.mark(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/profiles',
        validator('json', (raw) => input(ProfileQuery, raw)),
        async (c) =>
          respond(
            c,
            ProfileBoard,
            await service.profiles(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/reviews',
        validator('json', (raw) => input(ReviewQuery, raw)),
        async (c) =>
          respond(
            c,
            ReviewPage,
            await service.reviews(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // A suggested answer to one review: what it costs, and one paid call.
      .post(
        '/reviews/:reviewId/answer/quote',
        validator('json', (raw) => input(z.strictObject({ payWith: z.literal('wallet') }), raw)),
        async (c) =>
          respond(
            c,
            AnswerOffer,
            await answers.read(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              input(z.uuid(), c.req.param('reviewId')),
              c.req.valid('json').payWith,
            ),
            200,
          ),
      )
      .get('/reviews/:reviewId/answer', async (c) =>
        respond(
          c,
          AnswerOffer,
          await answers.read(
            await actor(c.req.raw),
            site(c.req.param('workspaceId')),
            input(z.uuid(), c.req.param('reviewId')),
          ),
          200,
        ),
      )
      .post(
        '/reviews/:reviewId/answer',
        validator('json', (raw) => input(WriteAnswer, raw)),
        async (c) =>
          respond(
            c,
            WrittenAnswer,
            await answers.write(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              input(z.uuid(), c.req.param('reviewId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
  )
}
export type EvaluationApi = ApplyGlobalResponse<
  ReturnType<typeof evaluationRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
