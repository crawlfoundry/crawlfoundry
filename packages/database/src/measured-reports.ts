import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { MeasuredSource } from '@crawlfoundry/contracts/agent/measurement'
import {
  PeriodSeries,
  ReportData,
  StoredSearch,
  StoredTraffic,
} from '@crawlfoundry/contracts/monitoring'
import type { SourceFeature } from '@crawlfoundry/contracts/sources'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'

// Stored measurements for programs (measured_reports.sql). Null: no source is connected.
const daysOf = <T extends z.ZodType>(report: T) =>
  z.strictObject({ source: MeasuredSource, reports: z.array(report).max(9) })
export const stored = {
  googleSearch: daysOf(StoredSearch),
  monitoring: daysOf(StoredTraffic),
}
export type StoredDays<F extends SourceFeature> = z.infer<(typeof stored)[F]>
export async function days<F extends SourceFeature>(tx: Tx, s: Scope, feature: F) {
  const result = await tx.execute(sql`SELECT data.measured_days(${s.site},${feature}) AS value`)
  const value = result.rows[0]?.value
  return value == null ? null : (stored[feature].parse(value) as StoredDays<F>)
}

const Stored = z.strictObject({
  source: MeasuredSource,
  report: ReportData.nullable(),
  period: PeriodSeries.nullable(),
  readAt: z.int().positive().nullable(),
})
// Without a length only the source itself.
export async function report(tx: Tx, s: Scope, feature: SourceFeature, span = 0) {
  const result = await tx.execute(
    sql`SELECT data.measured_report(${s.site},${feature},${span}) AS value`,
  )
  return Stored.nullable().parse(result.rows[0]?.value ?? null)
}

export async function indexPage(tx: Tx, s: Scope, source: string, path: string) {
  const result = await tx.execute(sql`SELECT data.index_page_number(${s.site},${source},${path}) AS id`)
  return z.coerce.number().int().positive().nullable().parse(result.rows[0]?.id)
}

// Names the newest report of a source. Null before the first read.
export async function periodKey(tx: Tx, s: Scope, feature: SourceFeature) {
  const part = feature === 'monitoring' ? 'traffic' : 'search'
  const result = await tx.execute(
    sql`SELECT data.site_indicators(${s.site})#>>ARRAY[${part}::text,'history','key'] AS key`,
  )
  return z
    .string()
    .nullable()
    .parse(result.rows[0]?.key ?? null)
}
