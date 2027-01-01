import { sql } from 'drizzle-orm'
import { fromDrizzle } from 'pg-boss'
import { z } from 'zod'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import type { DocumentId, Report } from '@crawlfoundry/contracts/documents'
import {
  ReleaseState,
  ReplyState,
  ReportAnswers,
  type ReportReply,
  ReportPreview,
  ReportSchedule,
  type ReleaseCommand,
  type ScheduleCommand,
} from '@crawlfoundry/contracts/shared-reports'
import type { Scope } from './access.ts'
import type { Database, Tx } from './connection.ts'
import { editionQueue } from './queue.ts'

export async function state(tx: Tx, s: Scope, id: DocumentId) {
  const result = await tx.execute(sql`SELECT app.report_state(${s.site},${id}) AS value`)
  const value = result.rows[0]?.value
  return value === null ? undefined : ReleaseState.parse(value)
}

export async function preview(tx: Tx, s: Scope, id: DocumentId) {
  const result = await tx.execute(sql`SELECT app.report_preview(${s.site},${id}) AS value`)
  const value = result.rows[0]?.value
  return value === null ? undefined : ReportPreview.parse(value)
}

export async function change(tx: Tx, s: Scope, command: ReleaseCommand) {
  const { id, version, siteRevision, action, confirmed } = command
  const result = await tx.execute(
    sql`SELECT app.change_report_release(${s.site},${id},${version},${siteRevision},${action},${confirmed}) AS result`,
  )
  return z.enum(['ok', 'not_found', 'conflict', 'invalid_request']).parse(result.rows[0]?.result)
}

export async function forCustomer(tx: Tx, team: OrganizationId, page: number, key: string | null) {
  const result = await tx.execute(sql`SELECT app.customer_reports(${team},${page},${key}) AS value`)
  return result.rows[0]?.value
}

const AnswerResult = z.union([
  ReplyState,
  z.strictObject({ error: z.enum(['not_found', 'invalid_request', 'limit_reached']) }),
])

export async function reply(tx: Tx, team: OrganizationId, key: string, command: ReportReply) {
  const text = command.kind === 'question' ? command.text : null
  const result = await tx.execute(
    sql`SELECT app.answer_report(${team},${key},${command.kind},${text}) AS value`,
  )
  return AnswerResult.parse(result.rows[0]?.value)
}

export async function answers(tx: Tx, s: Scope, ids: DocumentId[]) {
  const result = await tx.execute(
    sql`SELECT app.report_answers(${s.site},ARRAY[${sql.join(
      ids.map((id) => sql`${id}::uuid`),
      sql`,`,
    )}]) AS value`,
  )
  return ReportAnswers.parse(result.rows[0]?.value)
}

// A report schedule issues frozen editions. See migrations/report_schedule.sql.
export async function schedule(tx: Tx, s: Scope, id: DocumentId) {
  const result = await tx.execute(sql`SELECT app.report_schedule_view(${s.site},${id}) AS value`)
  const value = result.rows[0]?.value
  return value === null ? undefined : ReportSchedule.parse(value)
}

export async function changeSchedule(tx: Tx, s: Scope, command: ScheduleCommand) {
  const { id, version, action } = command
  const plan = action === 'save' ? command : { cadence: null, day: null }
  const result = await tx.execute(
    sql`SELECT app.change_report_schedule(${s.site},${id},${version},${action},${plan.cadence},${plan.day}) AS result`,
  )
  return z.enum(['ok', 'not_found', 'conflict', 'invalid_request']).parse(result.rows[0]?.result)
}

const Delivery = z.strictObject({ v: z.literal(1), id: z.uuid() })
// The job of one edition, sent in the transaction that created the edition.
export async function enqueueEdition(tx: Tx, queue: Database['queue'], id: string) {
  const job = await queue.send(editionQueue, Delivery.parse({ v: 1, id }), {
    id,
    db: fromDrizzle(tx, sql),
  })
  if (job !== id) throw new Error('Report edition delivery was not recorded')
}

// Due slots become editions and jobs in one transaction. A slot exists once.
export async function dispatchEditions(db: Database) {
  await db.process(async (tx) => {
    const rows = await tx.execute(sql`SELECT delivery_id FROM app.due_report_editions()`)
    for (const row of rows.rows) await enqueueEdition(tx, db.queue, z.uuid().parse(row.delivery_id))
  })
}

export async function consumeEditions(
  db: Database,
  signal: AbortSignal,
  issue: (id: string) => Promise<unknown>,
) {
  await db.queue.work(
    editionQueue,
    { batchSize: 5, pollingIntervalSeconds: 5, burstWhenBatchFull: true },
    async (jobs) => {
      for (const job of jobs) {
        const entry = Delivery.parse(job.data)
        if (job.id !== entry.id) throw new Error('Unexpected report edition identity')
        if (!signal.aborted) await issue(entry.id)
      }
    },
  )
}

// Reading and storing share one transaction. A paused or ended schedule yields undefined, a period
// without data null.
export function issueEdition(
  db: Database,
  delivery: string,
  compose: (tx: Tx) => Promise<{ title: string; body: Report } | null | undefined>,
  // Sends a ready edition to the recipients of its schedule in the same transaction.
  deliver?: (tx: Tx) => Promise<unknown>,
) {
  return db.process(async (tx) => {
    const edition = await compose(tx)
    if (edition === undefined) return 'same' as const
    const stored = await tx.execute(
      sql`SELECT app.finish_report_edition(${delivery},${edition?.title ?? null},${edition ? JSON.stringify(edition.body) : null}::jsonb) AS result`,
    )
    const state = z.enum(['ready', 'empty', 'skipped', 'same']).parse(stored.rows[0]?.result)
    if (state === 'ready' && deliver) await deliver(tx)
    return state
  })
}

export async function released<S extends z.ZodType>(
  tx: Tx,
  s: Scope,
  page: number,
  key: string | null,
  schema: S,
) {
  const result = await tx.execute(sql`SELECT app.program_reports(${s.site},${page},${key}) AS value`)
  const value = result.rows[0]?.value
  if (value == null) return undefined
  return schema.parse(value)
}
