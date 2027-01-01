import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { ReadPage, SitemapPage, StudyJob } from '@crawlfoundry/contracts/competitor-study'
import { Inputs } from './competitor-study-sources.ts'
import type { Database, Tx } from './connection.ts'
import { enqueueStudy } from './queue.ts'

export function step(
  db: Database,
  job: StudyJob,
  op: 'claim' | 'pulse' | 'permit' | 'maps' | 'sample' | 'batch' | 'page' | 'publish' | 'fail',
  data: object = {},
) {
  return db.process(async (tx) => {
    const { rows } = await tx.execute(
      sql`SELECT jobs.study_work(${JSON.stringify(job)}::jsonb,${op},${JSON.stringify(data)}::jsonb) AS value`,
    )
    return rows[0]?.value
  })
}
export const Batch = z
  .array(z.strictObject({ url: z.string(), slot: z.number(), attempt: z.number() }))
  .max(5)
const Sample = z.object({
  measurement: ReadPage.extend({ quote: z.string().nullable() }).nullable(),
  at: z.number().nullable(),
})
const Next = z.union([
  z.object({ job: StudyJob }),
  z.object({ inputs: Inputs, sample: Sample.array().max(200), sitemap: SitemapPage.array().max(20000) }),
])
export function advance(db: Database, job: StudyJob, data: object, wait = 0) {
  return db.process(async (tx) => {
    const { rows } = await tx.execute(
      sql`SELECT jobs.study_work(${JSON.stringify(job)}::jsonb,${wait ? 'retry' : 'advance'},${JSON.stringify(data)}::jsonb) AS value`,
    )
    const next = Next.nullable().parse(rows[0]?.value)
    if (!next) return
    if ('job' in next) {
      await enqueueStudy(tx, db.queue, next.job, wait)
      return
    }
    return next
  })
}
export async function maintain(db: Database) {
  await db.process(async (tx) => {
    const { rows } = await tx.execute(sql`SELECT jobs.study_maintenance() AS value`)
    for (const job of StudyJob.array().parse(rows[0]?.value)) await enqueueStudy(tx, db.queue, job)
  })
}
export async function notices(tx: Tx) {
  const { rows } = await tx.execute(sql`SELECT jobs.study_alerts() AS value`)
  return z
    .array(
      z.object({
        id: z.uuid(),
        reason: z.enum(['gateway_off', 'unknown_receipt']),
        day: z.string(),
        operator: z.string().nullable(),
      }),
    )
    .parse(rows[0]?.value)
}
