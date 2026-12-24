import { sql } from 'drizzle-orm'
import { fromDrizzle } from 'pg-boss'
import { z } from 'zod'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import type { DocumentId, Report } from '@crawlfoundry/contracts/documents'
import { AnswerOrigin } from '@crawlfoundry/contracts/visibility-summary'
import { Day, Window } from '@crawlfoundry/contracts/analytics'
import { ImpactMeasurement } from '@crawlfoundry/contracts/agents'
import { AuditSummary } from '@crawlfoundry/contracts/audit'
import { Vitals } from '@crawlfoundry/contracts/monitoring'
import {
  ReleaseState,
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

// Aggregate daily values and audit totals only. Values are checked again when composed.
export const EditionInput = z.strictObject({
  delivery: z.uuid(),
  cadence: z.enum(['weekly', 'monthly']),
  domain: z.string().min(1).max(253),
  title: z.string().min(1).max(200),
  language: z.enum(['de', 'en']),
  layout: z.enum(['letter', 'ledger', 'cards']).nullable(),
  intro: z.string().max(2000),
  period: Window,
  measurements: z
    .array(
      z.strictObject({
        feature: z.enum(['monitoring', 'googleSearch']),
        fetchedAt: z.int().positive(),
        kind: z.enum(['traffic', 'search']),
        measuredThrough: z.int().positive().nullable(),
        currentTo: Day.nullable(),
        days: z.array(z.record(z.string(), z.unknown())).max(1100),
      }),
    )
    .max(2),
  audit: z
    .strictObject({
      checkedAt: z.int().positive(),
      pagesChecked: z.int().nonnegative(),
      findingCount: z.int().nonnegative(),
      warningCount: z.int().nonnegative(),
      coverage: z.enum(['partial', 'complete']),
      nextAction: z.enum(['review_findings', 'repeat_audit']),
    })
    .nullable(),
})
export type EditionInput = z.infer<typeof EditionInput>

// Aggregates for the other report sections. A null value means the module is
// off or nothing is stored. Answers carry only what the brand-mention rule needs.
const count = z.int().nonnegative()
const time = z.int().positive()
const expired = z.object({ state: z.literal('expired'), evidenceId: z.uuid() })
const decision = {
  decision: z.enum(['applied', 'declined']).nullable(),
  decidedAt: time.nullable(),
}
export const EditionParts = z.strictObject({
  modules: z.array(z.string().max(40)).max(20),
  template: z.array(z.string().max(200)).max(20),
  keywords: z
    .strictObject({
      tracked: count,
      measured: count,
      top: count,
      unconfirmed: count,
      from: time.nullable(),
      to: time.nullable(),
    })
    .nullable(),
  competition: z
    .strictObject({
      domain: z.string().min(1).max(253),
      market: z.string().regex(/^[A-Z]{2}$/),
      language: z.enum(['de', 'en']),
      count,
      shown: count,
      total: count,
      shared: count,
      ahead: count,
      behind: count,
      onlyRival: count,
      from: time.nullable(),
      to: time.nullable(),
    })
    .nullable(),
  backlinks: z
    .strictObject({
      date: Day,
      partial: z.boolean(),
      domains: count,
      active: count,
      recent: count,
      lost: count,
    })
    .nullable(),
  visibility: z
    .strictObject({
      total: count,
      domain: z.string().min(1).max(253),
      // Counted answers of each origin, most answers first (visibility_reading.sql).
      origins: z
        .array(
          z.strictObject({
            origin: AnswerOrigin,
            answers: count,
            mentioned: count,
            cited: count,
            waiting: count,
            first: time,
            last: time,
          }),
        )
        .max(4)
        .optional(),
      answers: z
        .array(
          z.strictObject({
            observedAt: time,
            response: z.string().max(48000),
            citations: z.array(z.string().max(2048)).max(50),
            brand: z.string().max(120),
          }),
        )
        .max(200),
    })
    .nullable(),
  work: z
    .array(
      z.discriminatedUnion('kind', [
        z.strictObject({
          kind: z.literal('audit'),
          ...decision,
          before: z.discriminatedUnion('state', [
            expired,
            z.object({
              state: z.literal('retained'),
              evidenceId: z.uuid(),
              auditId: z.uuid(),
              checkedAt: time,
              outcome: z.string(),
              snapshot: z.object({ domain: z.string(), source: AuditSummary.shape.source }).nullable(),
            }),
          ]),
          after: z
            .discriminatedUnion('state', [
              expired,
              z.object({
                state: z.literal('retained'),
                evidenceId: z.uuid(),
                auditId: z.uuid(),
                checkedAt: time,
                outcome: z.string(),
                snapshot: z.object({ domain: z.string(), source: AuditSummary.shape.source }).nullable(),
              }),
            ])
            .nullable(),
        }),
        z.strictObject({
          kind: z.literal('search'),
          ...decision,
          before: z.discriminatedUnion('state', [
            expired,
            z.object({
              state: z.literal('retained'),
              evidenceId: z.uuid(),
              checkedAt: time,
              outcome: z.string(),
              snapshot: z.object({
                url: z.string(),
                query: z.string().nullable(),
                criterion: z.string(),
                span: z.number(),
              }),
            }),
          ]),
          after: z
            .discriminatedUnion('state', [
              expired,
              z.object({
                state: z.literal('retained'),
                evidenceId: z.uuid(),
                checkedAt: time,
                outcome: z.string(),
                snapshot: z.object({
                  url: z.string(),
                  query: z.string().nullable(),
                  criterion: z.string(),
                  span: z.number(),
                }),
              }),
            ])
            .nullable(),
        }),
      ]),
    )
    .max(100),
  impact: z.array(
    ImpactMeasurement.pick({ state: true, readAt: true, before: true, after: true }).strict(),
  ),
  vitals: z.strictObject({ fetchedAt: time, period: Window, vitals: Vitals }).nullable(),
})
export type EditionParts = z.infer<typeof EditionParts>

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

// Reading and storing share one transaction. A paused or ended schedule yields null.
// Theme, depth and branding of the template (report_plan.sql). The composer validates them.
export const EditionStyle = z.strictObject({
  theme: z.unknown().optional(),
  depth: z.unknown().optional(),
  brand: z.unknown().optional(),
})
export type EditionStyle = z.infer<typeof EditionStyle>
export function issueEdition(
  db: Database,
  delivery: string,
  compose: (
    input: EditionInput,
    parts: EditionParts | null,
    style: EditionStyle,
  ) => { title: string; body: Report } | null,
  // Sends a ready edition to the recipients of its schedule in the same transaction.
  deliver?: (tx: Tx) => Promise<unknown>,
) {
  return db.process(async (tx) => {
    const result = await tx.execute(sql`SELECT app.report_edition_input(${delivery}) AS value`)
    const value = result.rows[0]?.value
    if (value === null || value === undefined) return 'same' as const
    const extra = await tx.execute(sql`SELECT app.report_edition_parts(${delivery}) AS value`)
    const parts = extra.rows[0]?.value
    const look = await tx.execute(sql`SELECT app.report_edition_style(${delivery}) AS value`)
    const edition = compose(
      EditionInput.parse(value),
      parts === null || parts === undefined ? null : EditionParts.parse(parts),
      EditionStyle.parse(look.rows[0]?.value ?? {}),
    )
    const stored = await tx.execute(
      sql`SELECT app.finish_report_edition(${delivery},${edition?.title ?? null},${edition ? JSON.stringify(edition.body) : null}::jsonb) AS result`,
    )
    const state = z.enum(['ready', 'empty', 'skipped', 'same']).parse(stored.rows[0]?.result)
    if (state === 'ready' && deliver) await deliver(tx)
    return state
  })
}
