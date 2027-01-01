import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { Desk } from './agent-models.ts'
import {
  StudyHead,
  StudyIdea,
  StudyJob,
  type StudyStart,
} from '@crawlfoundry/contracts/competitor-study'
import type { Scope } from './access.ts'
import { StorageError, type Database, type Tx } from './connection.ts'
import type { Selection } from './competitor-study-sources.ts'
import { enqueueStudy } from './queue.ts'

export async function read(
  tx: Tx,
  s: Scope,
  op: 'list' | 'rows' | 'detail' | 'watch' | 'notices' | 'release',
  input: object,
) {
  const { rows } = await tx.execute(
    sql`SELECT jobs.study_read(${s.site},${op},${JSON.stringify(input)}::jsonb) AS value`,
  )
  return rows[0]?.value
}
export async function command(
  tx: Tx,
  s: Scope,
  op: 'start' | 'target' | 'cancel' | 'watch' | 'seen',
  input: object,
  refs?: Selection,
) {
  const { rows } =
    await tx.execute(sql`SELECT jobs.study_command(${s.site},${op},${JSON.stringify(input)}::jsonb,
 ${refs ? JSON.stringify(refs) : null}::jsonb) AS value`)
  return rows[0]?.value
}
export async function start(
  tx: Tx,
  s: Scope,
  queue: Database['queue'],
  input: StudyStart,
  refs: Selection,
) {
  const value = await command(tx, s, 'start', input, refs)
  if (value === 'conflict') throw new StorageError('conflict')
  if (!value) return null
  const { head, job } = z.strictObject({ head: StudyHead, job: StudyJob.optional() }).parse(value)
  if (job) await enqueueStudy(tx, queue, job)
  return head
}
export async function bindStudyTarget(
  tx: Tx,
  s: Scope,
  id: string,
  idea: string,
  page: string,
): Promise<StudyIdea> {
  const value = await command(tx, s, 'target', { id, idea, page })
  if (!value) throw new StorageError('not_found')
  if (value === 'conflict') throw new StorageError('conflict')
  return StudyIdea.parse(value)
}

// Admission of the wording. study_wording holds the steps after it.
export async function textStep(
  tx: Tx,
  s: Scope,
  op: 'desk' | 'check' | 'preview' | 'accept' | 'load' | 'reuse',
  input: object,
) {
  const { rows } = await tx.execute(
    sql`SELECT jobs.study_text(${s.site},${op},${JSON.stringify(input)}::jsonb) AS value`,
  )
  return rows[0]?.value
}
export async function desk(tx: Tx, s: Scope) {
  const value = Desk.nullable().parse(await textStep(tx, s, 'desk', {}))
  return value?.catalog.models.length ? value : null
}
export function wording(db: Database, op: 'next' | 'send' | 'finish', input: object) {
  return db.entry(async (tx) => {
    const { rows } = await tx.execute(
      sql`SELECT jobs.study_wording(${op},${JSON.stringify(input)}::jsonb) AS value`,
    )
    return rows[0]?.value
  })
}
