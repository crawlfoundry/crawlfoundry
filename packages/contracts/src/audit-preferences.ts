import { z } from 'zod'
import { AuditId, OperationId, Revision, WorkspaceId } from './access.ts'
import { AuditJobInput, PublicAudit } from './audit.ts'
import { TreeFolder } from './audit-insights.ts'
import { Rule } from './evidence.ts'
import { CrawlPath } from './fetch.ts'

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

// A rule the team accepts for one page, one folder or the whole website. Findings and
// the score keep counting it, readers show it separately. One per rule and place.
export const ExceptionId = z.uuid().brand<'AuditException'>()
export type ExceptionId = z.infer<typeof ExceptionId>
export const exceptionLimit = 500
const exceptionPlace = {
  rule: Rule,
  scope: z.enum(['site', 'folder', 'page']),
  path: CrawlPath.optional(),
}
const reason = z.string().trim().min(1).max(500)
const placed = ({ scope, path }: { scope: string; path?: string | null | undefined }) =>
  scope === 'site' ? !path : !!path && (scope === 'page' || TreeFolder.safeParse(path).success)
export const SaveException = z
  .strictObject({ ...exceptionPlace, reason, expiresAt: z.int().positive().optional() })
  .refine(placed)
export type SaveException = z.infer<typeof SaveException>
export const SaveExceptions = z.strictObject({
  exceptions: z.array(SaveException).min(1).max(Rule.options.length),
})
export type SaveExceptions = z.infer<typeof SaveExceptions>
export const ChangeException = z
  .strictObject({ reason: reason.optional(), expiresAt: z.int().positive().nullable().optional() })
  .refine((value) => value.reason !== undefined || value.expiresAt !== undefined)
export type ChangeException = z.infer<typeof ChangeException>
export const AuditException = z.strictObject({
  exceptionId: ExceptionId,
  rule: Rule,
  scope: exceptionPlace.scope,
  path: CrawlPath.nullable(),
  reason,
  expiresAt: z.int().positive().nullable(),
  // Null when the account no longer exists.
  createdBy: z.string().nullable(),
  createdAt: z.int().positive(),
  updatedAt: z.int().positive(),
})
export type AuditException = z.infer<typeof AuditException>
export const AuditExceptions = z.strictObject({
  workspaceId: WorkspaceId,
  exceptions: z.array(AuditException).max(exceptionLimit),
})
export type AuditExceptions = z.infer<typeof AuditExceptions>
export const SavedExceptions = z.strictObject({ ids: z.array(ExceptionId) })
export const isActive = (entry: Pick<AuditException, 'expiresAt'>, now: number) =>
  entry.expiresAt === null || entry.expiresAt > now
export const covers = (entry: Pick<AuditException, 'scope' | 'path'>, path: string) =>
  entry.scope === 'site' ||
  (entry.scope === 'page' ? path === entry.path : path.startsWith(entry.path ?? '\0'))
