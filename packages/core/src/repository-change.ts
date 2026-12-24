import { z } from 'zod'
import { PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { AgentRunId, type ProposalId } from '@crawlfoundry/contracts/agents'
import {
  fileLimit,
  RepositoryListing,
  RepositoryPath,
  RepositoryPaths,
  RepositorySelection,
  RepositoryFiles,
} from '@crawlfoundry/contracts/repository-source'
import type { RepositoryConnection } from '@crawlfoundry/contracts/repository'
import type { Database, Principal, Tx } from '@crawlfoundry/database'
import * as store from '@crawlfoundry/database/repository'
import { Fault } from './access.ts'
import type { GithubForge } from './github-forge.ts'
import { patchPaths } from './github-repository.ts'

// What an agent sees of a repository: file names and contents of the version it
// works on. It hands in complete new contents. Credentials, branch names and
// every write to GitHub stay with the broker.
const commit = RepositorySelection.shape.commit
const Claim = z.strictObject({
  runId: AgentRunId,
  generation: z.int().positive(),
  packageId: PackageId,
})
export const TaskSource = Claim.extend({
  // Both together read files. Without them the answer lists the files.
  base: commit.optional(),
  paths: RepositoryPaths.optional(),
}).refine(({ base, paths }) => !base === !paths)
const Content = z.strictObject({ path: RepositoryPath, content: z.string().max(fileLimit('.json')) })
export const TaskSourceRead = z.strictObject({
  workspaceId: WorkspaceId,
  packageId: PackageId,
  base: commit,
  paths: RepositoryListing.shape.paths,
  truncated: z.boolean(),
  files: z.array(Content).max(16),
})
export const TaskChange = z.strictObject({ base: commit, files: z.array(Content).min(1).max(16) })
export type TaskChange = z.infer<typeof TaskChange>
export type RepositoryReader = Pick<GithubForge, 'readFiles' | 'listFiles'>

async function connected(tx: Tx, site: WorkspaceId, claim: z.infer<typeof Claim>) {
  const result = await store.source(tx, site, claim)
  if (result.status !== 'ready') throw new Fault(result.status)
  return result.connection
}

export async function taskSource(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  reader: RepositoryReader,
  raw: z.infer<typeof TaskSource>,
) {
  if (actor.kind !== 'mcp') throw new Fault('forbidden')
  const { base, paths, ...claim } = TaskSource.parse(raw)
  const authorize = () => db.write(actor, (tx) => connected(tx, site, claim))
  const connection = await authorize()
  const listing = paths
    ? { base: base ?? '', paths: [], truncated: false }
    : await reader.listFiles(connection)
  const files = base && paths ? await reader.readFiles(connection, base, paths) : []
  // The key, the claim or the connection may have ended during the read.
  if ((await authorize()).revision !== connection.revision) throw new Fault('conflict')
  return TaskSourceRead.parse({
    workspaceId: site,
    packageId: claim.packageId,
    ...listing,
    files: files.map(({ path, content }) => ({ path, content })),
  })
}

function checkedFiles(connection: RepositoryConnection, change: TaskChange) {
  const files = RepositoryFiles.safeParse(
    change.files.map((file) => ({ ...file, mode: '100644', type: 'blob' })),
  )
  if (!files.success) throw new Fault('invalid_request')
  try {
    patchPaths(
      connection,
      files.data.map((file) => file.path),
    )
  } catch {
    throw new Fault('invalid_request')
  }
  return files.data
}

// Same transaction as the proposal. Both exist or neither does.
export async function attachChange(
  tx: Tx,
  site: WorkspaceId,
  claim: z.infer<typeof Claim> & { proposalId: ProposalId; fresh: boolean },
  raw: TaskChange,
) {
  const { proposalId, fresh, ...lease } = claim
  const change = TaskChange.parse(raw)
  const connection = await connected(tx, site, Claim.parse(lease))
  const stored = await store.attach(
    tx,
    site,
    { ...lease, proposalId, fresh },
    {
      repositoryId: connection.repositoryId,
      base: change.base,
      files: checkedFiles(connection, change),
    },
  )
  if (!stored) throw new Fault('conflict')
}

type Page = { before?: string | undefined; after?: string | undefined }
type Text = { path: string; content: string }

// What the listed pages do not say. A page explains a change only when its
// previous text occurs once in the file, so nothing hides behind a short word.
export function unlisted(old: readonly Text[], next: readonly Text[], pages: readonly Page[]) {
  return next.flatMap(({ path, content }) => {
    const source = old.find((file) => file.path === path)
    if (!source) throw new Fault('conflict')
    let known = source.content
    for (const { before, after } of pages)
      if (before && after && known.split(before).length === 2 && content.includes(after))
        known = known.replace(before, () => after)
    if (known === content) return []
    const [a, b] = [known.split('\n'), content.split('\n')]
    const shorter = Math.min(a.length, b.length)
    let start = 0
    while (start < shorter && a[start] === b[start]) start++
    let end = 0
    while (end < shorter - start && a.at(-1 - end) === b.at(-1 - end)) end++
    const cut = (lines: string[]) => lines.slice(start, lines.length - end).join('\n')
    return [{ path, before: cut(a), after: cut(b) }]
  })
}
