import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { ScheduleId, TrackingScopeConfig } from '@crawlfoundry/contracts/automation'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'

const PaidSchedule = z.object({
  id: ScheduleId,
  name: z.string(),
  scope: TrackingScopeConfig,
  // Null: nobody confirmed a limit, so it never runs.
  limitCents: z.int().nullable(),
})
// The running paid schedules of a website. Each reads the watched keywords at every run.
export async function schedules(tx: Tx, s: Scope) {
  const result = await tx.execute(
    sql`SELECT id,name,scope,limit_cents AS "limitCents" FROM jobs.tracking_schedules(${s.site})`,
  )
  return z.array(PaidSchedule).parse(result.rows)
}
export async function watched(tx: Tx, s: Scope) {
  const result = await tx.execute(
    sql`SELECT count(*)::int AS n FROM data.keyword WHERE workspace_id=${s.site} AND tracked`,
  )
  return z.int().parse(result.rows[0]?.n)
}

const Refusal = z.discriminatedUnion('constraint', [
  z.object({ constraint: z.literal('watching_schedule'), detail: z.string() }),
  z.object({ constraint: z.literal('watching_campaign') }),
])
// What data.guard_watching (measurement_opening.sql) refused, if it was that guard.
export function refusal(error: unknown): z.infer<typeof Refusal> | undefined {
  if (!(error instanceof Error)) return undefined
  return Refusal.safeParse(error).data ?? refusal(error.cause)
}
