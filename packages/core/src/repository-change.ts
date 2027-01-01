import { z } from 'zod'
import { PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { AgentRunId, ProposalId } from '@crawlfoundry/contracts/agents'
import { randomUUID } from 'node:crypto'
import {
  FileContent,
  ReadFiles,
  TaskChange,
  RepositoryListing,
  RepositorySelection,
  RepositoryFiles,
} from '@crawlfoundry/contracts/repository-source'
import type { RepositoryConnection } from '@crawlfoundry/contracts/repository'
import { taskWork, type Database, type Principal, type Tx } from '@crawlfoundry/database'
import * as store from '@crawlfoundry/database/repository'
import { Fault } from './access.ts'
import { ProjectChange } from './agent-catalog.ts'
import type { GithubForge } from './github-forge.ts'
import { patchPaths } from './github-repository.ts'
import { moduleCommand, moduleQuery } from './modules.ts'

// What an agent sees of a repository: file names and contents of the version it
// works on. It hands in complete new contents. Credentials, branch names and
// every write to GitHub stay with the broker.
const commit = RepositorySelection.shape.commit
const Claim = z.strictObject({
  runId: AgentRunId,
  generation: z.int().positive(),
  packageId: PackageId,
})
// Both together read files. Without them the answer lists the files.
export const TaskSource = Claim.extend(ReadFiles.shape).refine(({ base, paths }) => !base === !paths)
export const TaskSourceRead = z.strictObject({
  workspaceId: WorkspaceId,
  packageId: PackageId,
  base: commit,
  paths: RepositoryListing.shape.paths,
  truncated: z.boolean(),
  files: z.array(FileContent).max(16),
})
export { ReadFiles, TaskChange }
export type RepositoryReader = Pick<GithubForge, 'readFiles' | 'listFiles'>
// The server offers its own reader once per database (apps/server/src/app.ts). None without GitHub.
const offered = new WeakMap<Database, RepositoryReader>()
export function offerProjects(db: Database, reader: RepositoryReader | undefined) {
  if (reader) offered.set(db, reader)
}
export const projectReader = (db: Database) => offered.get(db)

async function connected(tx: Tx, site: WorkspaceId, claim: z.infer<typeof Claim>) {
  const result = await store.source(tx, site, claim)
  if (result.status !== 'ready') throw new Fault(result.status)
  return result.connection
}

type Selected = { base?: string | undefined; paths?: string[] | undefined }
async function readSource(
  authorize: () => Promise<{ packageId: PackageId; connection: RepositoryConnection }>,
  reader: RepositoryReader,
  { base, paths }: Selected,
  signal?: AbortSignal,
  initial?: { packageId: PackageId; connection: RepositoryConnection },
) {
  const { packageId, connection } = initial ?? (await authorize())
  if (paths) checkPaths(connection, paths)
  const listing = paths
    ? { base: base ?? '', paths: [], truncated: false }
    : await reader.listFiles(connection, signal)
  const files = base && paths ? await reader.readFiles(connection, base, paths, signal) : []
  // The key, the claim or the connection may have ended during the read.
  if ((await authorize()).connection.revision !== connection.revision) throw new Fault('conflict')
  return { packageId, ...listing, files: files.map(({ path, content }) => ({ path, content })) }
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
  const { packageId } = claim
  const authorize = () =>
    db.write(actor, async (tx) => ({ packageId, connection: await connected(tx, site, claim) }))
  const read = await readSource(authorize, reader, { base, paths })
  return TaskSourceRead.parse({ workspaceId: site, ...read })
}

// The connected project of a website, null without one. Its files need a held task.
export function siteProject(db: Database, actor: Principal, site: WorkspaceId) {
  const w = WorkspaceId.parse(site)
  return moduleQuery('agents', db, actor, w, taskWork.SiteProject, taskWork.siteProject)
}
// The same for a task this connection holds, named by its run or the task.
export async function readTaskFiles(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  reader: RepositoryReader,
  held: string,
  raw: z.input<typeof ReadFiles> = {},
) {
  const w = WorkspaceId.parse(site)
  const ref = z.uuid().parse(held)
  const input = ReadFiles.parse(raw)
  const project = () =>
    moduleCommand('agents', db, actor, w, async (tx, s) => {
      const found = await taskWork.project(tx, s, ref)
      if (found.status === 'ready') return found
      throw new Fault(found.status === 'not_found' ? 'not_found' : 'conflict')
    })
  return TaskSourceRead.parse({ workspaceId: w, ...(await readSource(project, reader, input)) })
}

export function plainFiles(files: TaskChange['files']) {
  const checked = RepositoryFiles.safeParse(
    files.map((file) => ({ ...file, mode: '100644', type: 'blob' })),
  )
  if (!checked.success) throw new Fault('invalid_request')
  return checked.data
}
// Only files an agent may change, inside the folder of the connection.
export function allowedFiles(connection: RepositoryConnection, files: RepositoryFiles) {
  checkPaths(
    connection,
    files.map((file) => file.path),
  )
  return files
}
function checkPaths(connection: RepositoryConnection, paths: string[]) {
  try {
    patchPaths(connection, paths)
  } catch {
    throw new Fault('invalid_request')
  }
}

// Same transaction as the proposal. Both exist or neither does.
export async function attachChange(
  tx: Tx,
  site: WorkspaceId,
  claim: z.infer<typeof Claim> & { proposalId: ProposalId; fresh: boolean },
  raw: TaskChange,
  agent?: store.AgentSubmission,
) {
  const { proposalId, fresh, ...lease } = claim
  const change = TaskChange.parse(raw)
  const connection = agent?.connection ?? (await connected(tx, site, Claim.parse(lease)))
  const stored = await store.attach(
    tx,
    site,
    { ...lease, proposalId, fresh },
    {
      repositoryId: connection.repositoryId,
      base: change.base,
      files: allowedFiles(connection, plainFiles(change.files)),
    },
    agent,
  )
  if (!stored) throw new Fault('conflict')
}

// Only the app has this reader. The proof never enters a GitHub request.
export async function runProject(
  db: Database,
  proof: store.ProjectProof,
  action: string,
  input: Record<string, unknown>,
  spend: (agent: string) => void,
  signal?: AbortSignal,
) {
  const reader = projectReader(db)
  if (!reader) throw new Fault('forbidden')
  const { packageId, workspaceId, runId, generation } = proof
  const authorize = async () => {
    signal?.throwIfAborted()
    const project = await db.entry((tx) => store.agentProject(tx, proof, action === 'project'))
    if (!project) throw new Fault('forbidden')
    const { connection, agentId } = project
    if (connection.workspaceId !== workspaceId || connection.organizationId !== proof.organizationId)
      throw new Fault('forbidden')
    return { packageId, connection, agentId }
  }
  const initial = await authorize()
  const { connection } = initial
  spend(initial.agentId)
  if (action === 'project') {
    const listing = await readSource(authorize, reader, {}, signal, initial)
    return listing.paths.length > 0
  }
  if (action !== 'read_files' && action !== 'propose_change') throw new Fault('forbidden')
  const change = action === 'propose_change' ? ProjectChange.safeParse(input).data : undefined
  const selected = change
    ? { base: change.base, paths: change.files.map((file) => file.path) }
    : action === 'read_files' && ReadFiles.safeParse(input).data
  if (!selected) throw new Fault('invalid_request')
  // The broker verifies the current tip before and after reading every selected blob.
  const source = await readSource(authorize, reader, selected, signal, initial)
  if (!selected.paths) return source
  const files = allowedFiles(connection, plainFiles(source.files))
  if (files.length !== selected.paths.length || files.some((f, i) => f.path !== selected.paths?.[i]))
    throw new Fault('conflict')
  if (!change) return { base: source.base, files: source.files }
  const { base, files: replacements, summary, steps, pages } = change
  const proposalId = ProposalId.parse(randomUUID())
  await db.entry((tx) =>
    attachChange(
      tx,
      workspaceId,
      { runId, generation, packageId, proposalId, fresh: true },
      { base, files: replacements },
      { proof, connection, summary, instruction: { steps, pages } },
    ),
  )
  return { state: 'ready', tested: false }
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
