import { sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  AreaRunReport,
  LocalBusinessPage,
  type AreaScheduleId,
  type LocalBusinessCommand,
} from '@crawlfoundry/contracts/documents'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'

export async function read(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT data.local_businesses(${s.site}) AS value`)
  return LocalBusinessPage.parse(result.rows[0]?.value)
}

export async function change(tx: Tx, s: Scope, command: LocalBusinessCommand) {
  const result = await tx.execute(
    sql`SELECT data.change_local_business(${s.site},${JSON.stringify(command)}::jsonb) AS value`,
  )
  return z.enum(['not_found', 'conflict', 'limit_reached']).nullable().parse(result.rows[0]?.value)
}

export async function lastRun(tx: Tx, s: Scope, schedule: AreaScheduleId) {
  const result = await tx.execute(sql`SELECT jobs.area_last_run(${s.site},${schedule}) AS value`)
  return AreaRunReport.nullable().parse(result.rows[0]?.value)
}
