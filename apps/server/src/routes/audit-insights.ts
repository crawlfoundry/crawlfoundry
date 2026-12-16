import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import type { Problem } from '@crawlfoundry/contracts/access'
import { AuditInput } from '@crawlfoundry/contracts/audit'
import { AuditInsightQuery, AuditInsights } from '@crawlfoundry/contracts/audit-insights'
import { getAuditInsights, Fault } from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

export function auditInsightsRoutes({ db, actor }: Services) {
  return new Hono().get(
    '/api/v1/workspaces/:workspaceId/audits/:auditId/insights',
    validator('query', (raw) => input(AuditInsightQuery, raw)),
    async (c) => {
      if (
        !c.req.header('X-Crawl-Session') ||
        !c.req.header('X-Crawl-Access') ||
        c.req.header('authorization')
      )
        throw new Fault('forbidden')
      const target = input(AuditInput, c.req.param())
      const result = await getAuditInsights(db, await actor(c.req.raw), target, c.req.valid('query'))
      return respond(c, AuditInsights, result, 200)
    },
  )
}
export type AuditInsightsApi = ApplyGlobalResponse<
  ReturnType<typeof auditInsightsRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
