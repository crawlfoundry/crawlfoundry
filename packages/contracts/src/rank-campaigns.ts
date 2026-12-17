import { z } from 'zod'
import { Cents } from './access.ts'
import type { ConfirmOrder } from './keyword-orders.ts'

// Cadence and total consent of a bounded series of paid checks. Area schedules and market
// series use them. Rankings run on shared schedules (automation.ts) since automation_end.sql.
// USD is an exact decimal.
export const Cadence = z.enum(['daily', 'weekly', 'monthly'])
export type Cadence = z.infer<typeof Cadence>
const count = z.int().min(1).max(366)
export function campaignBudget(terms: Pick<ConfirmOrder, 'maximumCents' | 'externalUsd'>, runs: number) {
  count.parse(runs)
  const amount = terms.externalUsd
  let totalExternalUsd: string | null = null
  if (amount !== null) {
    const [whole, fraction = ''] = amount.split('.')
    const digits = (BigInt(whole + fraction) * BigInt(runs))
      .toString()
      .padStart(fraction.length + 1, '0')
    const boundary = digits.length - fraction.length
    const remainder = digits.slice(boundary).replace(/0+$/, '')
    totalExternalUsd = digits.slice(0, boundary) + (remainder ? '.' + remainder : '')
  }
  return { maximumRuns: runs, totalCents: Cents.parse(runs * terms.maximumCents), totalExternalUsd }
}
