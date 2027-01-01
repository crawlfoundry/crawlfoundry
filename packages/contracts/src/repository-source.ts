import { z } from 'zod'
import { OrganizationId, PackageId, WorkspaceId } from './access.ts'
import { AgentRunId, WakeId } from './agents.ts'
import {
  fileLimit,
  RepositoryPath,
  RepositoryPaths,
  RepositorySelection,
} from './repository-selection.ts'
export {
  fileLimit,
  RepositoryPath,
  RepositoryPaths,
  RepositorySelection,
} from './repository-selection.ts'

const commit = RepositorySelection.shape.commit
export const ReadFiles = z
  .strictObject({ base: commit.optional(), paths: RepositoryPaths.optional() })
  .refine(({ base, paths }) => !base === !paths)
export const FileContent = z.strictObject({
  path: RepositoryPath,
  content: z.string().max(fileLimit('.json')),
})
export const TaskChange = z.strictObject({ base: commit, files: z.array(FileContent).min(1).max(16) })
export type TaskChange = z.infer<typeof TaskChange>

const utf8 = new TextEncoder()
const credential =
  /-----BEGIN [^-]*PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|(?<![a-z])sk-|AKIA)[a-zA-Z0-9_-]{12,}|(?:password|token|secret|api[_-]?key)\s*["']?\s*[:=]\s*["'][^"']{4,}|(?:authorization|bearer)\s+\S{8,}|https?:\/\/[^/\s"\\]+:[^/\s"\\]+@/i
// A build that reads broken JSON stops for the whole website.
function validJson(text: string) {
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' && value !== null
  } catch {
    return false
  }
}
const File = z
  .strictObject({
    path: RepositoryPath,
    mode: z.literal('100644'),
    type: z.literal('blob'),
    content: z
      .string()
      .max(fileLimit('.json'))
      .refine(
        (s) =>
          s.isWellFormed() &&
          !s.includes('\uFFFD') &&
          !Array.from(s).some((c) => c.charCodeAt(0) < 32 && !'\t\r\n'.includes(c)) &&
          !credential.test(s),
      ),
  })
  .refine(
    ({ path, content }) =>
      utf8.encode(content).length <= fileLimit(path) && (!path.endsWith('.json') || validJson(content)),
  )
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

// Every file an agent may read or change. truncated: the repository has more.
export const RepositoryListing = z.strictObject({
  base: RepositorySelection.shape.commit,
  paths: z.array(RepositoryPath).max(2000),
  truncated: z.boolean(),
})
export type RepositoryListing = z.infer<typeof RepositoryListing>
// Complete new contents of existing files, measured against one version.
export const RepositoryDraft = z.strictObject({
  base: RepositorySelection.shape.commit,
  createdAt: z.int().positive(),
  files: RepositoryFiles,
})
export type RepositoryDraft = z.infer<typeof RepositoryDraft>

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
