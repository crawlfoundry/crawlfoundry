import { Hono } from 'hono'
import { validator } from 'hono/validator'
import { z } from 'zod'
import type { ApplyGlobalResponse } from 'hono/client'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import { AuditCrawlLog, CrawlLogQuery } from '@crawlfoundry/contracts/audit-crawl-log'
import { getAuditCrawlLog, Fault } from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

// Signed-in browser sessions only, like the audit statistics.
export function auditCrawlLogRoutes({ db, actor }: Services) {
  return new Hono().get(
    '/api/v1/workspaces/:workspaceId/audit-crawl-log',
    validator('query', (raw) => input(CrawlLogQuery, raw)),
    async (c) => {
      if (
        !c.req.header('X-Crawl-Session') ||
        !c.req.header('X-Crawl-Access') ||
        c.req.header('authorization')
      )
        throw new Fault('forbidden')
      const target = input(z.strictObject({ workspaceId: WorkspaceId }), c.req.param())
      const result = await getAuditCrawlLog(db, await actor(c.req.raw), target, c.req.valid('query'))
      return respond(c, AuditCrawlLog, result, 200)
    },
  )
}
export type AuditCrawlLogApi = ApplyGlobalResponse<
  ReturnType<typeof auditCrawlLogRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
