import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import {
  LabBuy,
  LabProof,
  LabReason,
  LabStart,
  LabView,
  Reading,
  SubSearch,
} from '@crawlfoundry/contracts/answer-lab'
import { AgentModelPrice } from '@crawlfoundry/contracts/agent-model-catalog'
import { StorageError, type Tx } from './connection.ts'

const id = z.uuid()
const at = z.int().nonnegative()
const name = z.string().min(1).max(200)
export const LabDelivery = z.strictObject({
  v: z.literal(1),
  id,
  jobId: id,
  site: id,
  org: id,
  kind: z.enum(['prepare', 'answer', 'calibrate', 'recover']),
})
export type LabDelivery = z.infer<typeof LabDelivery>
export const LabLease = LabDelivery.extend({ generation: id, until: at, part: at.max(10) })
export type LabLease = z.infer<typeof LabLease>
export const LabPage = z.strictObject({
  key: z.string().min(1).max(1500),
  url: z.string().max(1500).nullable(),
  own: z.boolean(),
  text: z.string().max(150000).nullable(),
  version: name,
  at,
})
export type LabPage = z.infer<typeof LabPage>
export const LabBasis = z.strictObject({
  input: LabStart,
  pages: z.array(LabPage).max(10),
  searches: z.array(SubSearch).max(12),
  readings: z.array(Reading).max(2000),
  language: name,
  digest: name,
})
export type LabBasis = z.infer<typeof LabBasis>
export const LabPrepared = LabView.pick({
  found: true,
  fit: true,
  gaps: true,
  proof: true,
  skipped: true,
}).extend({ searches: LabView.shape.searches.optional() })
export type LabPrepared = z.infer<typeof LabPrepared>
const values = z.strictObject({ lab: at.max(25), bm25: at.max(25), length: at.max(25) })
export const LabScore = z
  .strictObject({
    answer: id,
    version: at,
    digest: name,
    k: at.min(1),
    m: at.min(2).max(10),
    hits: values,
    pairs: values,
  })
  .refine(
    (row) =>
      row.k < row.m &&
      Object.values(row.hits).every((n) => n <= row.k) &&
      Object.values(row.pairs).every((n) => n <= row.k * (row.m - row.k)),
  )
export type LabScore = z.infer<typeof LabScore>
export const LabCase = z.strictObject({
  answer: id,
  version: at,
  basis: LabBasis,
  cited: z.array(z.string().max(1500)).max(10),
})
export type LabCase = z.infer<typeof LabCase>
const amount = z.string().regex(/^[0-9]{1,10}([.][0-9]{1,18})?$/)
export const LabPlan = LabBuy.safeExtend({
  digest: name,
  model: name,
  // The confirmed price in full. A later catalog never changes an accepted order.
  price: AgentModelPrice,
  priceHash: name,
  channel: z.enum(['selfhost', 'connect', 'cloud']),
  maximumCents: at.max(2147483647),
  expiresAt: at,
  // Fixed EUR per USD of the direct invoice. Never use a later rate.
  rate: amount,
})
export type LabPlan = z.infer<typeof LabPlan>
export const LabReceipt = z.strictObject({
  operationId: id,
  usd: amount.nullable(),
  receiptId: name.nullable(),
  confirmedUnbilled: z.boolean(),
})
export type LabReceipt = z.infer<typeof LabReceipt>
export const LabWrite = z.strictObject({
  lease: LabLease,
  plan: LabPlan,
  operationId: id,
  question: z.string().min(1).max(400),
  searches: z.array(SubSearch).max(12),
  passages: z.array(LabProof).min(1).max(24),
})
export type LabWrite = z.infer<typeof LabWrite>
export const Skip = z.strictObject({ answer: id, reason: LabReason })
export const json = (v: unknown) => sql`${JSON.stringify(v)}::jsonb`
export async function value<T extends z.ZodType>(tx: Tx, schema: T, query: SQL) {
  const { rows } = await tx.execute(sql`SELECT ${query} AS value`)
  return schema.parse(rows[0]?.value)
}
export function required<T>(row: T | null): T {
  if (row === null) throw new StorageError('not_found')
  return row
}
