import { sql } from 'drizzle-orm'
import { fromDrizzle } from 'pg-boss'
import { z } from 'zod'
import { SuggestionJob, SuggestionQuery, Suggestions } from '@crawlfoundry/contracts/keywords'
import type { Tx, Database } from './connection.ts'
import type { Scope } from './access.ts'
import { suggestionsQueue } from './queue.ts'

export async function operatorSwitch(tx: Tx, enabled: boolean | null) {
  const result = await tx.execute(sql`SELECT app.operator_suggestions(${enabled}::boolean) AS enabled`)
  return z.boolean().parse(result.rows[0]?.enabled)
}

const State = z.strictObject({ enabled: z.boolean(), retryAfter: z.int().nonnegative() })
export async function state(tx: Tx) {
  const result = await tx.execute(
    sql`SELECT enabled,retry_after AS "retryAfter" FROM app.suggestion_state()`,
  )
  return State.parse(result.rows[0])
}

export async function pause(tx: Tx) {
  await tx.execute(sql`SELECT app.pause_suggestions()`)
}

export const Result = z.strictObject({
  id: z.uuid(),
  state: z.enum(['queued', 'running', 'done', 'failed']),
  output: Suggestions.nullable(),
})
const Request = z.union([
  Result,
  z.strictObject({ state: z.literal('limited') }),
  z.strictObject({ state: z.literal('new'), id: z.uuid() }),
])
export async function begin(
  tx: Tx,
  s: Scope,
  boss: Database['queue'],
  id: string,
  digest: string,
  set: string,
  query: SuggestionQuery,
) {
  const result = await tx.execute(
    sql`SELECT jobs.request_suggestion(${s.site},${id},${digest},${JSON.stringify({ set, query })}::jsonb) AS value`,
  )
  const value = Request.parse(result.rows[0]?.value)
  if (value.state !== 'new') return value
  const message = SuggestionJob.parse({
    v: 1,
    set,
    id: value.id,
    workspaceId: s.site,
    organizationId: s.org,
  })
  const queued = await boss.send(suggestionsQueue, message, { id: value.id, db: fromDrizzle(tx, sql) })
  if (queued !== id) throw new Error('Suggestion delivery was not recorded')
  return { state: 'queued' as const, id: value.id, output: null }
}
export async function read(tx: Tx, s: Scope, id: string) {
  const result = await tx.execute(sql`SELECT jobs.read_suggestion(${s.site},${id}) AS value`)
  return Result.nullable().parse(result.rows[0]?.value)
}
export async function claim(db: Database, job: SuggestionJob) {
  return db.process(async (tx) => {
    const result = await tx.execute(
      sql`SELECT jobs.claim_suggestion(${job.id},${job.workspaceId},${job.organizationId},${job.set}) AS value`,
    )
    return SuggestionQuery.nullable().parse(result.rows[0]?.value)
  })
}
export async function authorize(db: Database, job: SuggestionJob) {
  return db.process(async (tx) => {
    const result = await tx.execute(
      sql`SELECT enabled AND retry_after=0 AND
        jobs.recheck_suggestion(${job.id},${job.workspaceId},${job.organizationId},${job.set}) AS value
        FROM app.suggestion_state()`,
    )
    return result.rows[0]?.value === true
  })
}
export async function publish(db: Database, job: SuggestionJob, output: Suggestions | null) {
  return db.process(async (tx) => {
    await tx.execute(
      sql`SELECT jobs.save_suggestion(${job.id},${job.workspaceId},${job.organizationId},${job.set},${output ? JSON.stringify(output) : null}::jsonb)`,
    )
  })
}
export async function expire(db: Database) {
  await db.process(async (tx) => {
    await tx.execute(sql`SELECT jobs.expire_suggestions()`)
  })
}
