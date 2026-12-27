import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { z } from 'zod'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import { QuietPurchaseCents, quietPurchaseHeader } from '@crawlfoundry/contracts/account'
import { marketPreviewHeader } from '@crawlfoundry/contracts/market-orders'
import {
  BacklinkCheckRemoval,
  BacklinkCheckRemoved,
  BacklinkChecks,
  BacklinkMerged,
  BacklinkMergedQuery,
  BacklinkPrices,
  BacklinkQuery,
  BacklinkTable,
  BacklinkTableQuery,
  BacklinkView,
  ReferrerPriceQuery,
  ReferrerPrices,
  SearchLinkImport,
  SearchLinkReceipt,
} from '@crawlfoundry/contracts/backlinks'
import { LinkGapTasksInput, LinkTasksOpened } from '@crawlfoundry/contracts/agent/backlinks'
import {
  BacklinkConsent,
  BacklinkOffer,
  BacklinkPackageQuery,
  BacklinkPurchased,
} from '@crawlfoundry/contracts/agent/market-data'
import { LinkGapAnswer, LinkGapQuery } from '@crawlfoundry/contracts/competitor-insights'
import {
  LinkCheckDetail,
  LinkCheckQuery,
  LinkChecks,
  LinkCheckStart,
  LinkCheckStarted,
} from '@crawlfoundry/contracts/link-checks'
import { LinkMarkChange, LinkMarksChanged, LostTaskQuery } from '@crawlfoundry/contracts/link-insights'
import { Fault, type PurchaseService } from '@crawlfoundry/core'
import { competitorInsightService } from '@crawlfoundry/core/competitor-insights'
import { linkCheckService } from '@crawlfoundry/core/link-checks'
import { linkInsightService } from '@crawlfoundry/core/link-insights'
import { linkGapTasks, lostLinkTasks } from '@crawlfoundry/core/link-tasks'
import { backlinkService } from '@crawlfoundry/core/backlinks'
import type { SupplierSource } from '@crawlfoundry/core/market-supplier'
import type { Services } from '../services.ts'
import { input, respond, sessionOnly, type FailureStatus } from '../transport.ts'

const PriceQuery = BacklinkQuery.pick({ domain: true })

// The backlink situation of one domain from saved observations, its tables and
// the prices of a new purchase (docs/backlinks.md). Purchases themselves run
// through the market order routes. Bodies only, for the signed-in app.
export function backlinkRoutes(
  { actor, db }: Services,
  purchases: PurchaseService,
  supplier?: SupplierSource,
) {
  const session = sessionOnly(actor)
  const checks = linkCheckService(db)
  const gaps = competitorInsightService(db)
  const insights = linkInsightService(db)
  const service = backlinkService(db, supplier)
  const site = (raw: string | undefined) => input(WorkspaceId, raw)
  return (
    new Hono()
      .basePath('/api/v1/workspaces/:workspaceId/backlinks')
      .use('*', async (c, next) => {
        if (new URL(c.req.url).search) throw new Fault('invalid_request')
        if (!c.req.header('X-Crawl-Session') || !c.req.header('X-Crawl-Access'))
          throw new Fault('forbidden')
        await next()
      })
      .post(
        '/view',
        validator('json', (raw) => input(BacklinkQuery, raw)),
        async (c) =>
          respond(
            c,
            BacklinkView,
            await service.view(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/table',
        validator('json', (raw) => input(BacklinkTableQuery, raw) as z.input<typeof BacklinkTableQuery>),
        async (c) =>
          respond(
            c,
            BacklinkTable,
            await service.table(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/prices',
        validator('json', (raw) => input(PriceQuery, raw)),
        async (c) =>
          respond(
            c,
            BacklinkPrices,
            await service.prices(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
              c.req.header(marketPreviewHeader) === '1',
            ),
            200,
          ),
      )
      .post(
        '/prices/links',
        validator('json', (raw) => input(ReferrerPriceQuery, raw)),
        async (c) =>
          respond(
            c,
            ReferrerPrices,
            await service.linkPrices(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/preview',
        validator('json', (raw) => input(BacklinkPackageQuery, raw)),
        async (c) => {
          const user = await session(c.req.raw)
          const id = site(c.req.param('workspaceId'))
          return respond(
            c,
            BacklinkOffer,
            await purchases.previewBacklinks(user, id, c.req.valid('json')),
            200,
          )
        },
      )
      .post(
        '/buy',
        validator('json', (raw) => input(BacklinkConsent, raw)),
        async (c) => {
          const user = await session(c.req.raw)
          const id = site(c.req.param('workspaceId'))
          return respond(
            c,
            BacklinkPurchased,
            await purchases.buyBacklinks(
              user,
              id,
              c.req.valid('json'),
              input(QuietPurchaseCents.optional(), c.req.header(quietPurchaseHeader)),
            ),
            200,
          )
        },
      )
      .post(
        '/gaps',
        validator('json', (raw) => input(LinkGapQuery, raw) as z.input<typeof LinkGapQuery>),
        async (c) => {
          const user = await session(c.req.raw)
          const id = site(c.req.param('workspaceId'))
          return respond(c, LinkGapAnswer, await gaps.linkGaps(user, id, c.req.valid('json')), 200)
        },
      )
      .post(
        '/verify',
        validator('json', (raw) => input(LinkCheckStart, raw) as z.input<typeof LinkCheckStart>),
        async (c) => {
          const user = await session(c.req.raw)
          const id = site(c.req.param('workspaceId'))
          return respond(c, LinkCheckStarted, await checks.start(user, id, c.req.valid('json')), 200)
        },
      )
      .post(
        '/verification',
        validator('json', (raw) => input(LinkCheckQuery, raw) as z.input<typeof LinkCheckQuery>),
        async (c) => {
          const user = await session(c.req.raw)
          const id = site(c.req.param('workspaceId'))
          return respond(c, LinkCheckDetail, await checks.get(user, id, c.req.valid('json')), 200)
        },
      )
      .post(
        '/verifications',
        validator('json', (raw) => input(z.strictObject({}), raw)),
        async (c) => {
          const user = await session(c.req.raw)
          const id = site(c.req.param('workspaceId'))
          return respond(c, LinkChecks, await checks.list(user, id), 200)
        },
      )
      .post(
        '/mark',
        validator('json', (raw) => input(LinkMarkChange, raw)),
        async (c) => {
          const user = await session(c.req.raw)
          const id = site(c.req.param('workspaceId'))
          return respond(c, LinkMarksChanged, await insights.mark(user, id, c.req.valid('json')), 200)
        },
      )
      .post(
        '/tasks/gaps',
        validator('json', (raw) => input(LinkGapTasksInput, raw)),
        async (c) => {
          const user = await session(c.req.raw)
          const id = site(c.req.param('workspaceId'))
          const value = c.req.valid('json')
          const tasks = await linkGapTasks(db, { reader: user, writer: user }, id, value.domains)
          return respond(c, LinkTasksOpened, { tasks }, 200)
        },
      )
      .post(
        '/tasks/lost',
        validator('json', (raw) => input(LostTaskQuery, raw)),
        async (c) => {
          const user = await session(c.req.raw)
          const id = site(c.req.param('workspaceId'))
          const value = c.req.valid('json')
          const tasks = await lostLinkTasks(db, { reader: user, writer: user }, id, {
            domains: value.domains,
            ...(value.from && { from: value.from }),
            ...(value.to && { to: value.to }),
          })
          return respond(c, LinkTasksOpened, { tasks }, 200)
        },
      )
      // The entry: earlier fetches, the merged own sources and the Search Console import.
      .post(
        '/checks',
        validator('json', (raw) => input(z.strictObject({}), raw)),
        async (c) =>
          respond(
            c,
            BacklinkChecks,
            await service.checks(await actor(c.req.raw), site(c.req.param('workspaceId'))),
            200,
          ),
      )
      .post(
        '/checks/remove',
        validator('json', (raw) => input(BacklinkCheckRemoval, raw)),
        async (c) =>
          respond(
            c,
            BacklinkCheckRemoved,
            await service.removeCheck(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/merged',
        validator(
          'json',
          (raw) => input(BacklinkMergedQuery, raw) as z.input<typeof BacklinkMergedQuery>,
        ),
        async (c) =>
          respond(
            c,
            BacklinkMerged,
            await service.merged(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/search-import',
        validator('json', (raw) => input(SearchLinkImport, raw)),
        async (c) =>
          respond(
            c,
            SearchLinkReceipt,
            await service.importSearch(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
  )
}
type Routes = ReturnType<typeof backlinkRoutes>
export type BacklinkApi = ApplyGlobalResponse<Routes, { [S in FailureStatus]: { json: Problem } }>
