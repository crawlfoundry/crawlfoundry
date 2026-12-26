import { sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  AutomationRunRecord,
  type AutomationRunStatus,
  ScheduleId,
} from '@crawlfoundry/contracts/automation'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'

const instant = z.int().nonnegative()
// Dates and limits of a local grid or of domain data. Their areas own the rows.
export const SeriesSchedule = z.strictObject({
  id: ScheduleId,
  version: z.int().nonnegative(),
  state: z.enum(['active', 'paused', 'blocked']),
  reason: z.string().nullable(),
  cadence: z.enum(['daily', 'weekly', 'monthly']),
  firstAt: instant.nullable(),
  // The date it would continue with. Missed ones are not made up for.
  resumeAt: instant.nullable(),
  maximumRuns: z.int().positive(),
  runs: z.int().nonnegative(),
  perRunCents: z.int().nonnegative().nullable(),
  totalCents: z.int().nonnegative().nullable(),
})
export type SeriesSchedule = z.infer<typeof SeriesSchedule>

export async function series(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT jobs.series_schedules(${s.site}) AS value`)
  return z.array(SeriesSchedule).parse(result.rows[0]?.value)
}

// Newest first, also of a deleted schedule. Null: unknown or of another website.
export async function runs(
  tx: Tx,
  s: Scope,
  id: ScheduleId,
  page: {
    statuses: AutomationRunStatus[] | undefined
    before: { at: number; id: string } | null
    size: number
  },
) {
  const result = await tx.execute(
    sql`SELECT jobs.automation_run_page(${s.site},${id},${page.statuses ? sql.param(page.statuses) : null}::text[],
      ${page.before?.at ?? null},${page.before?.id ?? null}::uuid,${page.size}) AS value`,
  )
  return z.array(AutomationRunRecord).nullable().parse(result.rows[0]?.value)
}

// What a preview promised, for the person who asked. Null: too many of them are open.
export async function offer(tx: Tx, s: Scope, terms: unknown, until: number) {
  const result = await tx.execute(
    sql`SELECT jobs.offer_schedule(${s.site},${JSON.stringify(terms)}::jsonb,${until}) AS value`,
  )
  return z.uuid().parse(result.rows[0]?.value)
}
// Null: unknown, of someone else or expired. A second confirmation finds the schedule.
export async function takeOffer(tx: Tx, s: Scope, id: string) {
  const result = await tx.execute(sql`SELECT jobs.take_schedule_offer(${s.site},${id}) AS value`)
  return z
    .strictObject({ terms: z.unknown(), scheduleId: ScheduleId.nullable() })
    .nullable()
    .parse(result.rows[0]?.value)
}
export async function closeOffer(tx: Tx, s: Scope, id: string, schedule: ScheduleId) {
  await tx.execute(sql`SELECT jobs.close_schedule_offer(${s.site},${id},${schedule})`)
}
