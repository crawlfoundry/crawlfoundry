import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { PackageId } from '@crawlfoundry/contracts/access'
import type { WakeId } from '@crawlfoundry/contracts/agents'
import { RepositoryConnection } from '@crawlfoundry/contracts/repository'
import { RepositoryPermit } from '@crawlfoundry/contracts/repository-source'
import type { Scope } from './access.ts'
import type { Lease } from './agents.ts'
import type { Tx } from './connection.ts'

type Grant = Pick<RepositoryPermit, 'repositoryId' | 'revision' | 'commit' | 'paths'> & {
  wakeId: WakeId
}

export async function grant(tx: Tx, s: Scope, task: PackageId, approval: Grant) {
  const { wakeId, repositoryId, revision, commit, paths } = approval
  const result = await tx.execute(sql`SELECT app.grant_repository_read(${s.site},${task},${wakeId},
    ${repositoryId}::bigint,${revision}::integer,${commit},${JSON.stringify(paths)}::jsonb) AS until`)
  return z.coerce.number().int().positive().nullable().parse(result.rows[0]?.until)
}

export async function revoke(tx: Tx, s: Scope, task: PackageId, wake: WakeId) {
  const result = await tx.execute(
    sql`SELECT app.revoke_repository_read(${s.site},${task},${wake}) AS revoked`,
  )
  return z.boolean().parse(result.rows[0]?.revoked)
}

export async function authorize(tx: Tx, lease: Lease) {
  const result = await tx.execute(
    sql`SELECT jobs.authorize_repository_read(${lease.runId},${lease.generation}::integer) AS permit`,
  )
  return RepositoryPermit.nullable().parse(result.rows[0]?.permit)
}

export async function recordCheck(tx: Tx, permit: RepositoryPermit, verdict: 'pass' | 'fail') {
  const result = await tx.execute(
    sql`SELECT jobs.record_repository_check(${JSON.stringify(permit)}::jsonb,${verdict}) AS recorded`,
  )
  return z.boolean().parse(result.rows[0]?.recorded)
}

// Only the local, unauthenticated service transaction can resolve a worker's
// private capability. A second claim cannot trigger another external read.
export async function connection(tx: Tx, permit: RepositoryPermit, claim: boolean) {
  const result = await tx.execute(
    sql`SELECT app.repository_read_files(${JSON.stringify(permit)}::jsonb,${claim}) AS binding`,
  )
  return RepositoryConnection.nullable().parse(result.rows[0]?.binding)
}
