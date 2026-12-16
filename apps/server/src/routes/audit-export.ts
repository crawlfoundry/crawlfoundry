import { Hono } from 'hono'
import { validator } from 'hono/validator'
import { AuditInput } from '@crawlfoundry/contracts/audit'
import { ExportQuery } from '@crawlfoundry/contracts/audit-export'
import { exportAudit } from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respondDownload } from '../transport.ts'

// Streamed exports of one run for sessions and readers with access to the
// workspace: ?format=csv|json|markdown and optionally &rule=<rule>.
export function auditExportRoutes({ db, actor }: Services) {
  return new Hono().get(
    '/api/v1/workspaces/:workspaceId/audits/:auditId/export',
    validator('query', (raw) => input(ExportQuery, raw)),
    async (c) => {
      const target = input(AuditInput, c.req.param())
      const file = await exportAudit(db, await actor(c.req.raw), target, c.req.valid('query'))
      return respondDownload(c, file)
    },
  )
}
