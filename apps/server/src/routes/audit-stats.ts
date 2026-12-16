import { Hono } from 'hono'
import { validator } from 'hono/validator'
import { z } from 'zod'
import type { ApplyGlobalResponse } from 'hono/client'
import { OrganizationId, WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import { AuditStats, AuditStatsQuery, OrganizationAudits } from '@crawlfoundry/contracts/audit-stats'
import { getAuditStats, organizationAudits, Fault } from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

// Signed-in browser sessions only. Readers and bearer tokens use other contracts.
export function auditStatsRoutes({ db, actor }: Services) {
  return new Hono()
    .get(
      '/api/v1/workspaces/:workspaceId/audit-stats',
      validator('query', (raw) => input(AuditStatsQuery, raw)),
      async (c) => {
        if (
          !c.req.header('X-Crawl-Session') ||
          !c.req.header('X-Crawl-Access') ||
          c.req.header('authorization')
        )
          throw new Fault('forbidden')
        const target = input(z.strictObject({ workspaceId: WorkspaceId }), c.req.param())
        const result = await getAuditStats(db, await actor(c.req.raw), target, c.req.valid('query'))
        return respond(c, AuditStats, result, 200)
      },
    )
    .get('/api/v1/organizations/:organizationId/audits', async (c) => {
      if (!c.req.header('X-Crawl-Session') || c.req.header('authorization') || new URL(c.req.url).search)
        throw new Fault('forbidden')
      const { organizationId } = input(z.strictObject({ organizationId: OrganizationId }), c.req.param())
      const result = await organizationAudits(db, await actor(c.req.raw), organizationId)
      return respond(c, OrganizationAudits, result, 200)
    })
}
export type AuditStatsApi = ApplyGlobalResponse<
  ReturnType<typeof auditStatsRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
