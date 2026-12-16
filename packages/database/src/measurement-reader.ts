import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { PeriodSeries } from '@crawlfoundry/contracts/monitoring'
import { ContentSummary, VisibilitySummary, type DailyInput } from '@crawlfoundry/contracts/reader'
import { MeasurementFeature } from '@crawlfoundry/contracts/settings'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'

export async function features(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT app.measurement_features(${s.site}) AS features`)
  return z.array(MeasurementFeature).max(4).parse(result.rows[0]?.features)
}

const record = z.strictObject({
  fetchedAt: z.int().positive(),
  partial: z.boolean(),
  stale: z.boolean(),
  saved: z.boolean(),
  series: PeriodSeries,
})
export async function series(
  tx: Tx,
  s: Scope,
  feature: 'googleSearch' | 'monitoring',
  span: DailyInput['span'],
) {
  const result = await tx.execute(sql`SELECT data.reader_series(${s.site},${feature},${span}) AS value`)
  return record.parse(result.rows[0]?.value)
}

const visibility = VisibilitySummary.pick({
  answers: true,
  questions: true,
  citingWebsite: true,
  lastObservedAt: true,
})
const content = ContentSummary.pick({ reviews: true, pages: true, lastUpdatedAt: true })
export async function activity(
  tx: Tx,
  s: Scope,
  feature: 'visibility' | 'content',
  starts: number,
  ends: number,
) {
  const result = await tx.execute(
    sql`SELECT data.reader_activity(${s.site},${feature},${starts},${ends}) AS value`,
  )
  const row = result.rows[0]?.value
  return feature === 'visibility' ? visibility.parse(row) : content.parse(row)
}
