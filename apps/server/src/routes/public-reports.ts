import { z } from 'zod'
import { Hono, type Context } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  CreatedPublicLink,
  CreatePublicLink,
  OpenPublicReport,
  PublicLinkId,
  PublicLinkInfo,
  PublicLinks,
  PublicReportResult,
  BrandState,
  BrandSuggestion,
  SaveBrand,
  SendReport,
  SentReport,
  ReportActivity,
  ReportActivityQuery,
  RecipientSuggestions,
  ReportPlan,
  SaveReportPlan,
} from '@crawlfoundry/contracts/shared-reports'
import { reportBrand, reportDelivery, reportLinks } from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'
import { reportBrandRoutes, reportRoutes, reportTemplateRoutes } from './reports.ts'

// The connecting address only feeds the in-memory rate limit. It is never stored.
export function address(c: Context) {
  const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined
  return env?.incoming?.socket?.remoteAddress ?? 'local'
}
// Public report answers must stay out of caches, search engines and referrers.
export function publicHeaders(c: Context) {
  c.header('Cache-Control', 'private, no-store')
  c.header('X-Robots-Tag', 'noindex, nofollow')
  c.header('Referrer-Policy', 'no-referrer')
}

export function publicReportRoutes(services: Services, origin: string) {
  const { db, actor } = services
  const manage = new Hono()
    .basePath('/api/v1/workspaces/:workspaceId/report-links')
    .get('/:id', async (c) =>
      respond(
        c,
        PublicLinks,
        await reportLinks.listLinks(
          db,
          await actor(c.req.raw),
          input(WorkspaceId, c.req.param('workspaceId')),
          input(DocumentId, c.req.param('id')),
        ),
        200,
      ),
    )
    .post(
      '/:id',
      validator('json', (raw) => input(CreatePublicLink, raw)),
      async (c) =>
        respond(
          c,
          CreatedPublicLink,
          await reportLinks.createLink(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            input(DocumentId, c.req.param('id')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post('/:id/revoke/:link', async (c) =>
      respond(
        c,
        PublicLinkInfo,
        await reportLinks.revokeLink(
          db,
          await actor(c.req.raw),
          input(WorkspaceId, c.req.param('workspaceId')),
          input(PublicLinkId, c.req.param('link')),
        ),
        200,
      ),
    )
  const deliver = new Hono()
    .basePath('/api/v1/workspaces/:workspaceId/report-delivery')
    .get('/brand', async (c) =>
      respond(
        c,
        BrandState,
        await reportDelivery.brand(
          db,
          await actor(c.req.raw),
          input(WorkspaceId, c.req.param('workspaceId')),
        ),
        200,
      ),
    )
    .post(
      '/brand',
      validator('json', (raw) => input(SaveBrand, raw)),
      async (c) =>
        respond(
          c,
          BrandState,
          await reportDelivery.saveBrand(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    // Colors, type and logo of the own website, for the form of the brand. Nothing is stored.
    .post(
      '/brand/suggestions',
      validator('json', (raw) => input(z.strictObject({}), raw)),
      async (c) =>
        respond(
          c,
          BrandSuggestion,
          await reportBrand.suggestBrand(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
          ),
          200,
        ),
    )
    .get('/recipients', async (c) =>
      respond(
        c,
        RecipientSuggestions,
        await reportDelivery.suggestions(
          db,
          await actor(c.req.raw),
          input(WorkspaceId, c.req.param('workspaceId')),
        ),
        200,
      ),
    )
    .post(
      '/activity',
      validator('json', (raw) => input(ReportActivityQuery, raw)),
      async (c) =>
        respond(
          c,
          ReportActivity,
          await reportDelivery.activity(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/send/:id',
      validator('json', (raw) => input(SendReport, raw)),
      async (c) =>
        respond(
          c,
          SentReport,
          await reportDelivery.send(
            db,
            await actor(c.req.raw),
            origin,
            input(WorkspaceId, c.req.param('workspaceId')),
            input(DocumentId, c.req.param('id')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .get('/plan/:id', async (c) =>
      respond(
        c,
        ReportPlan,
        await reportDelivery.plan(
          db,
          await actor(c.req.raw),
          input(WorkspaceId, c.req.param('workspaceId')),
          input(DocumentId, c.req.param('id')),
        ),
        200,
      ),
    )
    .post(
      '/plan/:id',
      validator('json', (raw) => input(SaveReportPlan, raw)),
      async (c) =>
        respond(
          c,
          ReportPlan,
          await reportDelivery.savePlan(
            db,
            await actor(c.req.raw),
            origin,
            input(WorkspaceId, c.req.param('workspaceId')),
            input(DocumentId, c.req.param('id')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
  const open = new Hono().post(
    '/api/v1/public/reports',
    async (c, next) => {
      publicHeaders(c)
      await next()
    },
    validator('json', (raw) => input(OpenPublicReport, raw)),
    async (c) =>
      respond(
        c,
        PublicReportResult,
        await reportLinks.openReport(db, c.req.valid('json'), address(c)),
        200,
      ),
  )
  return new Hono()
    .route('/', manage)
    .route('/', deliver)
    .route('/', open)
    .route('/', reportRoutes(services, origin))
    .route('/', reportTemplateRoutes(services))
    .route('/', reportBrandRoutes(services))
}
export type PublicReportApi = ApplyGlobalResponse<
  ReturnType<typeof publicReportRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
