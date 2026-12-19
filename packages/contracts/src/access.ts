import { z } from 'zod'
import { OrgSlug, WorkspaceSlug } from './slugs.ts'

export const WorkspaceId = z.uuid().toLowerCase().brand<'Workspace'>()
export type WorkspaceId = z.infer<typeof WorkspaceId>
export const OrganizationId = z.uuid().toLowerCase().brand<'Organization'>()
export type OrganizationId = z.infer<typeof OrganizationId>
export const PackageId = z.uuid().toLowerCase().brand<'WorkPackage'>()
export type PackageId = z.infer<typeof PackageId>
export const UrlId = z.uuid().toLowerCase().brand<'Url'>()
export type UrlId = z.infer<typeof UrlId>
export const AuditId = z.uuid().toLowerCase().brand<'Audit'>()
export type AuditId = z.infer<typeof AuditId>
export const OperationId = z.uuid().toLowerCase().brand<'Operation'>()
export type OperationId = z.infer<typeof OperationId>
export const Cents = z.int().nonnegative().brand<'EuroCents'>()
export type Cents = z.infer<typeof Cents>
export const Revision = z.int().nonnegative()
export const Version = z.strictObject({
  workspaceId: WorkspaceId,
  revision: Revision,
  accessRevision: z.string().regex(/^[a-f0-9]{64}$/),
})
export type Version = z.infer<typeof Version>
export const Site = Version.extend({
  organizationId: OrganizationId,
  organization: z.string().min(1).max(150),
  domain: z.string().min(1).max(253),
  canStart: z.boolean(),
  // Readable address parts (ADR 0010), present in the session payload.
  slug: WorkspaceSlug.optional(),
  orgSlug: OrgSlug.optional(),
})
export type Site = z.infer<typeof Site>
export const Identity = z.strictObject({
  subject: z.string().min(1).max(200),
  name: z.string().min(1).max(150),
  session: z.string().length(64),
})
export const Signal = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('revision'),
    versions: z.array(Version),
    orgAccess: Version.shape.accessRevision.optional(),
    orgRevision: Version.shape.accessRevision.optional(),
    session: z.string().length(64),
  }),
  z.strictObject({ type: z.literal('revoked') }),
])
export type Signal = z.infer<typeof Signal>
export const ErrorCode = z.enum([
  'invalid_request',
  'unauthorized',
  'forbidden',
  'not_found',
  'conflict',
  'limit_reached',
  // Too many unconfirmed price quotes are open. They expire on their own within minutes.
  'quotes_open',
  'detail_expired',
  'recovery_required',
  'unavailable',
  'internal_error',
  'too_large',
  'unsupported_version',
])
export type ErrorCode = z.infer<typeof ErrorCode>
export const Problem = z.strictObject({ error: ErrorCode, requestId: z.uuid() })
export type Problem = z.infer<typeof Problem>
