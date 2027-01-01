import { z } from 'zod'
import { Results } from '@crawlfoundry/contracts/keywords'
import { contentComparison as records, type Database } from '@crawlfoundry/database'
import { ComparisonReason, type ComparisonJob } from '@crawlfoundry/contracts/content-comparison'
import { ComparisonPlan, ComparisonRequest } from './comparison-plan.ts'
import type { ComparisonOrders, ComparisonText } from './content-comparison-jobs.ts'
import { digest } from './digest.ts'
import { textCharge } from './model-texts.ts'

const receipt = z.union([
  z.strictObject({ state: z.literal('waiting') }),
  z.strictObject({ state: z.enum(['failed', 'unknown']), reason: ComparisonReason }),
  z.strictObject({ state: z.literal('ready'), sourceId: z.uuid(), sourceVersion: z.null() }),
])
const ending = z.enum(['failed', 'ready', 'unknown'])
const summary = z.strictObject({
  ref: z.uuid(),
  plan: ComparisonPlan,
  ended: ending.nullable(),
  count: z.int().min(0).max(6),
  delivered: z.int().min(0).max(6),
  billableUsd: z.string(),
  knownUsd: z.string(),
  usd: z.string().nullable(),
  // Of a call that brought nothing.
  reason: ComparisonReason.nullable(),
})
const reply = z
  .union([z.literal(false), z.string(), z.strictObject({ pending: z.literal(true) })])
  .nullable()
type Summary = z.infer<typeof summary>

async function settle(db: Database, row: Summary, job?: ComparisonJob) {
  const { ref, plan, usd, ended } = row
  if (ended) return ended
  const cost =
    'planId' in plan || plan.connect
      ? null
      : textCharge(plan.way === 'wallet' ? 'cloud' : 'selfhost', plan.rate, usd ?? row.knownUsd, plan)
  // Keep the full supplier receipt. Round the wallet charge once over valid replies only.
  if (cost && plan.way === 'wallet' && row.billableUsd !== row.knownUsd) {
    const billable = textCharge('cloud', plan.rate, row.billableUsd, plan)
    if (!billable) throw new Error('Invalid comparison subtotal')
    cost.chargedCents = billable.chargedCents
  }
  const state = await db.process((tx) =>
    records.exchange(tx, 'finish', { ref, summary: row, cost, job }),
  )
  return ending.nullable().parse(state) ?? 'unknown'
}

export function comparisonOrders(db: Database): ComparisonOrders {
  return {
    async receipt(job, { operationId, orderRef: ref }, signal) {
      signal.throwIfAborted()
      const result = await db.process((tx) => records.exchange(tx, 'receipt', { job, operationId, ref }))
      return receipt.nullable().parse(result) ?? { state: 'waiting' }
    },
    overview(_job, part, signal) {
      signal.throwIfAborted()
      return Promise.resolve(Results.safeParse(part.measurement?.value).data?.overview ?? null)
    },
    async text(job, { operationId, orderRef: ref }, signal): Promise<ComparisonText | null> {
      const key = { job, operationId, ref }
      const read = async () =>
        summary.nullable().parse(await db.process((tx) => records.exchange(tx, 'read', key)))
      let refused: ComparisonReason | null = null
      const initial = await read()
      if (!initial) return null
      const { plan } = initial
      const model = 'planId' in plan ? plan.model : plan.price.model
      const prepare = (call: number, build: Parameters<ComparisonText['read']>[1]) => {
        const request = ComparisonRequest.parse(build(model))
        const hash = digest(JSON.stringify([ref, call, request]))
        return { ...key, call, hash, request }
      }
      return {
        model,
        storage: 'planId' in plan ? 'abuse' : (plan.price.route?.storage ?? 'none'),
        async read(call, build) {
          signal.throwIfAborted()
          const { hash } = prepare(call, build)
          const value = reply.parse(
            await db.process((tx) => records.exchange(tx, 'read', { ...key, call, hash })),
          )
          return value === false ? undefined : value
        },
        async send(call, build, permit) {
          const value = prepare(call, build)
          if (signal.aborted || !(await permit())) return
          await db.process((tx) => records.exchange(tx, 'queue', { ...value, at: Date.now() }))
        },
        async settle() {
          const row = await read()
          refused = row?.reason ?? null
          return row ? settle(db, row, job) : 'unknown'
        },
        refusal: () => Promise.resolve(refused),
      }
    },
    async maintain(database) {
      const pending = await database.process((tx) => records.exchange(tx, 'cleanup', {}))
      for (const row of summary.array().parse(pending)) await settle(database, row)
    },
  }
}
