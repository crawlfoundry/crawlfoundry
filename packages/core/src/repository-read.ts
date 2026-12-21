import { isDeepStrictEqual } from 'node:util'
import type { z } from 'zod'
import { PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  RepositoryPermit,
  RepositorySnapshot,
  RepositoryReadChange,
} from '@crawlfoundry/contracts/repository-source'
import { repositoryRead, type agents, type Database, type Principal } from '@crawlfoundry/database'
import type { GithubForge } from './github-forge.ts'
import { Fault } from './access.ts'
import { moduleCommand } from './modules.ts'

// This is an extra session-only consent for a specific Start now request.
// It never wakes an agent, reserves money or exposes the worker's grant id.
export function changeRepositoryRead(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  task: PackageId,
  body: z.input<typeof RepositoryReadChange>,
) {
  if (actor.kind !== 'session' || !actor.expectedAccess) throw new Fault('forbidden')
  const id = PackageId.parse(task)
  const change = RepositoryReadChange.parse(body)
  const { wakeId } = change
  return moduleCommand('agents', db, actor, WorkspaceId.parse(workspace), async (tx, s) => {
    if (change.action === 'revoke') {
      if (!(await repositoryRead.revoke(tx, s, id, wakeId))) throw new Fault('not_found')
      return { state: 'revoked', wakeId } as const
    }
    const expiresAt = await repositoryRead.grant(tx, s, id, change)
    if (expiresAt === null) throw new Fault('conflict')
    return { state: 'granted', wakeId, expiresAt } as const
  })
}

export type RepositorySource = {
  authorize(lease: agents.Lease, signal: AbortSignal): Promise<RepositoryPermit | null>
  read(permit: RepositoryPermit, signal: AbortSignal): Promise<RepositorySnapshot>
}

export function repositorySource(db: Database, read: RepositorySource['read']): RepositorySource {
  return {
    async authorize(lease, signal) {
      signal.throwIfAborted()
      const permit = await db.process((tx) => repositoryRead.authorize(tx, lease))
      signal.throwIfAborted()
      return permit
    },
    read,
  }
}

// The GitHub adapter stays on the server side of the private socket. Never
// accept a caller-supplied repository connection or hold a lock across I/O.
export async function readRepositoryFiles(
  db: Database,
  forge: Pick<GithubForge, 'readFiles'>,
  input: RepositoryPermit,
  signal: AbortSignal,
): Promise<RepositorySnapshot> {
  const permit = RepositoryPermit.parse(input)
  const remaining = permit.expiresAt - Date.now()
  if (remaining <= 0) throw new Fault('forbidden')
  const live = AbortSignal.any([signal, AbortSignal.timeout(Math.min(remaining, 20_000))])
  const binding = async (claim: boolean) => {
    live.throwIfAborted()
    const connection = await db.entry((tx) => repositoryRead.connection(tx, permit, claim))
    live.throwIfAborted()
    if (
      !connection ||
      connection.organizationId !== permit.organizationId ||
      connection.workspaceId !== permit.workspaceId ||
      connection.repositoryId !== permit.repositoryId ||
      connection.revision !== permit.revision ||
      (connection.root && permit.paths.some((path) => !path.startsWith(connection.root + '/')))
    )
      throw new Fault('forbidden')
    return connection
  }
  const connection = await binding(true)
  const files = await forge.readFiles(connection, permit.commit, permit.paths, live)
  const snapshot = RepositorySnapshot.parse({ permit, files })
  if (!isDeepStrictEqual(connection, await binding(false))) throw new Fault('forbidden')
  return snapshot
}
