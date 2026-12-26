import { z } from 'zod'
import { KeywordId } from '@crawlfoundry/contracts/keywords'
import { dataSuppliers, keywordDiscovery, type Tx } from '@crawlfoundry/database'
import { decimal, scale, units } from './amount.ts'
import { ceilingCents } from './pricing.ts'
import type { SecondMetrics } from './providers/keyword-supplies.ts'
import type { SeRankingAnswer } from './providers/seranking.ts'

// What this many credits of the second supplier cost, rounded up to a cent.
export const euroCents = (credits: number, eurPer1000Units: string) =>
  ceilingCents(decimal(units(eurPer1000Units) * BigInt(credits), scale * 1000n))

// The stored plan of a purchase from the second supplier. SQL reads targets, after, maximumUnits
// and binding of it (data_suppliers.sql).
const Target = z.strictObject({ id: KeywordId, phrase: z.string(), key: z.string(), source: z.string() })
export type SupplierTarget = z.infer<typeof Target>
const Request = z.strictObject({ source: z.string().regex(/^[a-z]{2}$/) })
const Balance = z.object({ balance: z.object({ step: z.int(), before: z.number() }) })
export const SupplierTargets = z.object({ targets: z.array(Target) })
export const SupplierMetricsPlan = SupplierTargets.extend({
  binding: dataSuppliers.Binding,
  requests: z.array(Request).min(1),
  // Orders of the first supplier that come first. Only what they leave open is asked for.
  after: z.array(z.uuid()),
  maximumUnits: z.int().positive(),
}).transform((plan) => ({
  ...plan,
  // What a request asks for. wanted null: everything.
  asked: ({ source }: z.infer<typeof Request>, wanted: ReadonlySet<string> | null): SecondMetrics => ({
    source,
    targets: plan.targets
      .filter((t) => t.source === source && (!wanted || wanted.has(t.id)))
      .map(({ id, phrase }) => ({ id, phrase })),
  }),
}))
// The balance before the request of a step.
export function balanceBefore(progress: unknown, step: number) {
  const found = Balance.safeParse(progress).data?.balance
  return found?.step === step ? found.before : undefined
}

// The common runner knows no website that is too large. The purchase keeps it beside its reason.
export async function noteTooLarge(
  work: (run: (tx: Tx) => Promise<unknown>) => Promise<unknown>,
  task: keywordDiscovery.Claimed,
  lease: string,
  delivered: number,
  answer: SeRankingAnswer,
) {
  if (answer.state === 'lost' && answer.tooLarge)
    await work((tx) => keywordDiscovery.beat(tx, task.id, lease, { tooLarge: true }, delivered)).catch(
      () => false,
    )
  return answer
}
