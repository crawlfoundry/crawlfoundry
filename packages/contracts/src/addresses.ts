import { z } from 'zod'
import { AuditId, OperationId, OrganizationId, PackageId, WorkspaceId } from './access.ts'
import { DocumentId } from './documents.ts'
import { AddressNumber, OrgSlug, SlugWindow, WorkspaceSlug } from './slugs.ts'

export { AddressNumber, OrgSlug, WorkspaceSlug, reservedSlugs } from './slugs.ts'

const pair = <S extends z.ZodType>(id: S) => z.array(z.tuple([id, AddressNumber])).max(5000)
// Identifier tables of one workspace. The browser maps numbers locally (ADR 0010).
export const WorkspaceNumbers = z.strictObject({
  runs: pair(AuditId),
  packages: pair(PackageId),
  documents: pair(DocumentId),
})
export type WorkspaceNumbers = z.infer<typeof WorkspaceNumbers>

// Exactly one form: organization, workspace, job number or job identifier.
export const ResolveQuery = z.union([
  z.strictObject({ org: z.string().min(1).max(40) }),
  z.strictObject({ org: z.string().min(1).max(40), ws: z.string().min(1).max(100) }),
  z.strictObject({ org: z.string().min(1).max(40), job: z.coerce.number().pipe(AddressNumber) }),
  z.strictObject({ operation: OperationId }),
])
export type ResolveQuery = z.infer<typeof ResolveQuery>
export const Resolved = z.strictObject({
  organizationId: OrganizationId,
  org: OrgSlug,
  workspaceId: WorkspaceId.optional(),
  ws: WorkspaceSlug.optional(),
  operationId: OperationId.optional(),
  job: AddressNumber.optional(),
})
export type Resolved = z.infer<typeof Resolved>

export const RenameSlug = z.strictObject({ slug: z.string().min(1).max(100) })
export type RenameSlug = z.infer<typeof RenameSlug>
export const RenamedOrganization = z.strictObject({
  organizationId: OrganizationId,
  slug: OrgSlug,
  slugWindow: SlugWindow.optional(),
})
export const RenamedWorkspace = z.strictObject({
  workspaceId: WorkspaceId,
  slug: WorkspaceSlug,
  slugWindow: SlugWindow.optional(),
})
