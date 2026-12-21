import { z } from 'zod'
import { OrganizationId, PackageId, WorkspaceId } from './access.ts'
import { AgentRunId, WakeId } from './agents.ts'
import { RepositoryPath, RepositoryPaths, RepositorySelection } from './repository-selection.ts'
export { RepositoryPath, RepositoryPaths } from './repository-selection.ts'

const utf8 = new TextEncoder()
const credential =
  /-----BEGIN [^-]*PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|sk-|AKIA)[a-zA-Z0-9_-]{12,}|(?:password|token|secret|api[_-]?key)\s*["']?\s*[:=]\s*["'][^"']{4,}|(?:authorization|bearer)\s+\S{8,}|https?:\/\/[^/\s]+:[^/\s]+@/i
const File = z.strictObject({
  path: RepositoryPath,
  mode: z.literal('100644'),
  type: z.literal('blob'),
  content: z
    .string()
    .max(16_384)
    .refine(
      (s) =>
        s.isWellFormed() &&
        !s.includes('\uFFFD') &&
        !Array.from(s).some((c) => c.charCodeAt(0) < 32 && !'\t\r\n'.includes(c)) &&
        utf8.encode(s).length <= 16_384 &&
        !credential.test(s),
    ),
})
export const RepositoryFiles = z
  .array(File)
  .min(1)
  .max(16)
  .refine(
    (files) =>
      RepositoryPaths.safeParse(files.map((file) => file.path)).success &&
      files.reduce((total, file) => total + utf8.encode(file.content).length, 0) <= 65_536,
  )
export type RepositoryFiles = z.infer<typeof RepositoryFiles>

export const RepositoryPermit = z.strictObject({
  runId: AgentRunId,
  generation: z.int().positive(),
  grantId: z.uuid(),
  expiresAt: z.int().positive(),
  organizationId: OrganizationId,
  workspaceId: WorkspaceId,
  packageId: PackageId,
  ...RepositorySelection.shape,
})
export type RepositoryPermit = z.infer<typeof RepositoryPermit>
export const RepositorySnapshot = z
  .strictObject({ permit: RepositoryPermit, files: RepositoryFiles })
  .refine(
    ({ permit, files }) =>
      permit.paths.length === files.length && files.every((file, i) => file.path === permit.paths[i]),
  )
export type RepositorySnapshot = z.infer<typeof RepositorySnapshot>

// Extra interactive consent. The private worker permit never crosses this boundary.
export const RepositoryReadChange = z.discriminatedUnion('action', [
  RepositorySelection.extend({
    action: z.literal('grant'),
    wakeId: WakeId,
    confirmed: z.literal(true),
  }),
  z.strictObject({ action: z.literal('revoke'), wakeId: WakeId }),
])
export const RepositoryReadResult = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('granted'), wakeId: WakeId, expiresAt: z.int().positive() }),
  z.strictObject({ state: z.literal('revoked'), wakeId: WakeId }),
])
