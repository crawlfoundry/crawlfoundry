import { z } from 'zod'
import {
  StudyConfirm,
  StudyDetail,
  StudyHead,
  StudyHeads,
  StudyId,
  StudyIdea,
  StudyList,
  StudyNotices,
  StudyPlan,
  StudyQuote,
  StudyRows,
  StudyScope,
  StudySlice,
  StudyStart,
  StudyTarget,
  StudyText,
  StudyWatch,
} from '@crawlfoundry/contracts/competitor-study'
import { studyService, type studyTexts } from '@crawlfoundry/core/competitor-study'
import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  BrandQuery,
  KnownBrand,
  AnalysisPrices,
  AnalysisQuery,
  CompetitorAnalysis,
  CompetitorDuel,
  CompetitorPool,
  DuelQuery,
  PriceQuery,
  PoolChange,
  PoolQuery,
  PoolRemoval,
  PoolResult,
} from '@crawlfoundry/contracts/competitors'
import {
  CompetitorExport,
  GapChanged,
  KeywordGapChange,
  KeywordGapQuery,
  KeywordGaps,
} from '@crawlfoundry/contracts/competitor-insights'
import { ExportFile } from '@crawlfoundry/contracts/exports'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { marketPreviewHeader } from '@crawlfoundry/contracts/market-orders'
import { exportService, exportSources, Fault, type KeywordPolicy } from '@crawlfoundry/core'
import { competitorInsightService } from '@crawlfoundry/core/competitor-insights'
import { competitorAnalysisService, competitorPoolService } from '@crawlfoundry/core/competitors'
import type { SupplierSource } from '@crawlfoundry/core/market-supplier'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

const empty = z.strictObject({})
const studyId = (id: string) => input(StudyId, { id })
const pageNumber = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number)
  .pipe(z.int().positive())
const listQuery = StudyList.extend({ page: pageNumber })
const rowsQuery = StudySlice.omit({ id: true }).extend({
  page: pageNumber,
  descending: z.enum(['true', 'false']).transform((value) => value === 'true'),
})
function queryScope(raw: Record<string, string | string[]>) {
  const { host, from, to, market, device, language, location, filter } = input(
    z.strictObject({
      host: z.string(),
      from: z.string(),
      to: z.string(),
      market: z.string(),
      device: z.string(),
      language: z.string(),
      location: z.string().optional(),
      filter: z.string().max(8000).optional(),
    }),
    raw,
  )
  let selection: unknown = {}
  if (filter !== undefined) {
    try {
      selection = JSON.parse(filter)
    } catch {
      throw new Fault('invalid_request')
    }
  }
  return input(StudyScope, {
    host,
    period: { from, to },
    filter: selection,
    market: { market, device, language, location: location ?? null, engine: 'google' },
  })
}

export function competitorRoutes(
  { actor, db }: Services,
  texts: ReturnType<typeof studyTexts>,
  supplier?: SupplierSource,
  policy?: RateCard | KeywordPolicy,
) {
  const service = competitorPoolService(db)
  const studies = studyService(db)
  const gaps = competitorInsightService(db)
  const analysis = competitorAnalysisService(db, supplier, policy)
  const site = (raw: string | undefined) => input(WorkspaceId, raw)
  return (
    new Hono()
      .basePath('/api/v1/workspaces/:workspaceId/competitors')
      .use('*', async (c, next) => {
        const url = new URL(c.req.url)
        if (
          url.search &&
          (c.req.method !== 'GET' || !/\/studies(?:\/(?:plan|watch|[^/]+\/pages))?$/.test(url.pathname))
        )
          throw new Fault('invalid_request')
        if (c.req.header('Authorization')) throw new Fault('forbidden')
        if (!c.req.header('X-Crawl-Session') || !c.req.header('X-Crawl-Access'))
          throw new Fault('forbidden')
        await next()
      })
      .post(
        '/studies/plan',
        validator('json', (raw) => input(StudyScope, raw)),
        async (c) =>
          respond(
            c,
            StudyPlan,
            await studies.plan(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .get('/studies/plan', validator('query', queryScope), async (c) =>
        respond(
          c,
          StudyPlan,
          await studies.plan(
            await actor(c.req.raw),
            site(c.req.param('workspaceId')),
            c.req.valid('query'),
          ),
          200,
        ),
      )
      .get('/studies/notices', async (c) =>
        respond(
          c,
          StudyNotices,
          await studies.notices(await actor(c.req.raw), site(c.req.param('workspaceId')), {}),
          200,
        ),
      )
      .get('/studies/watch', validator('query', queryScope), async (c) =>
        respond(
          c,
          StudyWatch,
          await studies.watchState(
            await actor(c.req.raw),
            site(c.req.param('workspaceId')),
            c.req.valid('query'),
          ),
          200,
        ),
      )
      .post(
        '/studies/watch',
        validator('json', (raw) => input(StudyWatch, raw)),
        async (c) =>
          respond(
            c,
            StudyWatch,
            await studies.watch(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .get(
        '/studies',
        validator('query', (raw) => input(listQuery, raw)),
        async (c) =>
          respond(
            c,
            StudyHeads,
            await studies.list(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('query'),
            ),
            200,
          ),
      )
      .post(
        '/studies',
        validator('json', (raw) => input(StudyStart, raw)),
        async (c) =>
          respond(
            c,
            StudyHead,
            await studies.start(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            202,
          ),
      )
      .get(
        '/studies/:id/pages',
        validator('query', (raw) => input(rowsQuery, raw)),
        async (c) =>
          respond(
            c,
            StudyRows,
            await studies.rows(await actor(c.req.raw), site(c.req.param('workspaceId')), {
              ...studyId(c.req.param('id')),
              ...c.req.valid('query'),
            }),
            200,
          ),
      )
      .get('/studies/:id', async (c) => {
        const id = c.req.param('id')
        const lookup = /^[1-9]\d*$/.test(id) ? { number: input(pageNumber, id) } : studyId(id)
        return respond(
          c,
          StudyDetail,
          await studies.detail(await actor(c.req.raw), site(c.req.param('workspaceId')), lookup),
          200,
        )
      })
      .post(
        '/studies/:id/cancel',
        validator('json', (raw) => input(empty, raw)),
        async (c) =>
          respond(
            c,
            StudyHead,
            await studies.cancel(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              studyId(c.req.param('id')),
            ),
            200,
          ),
      )
      .post(
        '/studies/:id/seen',
        validator('json', (raw) => input(empty, raw)),
        async (c) =>
          respond(
            c,
            StudyHead,
            await studies.seen(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              studyId(c.req.param('id')),
            ),
            200,
          ),
      )
      .post(
        '/studies/:id/target',
        validator('json', (raw) => input(StudyTarget.omit({ id: true }), raw)),
        async (c) =>
          respond(
            c,
            StudyIdea,
            await studies.target(await actor(c.req.raw), site(c.req.param('workspaceId')), {
              ...studyId(c.req.param('id')),
              ...c.req.valid('json'),
            }),
            200,
          ),
      )
      .post(
        '/studies/:id/wording-preview',
        validator('json', (raw) => input(StudyText.omit({ id: true }), raw)),
        async (c) =>
          respond(
            c,
            StudyQuote,
            await texts.preview(await actor(c.req.raw), site(c.req.param('workspaceId')), {
              ...studyId(c.req.param('id')),
              ...c.req.valid('json'),
            }),
            200,
          ),
      )
      .post(
        '/studies/:id/wording-confirm',
        validator('json', (raw) => input(StudyConfirm.omit({ id: true }), raw)),
        async (c) =>
          respond(
            c,
            StudyDetail,
            await texts.confirm(await actor(c.req.raw), site(c.req.param('workspaceId')), {
              ...studyId(c.req.param('id')),
              ...c.req.valid('json'),
            }),
            200,
          ),
      )
      // One page of confirmed, suggested or hidden hosts with the counts of all three.
      .post(
        '/pool/list',
        validator('json', (raw) => input(PoolQuery, raw)),
        async (c) =>
          respond(
            c,
            CompetitorPool,
            await service.list(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // A brand name already known for a domain, or null. Free.
      .post(
        '/brand',
        validator('json', (raw) => input(BrandQuery, raw)),
        async (c) =>
          respond(
            c,
            KnownBrand,
            await service.brand(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // Puts a host into a state. Needs edit access. A full pool answers 409 limit_reached.
      .put(
        '/pool',
        validator('json', (raw) => input(PoolChange, raw)),
        async (c) =>
          respond(
            c,
            PoolResult,
            await service.change(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // Takes a host out of the pool. Needs edit access.
      .delete(
        '/pool',
        validator('json', (raw) => input(PoolRemoval, raw)),
        async (c) =>
          respond(
            c,
            PoolResult,
            await service.remove(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // The own website and the confirmed pool on the rankings measurement of the period.
      .post(
        '/analysis',
        validator('json', (raw) => input(AnalysisQuery, raw)),
        async (c) =>
          respond(
            c,
            CompetitorAnalysis,
            await analysis.analysis(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/gaps',
        validator('json', (raw) => input(KeywordGapQuery, raw)),
        async (c) => {
          const user = await actor(c.req.raw)
          const id = site(c.req.param('workspaceId'))
          return respond(c, KeywordGaps, await gaps.keywordGaps(user, id, c.req.valid('json')), 200)
        },
      )
      .post(
        '/gaps/change',
        validator('json', (raw) => input(KeywordGapChange, raw)),
        async (c) => {
          const user = await actor(c.req.raw)
          const id = site(c.req.param('workspaceId'))
          const done = await gaps.changeKeywordGaps(user, id, c.req.valid('json'))
          return respond(c, GapChanged, done, 200)
        },
      )
      .post(
        '/export',
        validator('json', (raw) => input(CompetitorExport, raw)),
        async (c) => {
          const user = await actor(c.req.raw)
          const id = site(c.req.param('workspaceId'))
          const files = exportService(db, exportSources(db))
          return respond(c, ExportFile, await files.create(user, id, c.req.valid('json')), 200)
        },
      )
      // Two sides of the pool or the own website. Other hosts answer 404.
      .post(
        '/duel',
        validator('json', (raw) => input(DuelQuery, raw)),
        async (c) =>
          respond(
            c,
            CompetitorDuel,
            await analysis.duel(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // Binding maximum per market module as a fresh quote would state it. Creates no offer.
      .post(
        '/prices',
        validator('json', (raw) => input(PriceQuery, raw)),
        async (c) =>
          respond(
            c,
            AnalysisPrices,
            await analysis.prices(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
              c.req.header(marketPreviewHeader) === '1',
            ),
            200,
          ),
      )
  )
}
type Routes = ReturnType<typeof competitorRoutes>
export type CompetitorApi = ApplyGlobalResponse<Routes, { [S in FailureStatus]: { json: Problem } }>
