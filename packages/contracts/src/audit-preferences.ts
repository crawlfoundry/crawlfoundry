import { z } from 'zod'
import { AuditId, OperationId, Revision, WorkspaceId } from './access.ts'
import { AuditJobInput, PublicAudit } from './audit.ts'

// A profile is a template for a new public request. It cannot carry proof or consent.
export const AuditProfile = z
  .strictObject({
    name: z
      .string()
      .trim()
      .min(1)
      .max(60)
      .regex(/^[^<>\p{Cc}]+$/u)
      .refine((s) => s.isWellFormed()),
    pageLimit: PublicAudit.shape.pageLimit,
    scope: PublicAudit.shape.scope,
    sitemap: PublicAudit.shape.sitemap,
    render: PublicAudit.shape.render,
  })
  .refine(
    ({ pageLimit, scope, sitemap, render }) =>
      AuditJobInput.safeParse({ mode: 'http', pageLimit, scope, sitemap, render }).success,
  )
export type AuditProfile = z.infer<typeof AuditProfile>

const trigger = z.enum(['failed', 'cancelled', 'partial', 'schedule', 'findings'])
const severity = z.enum(['error', 'warning'])
export const AuditAlertRule = z
  .strictObject({
    enabled: z.boolean(),
    recipients: z.enum(['managers', 'editors', 'members']),
    triggers: z.array(trigger).max(trigger.options.length),
    severity,
    threshold: z.int().min(1).max(10000),
  })
  .refine(
    ({ enabled, triggers }) =>
      (!enabled || triggers.length > 0) && new Set(triggers).size === triggers.length,
  )
export type AuditAlertRule = z.infer<typeof AuditAlertRule>

export const SaveAuditPreferences = z.strictObject({
  revision: Revision.max(2147483646),
  profiles: z
    .array(AuditProfile)
    .max(5)
    .refine((rows) => new Set(rows.map((p) => p.name.normalize().toLowerCase())).size === rows.length),
  alerts: AuditAlertRule,
  seriesAlerts: AuditAlertRule.optional(),
})
export type SaveAuditPreferences = z.infer<typeof SaveAuditPreferences>

export const AuditNotice = z.strictObject({
  id: z.string().min(1).max(64),
  kind: trigger,
  at: z.int().positive(),
  scheduled: z.boolean(),
  plannedAt: z.int().positive().optional(),
  operationId: OperationId.optional(),
  auditId: AuditId.optional(),
  state: z.enum(['failed', 'blocked', 'unresolved', 'cancelled', 'missed']).optional(),
  count: z.int().positive().optional(),
  severity: severity.optional(),
})
export type AuditNotice = z.infer<typeof AuditNotice>
export const AuditPreferences = z
  .strictObject({
    workspaceId: WorkspaceId,
    canManage: z.boolean(),
    settings: SaveAuditPreferences.optional(),
    notices: z.array(AuditNotice).max(20),
  })
  .refine(({ canManage, settings }) => canManage === !!settings)
export type AuditPreferences = z.infer<typeof AuditPreferences>
