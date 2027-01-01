import { Readable } from 'node:stream'
import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { z } from 'zod'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import { QuietPurchaseCents, quietPurchaseHeader } from '@crawlfoundry/contracts/account'
import {
  CandidateDetail,
  CandidateDetailQuery,
  CandidatePage,
  CandidateQuery,
  ConfirmDiscovery,
  CreateRun,
  DeletedRun,
  DiscoveryBudget,
  DiscoveryOrder,
  DiscoveryOrders,
  DiscoveryPreview,
  discoveryPreviewHeader,
  DiscoveryPreviewId,
  DiscoveryPrice,
  DiscoveryQuote,
  DiscoveryReceipt,
  EditCandidates,
  EditedCandidates,
  ExtendRun,
  UpdateRun,
  FanoutMatrix,
  FanoutModels,
  StartMarket,
  SearchConsoleStarts,
  CompetitorSuggestions,
  LiveSuggest,
  LiveSuggestions,
  PriceDiscovery,
  QuoteDiscovery,
  RunList,
  RunListQuery,
  RunNumber,
  RunSummary,
  SaveCandidates,
  SavedCandidates,
  Topics,
} from '@crawlfoundry/contracts/keyword-discovery'
import { Cancellation } from '@crawlfoundry/contracts/cancellation'
import { QuestionSourceQuery, QuestionSources } from '@crawlfoundry/contracts/connect-link'
import {
  balanceDiscovery,
  cancelOrder,
  Fault,
  researchEdits,
  withoutSupplier,
  type KeywordDiscovery,
} from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, respondDownload, sessionOnly, type FailureStatus } from '../transport.ts'

const Number = z
  .string()
  .regex(/^[1-9]\d{0,9}$/)
  .transform((value) => RunNumber.parse(globalThis.Number(value)))

// Keyword discovery of one workspace. Bodies only, never query strings, and
// only for the signed-in app with its session and access headers.
export function keywordDiscoveryRoutes({ db, actor }: Services, discovery: KeywordDiscovery) {
  const person = sessionOnly(actor)
  const site = (raw: string | undefined) => input(WorkspaceId, raw)
  const run = (raw: string | undefined) => input(Number, raw)
  return (
    new Hono()
      .basePath('/api/v1/workspaces/:workspaceId/keyword-discovery')
      .use('*', async (c, next) => {
        if (new URL(c.req.url).search) throw new Fault('invalid_request')
        if (!c.req.header('X-Crawl-Session') || !c.req.header('X-Crawl-Access'))
          throw new Fault('forbidden')
        await next()
      })
      .post(
        '/question-sources',
        validator('json', (raw) => input(QuestionSourceQuery, raw)),
        async (c) => {
          const user = await actor(c.req.raw)
          const siteId = site(c.req.param('workspaceId'))
          const visibility = c.req.valid('json').ai ? user : undefined
          return respond(
            c,
            QuestionSources,
            await discovery.questionSources(user, siteId, visibility),
            200,
          )
        },
      )
      .get('/runs', async (c) =>
        respond(
          c,
          RunList,
          await discovery.list(await actor(c.req.raw), site(c.req.param('workspaceId'))),
          200,
        ),
      )
      .post(
        '/runs/list',
        validator('json', (raw) => input(RunListQuery, raw)),
        async (c) =>
          respond(
            c,
            RunList,
            await discovery.list(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/runs',
        validator('json', (raw) => input(CreateRun, raw)),
        async (c) =>
          respond(
            c,
            RunSummary,
            await discovery.create(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            202,
          ),
      )
      .get('/runs/:number', async (c) =>
        respond(
          c,
          RunSummary,
          await discovery.get(
            await actor(c.req.raw),
            site(c.req.param('workspaceId')),
            run(c.req.param('number')),
          ),
          200,
        ),
      )
      // Name and pin.
      .patch(
        '/runs/:number',
        validator('json', (raw) => input(UpdateRun, raw)),
        async (c) =>
          respond(
            c,
            RunSummary,
            await discovery.update(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              run(c.req.param('number')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // Moves a run to the trash for 30 days. Open work is a conflict.
      .delete('/runs/:number', async (c) =>
        respond(
          c,
          DeletedRun,
          await discovery.remove(
            await actor(c.req.raw),
            site(c.req.param('workspaceId')),
            run(c.req.param('number')),
          ),
          200,
        ),
      )
      .post(
        '/runs/:number/seeds',
        validator('json', (raw) => input(ExtendRun, raw)),
        async (c) =>
          respond(
            c,
            RunSummary,
            await discovery.extend(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              run(c.req.param('number')),
              c.req.valid('json'),
            ),
            202,
          ),
      )
      .post(
        '/runs/:number/candidates',
        validator('json', (raw) => input(CandidateQuery, raw)),
        async (c) =>
          respond(
            c,
            CandidatePage,
            await discovery.candidates(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              run(c.req.param('number')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // Detail of one candidate: position history and related candidates.
      .post(
        '/runs/:number/detail',
        validator('json', (raw) => input(CandidateDetailQuery, raw)),
        async (c) =>
          respond(
            c,
            CandidateDetail,
            await discovery.detail(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              run(c.req.param('number')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // The highest competitor price before a domain is chosen. Stores nothing.
      .post(
        '/runs/:number/price',
        validator('json', (raw) => input(PriceDiscovery, raw)),
        async (c) => {
          const user = await actor(c.req.raw)
          return respond(
            c,
            DiscoveryPrice,
            await withoutSupplier(
              db,
              user,
              await discovery.price(
                user,
                site(c.req.param('workspaceId')),
                run(c.req.param('number')),
                c.req.valid('json'),
              ),
              balanceDiscovery,
            ),
            200,
          )
        },
      )
      .get('/runs/:number/orders/:id/receipt', async (c) =>
        respond(
          c,
          DiscoveryReceipt,
          await discovery.receipt(
            await actor(c.req.raw),
            site(c.req.param('workspaceId')),
            run(c.req.param('number')),
            input(z.uuid(), c.req.param('id')),
          ),
          200,
        ),
      )
      .post(
        '/runs/:number/export',
        validator('json', (raw) => input(CandidateQuery, raw)),
        async (c) => {
          const number = run(c.req.param('number'))
          const { text, omitted } = await discovery.exportFile(
            await actor(c.req.raw),
            site(c.req.param('workspaceId')),
            number,
            c.req.valid('json'),
          )
          c.header('X-Omitted-Keywords', String(omitted))
          return respondDownload(c, {
            name: `keyword-discovery-${number}.csv`,
            type: 'text/csv; charset=utf-8',
            body: Readable.from([text]),
          })
        },
      )
      .get('/runs/:number/topics', async (c) =>
        respond(
          c,
          Topics,
          await discovery.topics(
            await actor(c.req.raw),
            site(c.req.param('workspaceId')),
            run(c.req.param('number')),
          ),
          200,
        ),
      )
      .get('/runs/:number/fanout', async (c) =>
        respond(
          c,
          FanoutMatrix,
          await discovery.fanout(
            await actor(c.req.raw),
            site(c.req.param('workspaceId')),
            run(c.req.param('number')),
          ),
          200,
        ),
      )
      // Hides rows or shows them again.
      .patch(
        '/runs/:number/candidates',
        validator('json', (raw) => input(EditCandidates, raw)),
        async (c) =>
          respond(
            c,
            EditedCandidates,
            await researchEdits(db).edit(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              run(c.req.param('number')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/runs/:number/save',
        validator('json', (raw) => input(SaveCandidates, raw)),
        async (c) =>
          respond(
            c,
            SavedCandidates,
            await discovery.save(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              run(c.req.param('number')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/runs/:number/preview',
        validator('json', (raw) => input(QuoteDiscovery, raw)),
        async (c) => {
          const user = await actor(c.req.raw)
          return respond(
            c,
            DiscoveryPreview,
            await withoutSupplier(
              db,
              user,
              await discovery.preview(
                user,
                site(c.req.param('workspaceId')),
                run(c.req.param('number')),
                c.req.valid('json'),
              ),
              balanceDiscovery,
            ),
            200,
          )
        },
      )
      .post(
        '/runs/:number/quotes',
        validator('json', (raw) => input(QuoteDiscovery, raw)),
        async (c) => {
          const user = await actor(c.req.raw)
          return respond(
            c,
            DiscoveryQuote,
            await withoutSupplier(
              db,
              user,
              await discovery.quote(
                user,
                site(c.req.param('workspaceId')),
                run(c.req.param('number')),
                c.req.valid('json'),
                input(DiscoveryPreviewId.optional(), c.req.header(discoveryPreviewHeader)),
              ),
              balanceDiscovery,
            ),
            200,
          )
        },
      )
      // Stops a running order. Answered requests are charged, the rest is released.
      .post('/orders/:id/cancel', async (c) =>
        respond(
          c,
          Cancellation,
          await cancelOrder(
            db,
            await actor(c.req.raw),
            site(c.req.param('workspaceId')),
            'discovery',
            input(z.uuid(), c.req.param('id')),
          ),
          200,
        ),
      )
      .get('/runs/:number/orders', async (c) =>
        respond(
          c,
          DiscoveryOrders,
          await discovery.orders(
            await actor(c.req.raw),
            site(c.req.param('workspaceId')),
            run(c.req.param('number')),
          ),
          200,
        ),
      )
      .post(
        '/runs/:number/orders',
        validator('json', (raw) => input(ConfirmDiscovery, raw)),
        async (c) =>
          respond(
            c,
            DiscoveryOrder,
            await discovery.confirm(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              run(c.req.param('number')),
              input(z.uuid(), c.req.header('Idempotency-Key')),
              c.req.valid('json'),
              input(QuietPurchaseCents.optional(), c.req.header(quietPurchaseHeader)),
            ),
            202,
          ),
      )
      .get('/fanout-models', async (c) =>
        respond(
          c,
          FanoutModels,
          await discovery.models(await actor(c.req.raw), site(c.req.param('workspaceId'))),
          200,
        ),
      )
      .post(
        '/search-console',
        validator('json', (raw) => input(StartMarket, raw)),
        async (c) =>
          respond(
            c,
            SearchConsoleStarts,
            await discovery.starts(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .get('/search-console', async (c) =>
        respond(
          c,
          SearchConsoleStarts,
          await discovery.starts(await actor(c.req.raw), site(c.req.param('workspaceId'))),
          200,
        ),
      )
      .get('/competitors', async (c) =>
        respond(
          c,
          CompetitorSuggestions,
          await discovery.competitors(await actor(c.req.raw), site(c.req.param('workspaceId'))),
          200,
        ),
      )
      .get('/budget', async (c) =>
        respond(
          c,
          DiscoveryBudget,
          await discovery.budget(await actor(c.req.raw), site(c.req.param('workspaceId'))),
          200,
        ),
      )
      .post(
        '/questions',
        validator('json', (raw) => input(LiveSuggest, raw)),
        async (c) =>
          respond(
            c,
            LiveSuggestions,
            await discovery.questions(
              await person(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/suggest',
        validator('json', (raw) => input(LiveSuggest, raw)),
        async (c) =>
          respond(
            c,
            LiveSuggestions,
            await discovery.live(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
  )
}
type Routes = ReturnType<typeof keywordDiscoveryRoutes>
export type KeywordDiscoveryApi = ApplyGlobalResponse<
  Routes,
  { [S in FailureStatus]: { json: Problem } }
>
