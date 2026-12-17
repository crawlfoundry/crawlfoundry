import { Hono } from 'hono'
import { validator } from 'hono/validator'
import { z } from 'zod'
import type { ApplyGlobalResponse } from 'hono/client'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import { AuditInput } from '@crawlfoundry/contracts/audit'
import {
  AuditPerformance,
  AuditPerformanceQuery,
  PerformanceSettings,
  PerformanceSettingsInput,
} from '@crawlfoundry/contracts/audit-performance'
import { AuditDevices } from '@crawlfoundry/contracts/audit-devices'
import { auditPerformance, Fault } from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

// Signed-in browser sessions only, as the other audit detail routes.
function session(header: (name: string) => string | undefined) {
  if (!header('X-Crawl-Session') || !header('X-Crawl-Access') || header('authorization'))
    throw new Fault('forbidden')
}
export function auditPerformanceRoutes({ db, actor }: Services) {
  return (
    new Hono()
      .get(
        '/api/v1/workspaces/:workspaceId/audits/:auditId/performance',
        validator('query', (raw) => input(AuditPerformanceQuery, raw)),
        async (c) => {
          session((name) => c.req.header(name))
          const target = input(AuditInput, c.req.param())
          const result = await auditPerformance.getAuditPerformance(
            db,
            await actor(c.req.raw),
            target,
            c.req.valid('query'),
          )
          return respond(c, AuditPerformance, result, 200)
        },
      )
      // Rule set 13. The desktop view of one run.
      .get('/api/v1/workspaces/:workspaceId/audits/:auditId/devices', async (c) => {
        session((name) => c.req.header(name))
        const target = input(AuditInput, c.req.param())
        const result = await auditPerformance.getAuditDevices(db, await actor(c.req.raw), target)
        return respond(c, AuditDevices, result, 200)
      })
      .get('/api/v1/workspaces/:workspaceId/audit-performance', async (c) => {
        session((name) => c.req.header(name))
        const { workspaceId } = input(z.strictObject({ workspaceId: WorkspaceId }), c.req.param())
        const result = await auditPerformance.getPerformanceSettings(
          db,
          await actor(c.req.raw),
          workspaceId,
        )
        return respond(c, PerformanceSettings, result, 200)
      })
      .put(
        '/api/v1/workspaces/:workspaceId/audit-performance',
        validator('json', (raw) => input(PerformanceSettingsInput, raw)),
        async (c) => {
          session((name) => c.req.header(name))
          const { workspaceId } = input(z.strictObject({ workspaceId: WorkspaceId }), c.req.param())
          const result = await auditPerformance.setPerformanceSettings(
            db,
            await actor(c.req.raw),
            workspaceId,
            c.req.valid('json'),
          )
          return respond(c, PerformanceSettings, result, 200)
        },
      )
  )
}
export type AuditPerformanceApi = ApplyGlobalResponse<
  ReturnType<typeof auditPerformanceRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
