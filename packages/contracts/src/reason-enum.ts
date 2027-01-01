import { z } from 'zod'

// Who acts on a stored failure reason of a run or purchase. transient: the
// supplier or network is not ready, retry later. operator: supplier account,
// balance, rates or tariff of the installation. user: input, approval or
// budget of the person. site: the website itself. internal: a defect.
// A reason enum is derived from its family map, so the values exist once.
// Zod reads the keys, workers and pages read the family, and a database test
// compares every SQL check list with the keys (tests/db/operator-notice.test.ts).
export const FailureFamily = z.enum(['transient', 'operator', 'user', 'owner', 'site', 'internal'])
export type FailureFamily = z.infer<typeof FailureFamily>
export const modelPriceFamily = { model_price: 'user' } as const

export function reasonEnum<const R extends string>(families: Readonly<Record<R, FailureFamily>>) {
  const values = Object.keys(families) as R[]
  const [first, ...rest] = values
  if (first === undefined) throw new Error('A reason enum needs a value')
  return z.enum([first, ...rest])
}
export const ModelTextReason = reasonEnum(modelPriceFamily)
