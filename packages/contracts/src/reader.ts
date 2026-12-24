import { z } from 'zod'
import { AuditId, WorkspaceId, Site, Revision, UrlId } from './access.ts'
import { AuditInput, AuditSummary } from './audit.ts'
import { CheckedPage, ProofValue, Rule } from './evidence.ts'
export * from './market-reader.ts'
export * from './measurement-reader.ts'

// Findings are counted per URL and criterion. read_slice accepts an integer offset.
const offset = z.int32().positive()
export const Cursor = z
  .string()
  .regex(/^[1-9][0-9]{0,9}\.[a-f0-9]{64}$/)
  .refine((value) => offset.safeParse(Number.parseInt(value, 10)).success)
const range = {
  rule: Rule.optional(),
  limit: z.int().min(1).max(20).optional(),
  cursor: Cursor.optional(),
}
export const FindingQuery = z.strictObject({
  ...range,
  limit: z
    .string()
    .regex(/^[1-9][0-9]?$/)
    .optional(),
})
export type FindingQuery = z.infer<typeof FindingQuery>
export const FindingsInput = AuditInput.extend(range)
export type FindingsInput = z.infer<typeof FindingsInput>
export const CompareInput = z.strictObject({
  workspaceId: WorkspaceId,
  beforeAuditId: AuditId,
  afterAuditId: AuditId,
  ...range,
})
export type CompareInput = z.infer<typeof CompareInput>
export const UrlOrder = z.enum(['path', 'status', 'incoming', 'outgoing', 'findings'])
export const UrlKind = z.enum(['all', 'issues', 'errors', 'clean'])
export const UrlQuery = z.strictObject({
  order: UrlOrder.optional(),
  kind: UrlKind.optional(),
  direction: z.enum(['asc', 'desc']).optional(),
  page: z
    .string()
    .regex(/^(?:[1-9][0-9]{0,3}|10000)$/)
    .optional(),
})
export type UrlQuery = z.infer<typeof UrlQuery>
export const UrlWindowInput = AuditInput.extend(UrlQuery.shape)
export type UrlWindowInput = z.infer<typeof UrlWindowInput>
export const UrlInput = AuditInput.extend({ urlId: UrlId })
export type UrlInput = z.infer<typeof UrlInput>
export const RunInfo = z.strictObject({
  summary: AuditSummary,
  // Readable app path of the run (ADR 0010), relative to the installation's origin.
  view: z.string().regex(/^\/o\/[a-z][a-z0-9-]{2,39}\/w\/[a-z0-9-]{1,100}\/audit\/runs\/[1-9]\d{0,9}$/),
  details: z.enum(['available', 'expired']),
  expiresAt: z.int().positive().nullable(),
  ruleVersion: z.int().positive().nullable(),
  normalization: z.int().positive().nullable(),
  rendering: z.boolean(),
})
export type RunInfo = z.infer<typeof RunInfo>
export const WorkspaceBinding = z.strictObject({
  workspaceId: WorkspaceId,
  domain: Site.shape.domain,
})
export type WorkspaceBinding = z.infer<typeof WorkspaceBinding>
export const WebsiteContext = WorkspaceBinding.extend({
  revision: Revision,
  source: AuditSummary.shape.source,
  rendering: z.literal(false),
  recent: z.array(RunInfo).max(4),
  nextAction: z.enum([
    'run_audit',
    'repeat_audit',
    'read_findings',
    'review_coverage',
    'review_changes',
  ]),
})
const pagination = {
  total: z.int().nonnegative(),
  nextCursor: Cursor.nullable(),
}
export const FindingPage = z.strictObject({
  run: RunInfo,
  ...pagination,
  findings: z
    .array(
      z.strictObject({
        observation: ProofValue,
        affectedPages: z.int().positive(),
        nextAction: z.literal('review_finding'),
      }),
    )
    .max(20),
})
export type FindingPage = z.infer<typeof FindingPage>
export const UrlRow = CheckedPage.omit({ findings: true }).extend({
  findings: z.int().min(0).max(Rule.options.length),
})
export type UrlRow = z.infer<typeof UrlRow>
export const UrlWindow = z.strictObject({
  run: RunInfo,
  total: z.int().nonnegative(),
  rows: z.array(UrlRow).max(20),
})
export type UrlWindow = z.infer<typeof UrlWindow>
export const UrlEvidence = z.strictObject({ run: RunInfo, page: CheckedPage })
export const Change = z.strictObject({
  state: z.enum(['new', 'changed', 'fixed', 'still_present', 'not_checked', 'not_comparable']),
  before: ProofValue.nullable(),
  after: ProofValue.nullable(),
})
export const Comparison = z.strictObject({
  before: RunInfo,
  after: RunInfo,
  ...pagination,
  changes: z.array(Change).max(20),
})
export type Comparison = z.infer<typeof Comparison>
