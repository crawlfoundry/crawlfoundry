import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { MeasuredSource } from '@crawlfoundry/contracts/agent/measurement'
import { Window } from '@crawlfoundry/contracts/analytics'
import { PeriodBinding } from '@crawlfoundry/contracts/monitoring'
import { SourceFailure } from '@crawlfoundry/contracts/sources'
import {
  GoalChoice,
  GoalReading,
  type GoalChange,
  type GoalSpan,
} from '@crawlfoundry/contracts/visitor-goals'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'

// The goals of a website and their course (visitor_goals.sql). Null: no source is connected.
const Stored = z.strictObject({
  source: MeasuredSource,
  key: PeriodBinding.nullable(),
  canManage: z.boolean(),
  choice: GoalChoice,
  labels: z.record(z.string(), z.string()),
  issue: SourceFailure.nullable(),
  period: Window.nullable(),
  readAt: z.int().positive().nullable(),
  // The choice the reading was made with.
  definition: z.string().nullable(),
  reading: GoalReading.nullable(),
})
export type StoredGoals = z.infer<typeof Stored>
export async function report(tx: Tx, s: Scope, span: GoalSpan) {
  const result = await tx.execute(sql`SELECT data.goal_report(${s.site},${span}) AS value`)
  return Stored.nullable().parse(result.rows[0]?.value ?? null)
}
// False: more goals than a website can have.
export async function save(tx: Tx, s: Scope, goals: GoalChange[]) {
  const result = await tx.execute(
    sql`SELECT data.save_goals(${s.site},${JSON.stringify(goals)}::jsonb) AS ok`,
  )
  return result.rows[0]?.ok === true
}
