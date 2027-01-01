import { sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  StudyHead,
  StudyPage,
  StudyReason,
  StudyScope,
  StudySource,
} from '@crawlfoundry/contracts/competitor-study'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'

const Ref = z.object({
  id: z.uuid(),
  site: z.uuid(),
  at: z.number(),
  day: z.iso.date(),
  list: z.uuid(),
  page: z.number(),
  whole: z.boolean(),
  total: z.number().nullable(),
  kind: StudySource.shape.kind,
  part: z.string(),
  side: z.enum(['own', 'rival']),
})
export type Ref = z.infer<typeof Ref>
export const Selection = z.object({
  docs: z.array(Ref),
  ranks: z
    .array(
      z.object({
        id: z.uuid(),
        profile: z.string(),
        day: z.number(),
        at: z.number(),
        prior: z.tuple([z.number(), z.number()]).optional(),
      }),
    )
    .max(5000),
  features: z.array(z.enum(['knowledge', 'content', 'backlinks'])),
  audit: z.uuid().nullable(),
  planned: z.int().min(0).max(200),
  complete: z.boolean(),
  series: z.string(),
  day: z.iso.date(),
  channel: z.string(),
  truncated: z.boolean(),
})
export type Selection = z.infer<typeof Selection>
const Hits = z.array(z.object({ phrase: z.string(), url: z.string(), position: z.number() }))
export const Inputs = z.object({
  scope: StudyScope,
  own: z.string(),
  automatic: z.boolean(),
  maps: z.boolean(),
  deadline: z.number(),
  createdAt: z.number(),
  reason: StudyReason.nullable(),
  refs: Selection,
  previous: StudyPage.array(),
  previousId: z.uuid().nullable(),
  docs: z.array(z.object({ id: z.uuid(), kind: z.string(), body: z.unknown() })),
  hits: Hits,
  priorHits: Hits,
  ownPages: z.array(
    z.object({
      path: z.string(),
      title: z.string().nullable(),
      incoming: z.number().nullable(),
      words: z.unknown(),
      images: z.unknown(),
      links: z.unknown(),
    }),
  ),
  offers: z.string().array(),
})
export type Inputs = z.infer<typeof Inputs>

export async function inventory(tx: Tx, s: Scope, scope: StudyScope) {
  const { rows } = await tx.execute(sql`SELECT jobs.study_inventory(${s.site}) AS info,
 jobs.study_read(${s.site},'reuse',${JSON.stringify(scope)}::jsonb) AS reuse`)
  return z
    .object({
      info: z.object({ audit: z.uuid().nullable(), knowledge: z.boolean(), channel: z.string() }),
      reuse: z.object({ keys: z.string().array(), active: StudyHead.nullable() }),
    })
    .parse(rows[0])
}
