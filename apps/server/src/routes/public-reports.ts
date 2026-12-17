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
} from '@crawlfoundry/contracts/shared-reports'
import { reportLinks } from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

// The connecting address only feeds the in-memory rate limit. It is never stored.
function address(c: Context) {
  const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined
  return env?.incoming?.socket?.remoteAddress ?? 'local'
}
// Public report answers must stay out of caches, search engines and referrers.
export function publicHeaders(c: Context) {
  c.header('Cache-Control', 'private, no-store')
  c.header('X-Robots-Tag', 'noindex, nofollow')
  c.header('Referrer-Policy', 'no-referrer')
}

export function publicReportRoutes({ db, actor }: Services) {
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
  return new Hono().route('/', manage).route('/', open)
}
export type PublicReportApi = ApplyGlobalResponse<
  ReturnType<typeof publicReportRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
