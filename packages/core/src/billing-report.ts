import {
  BillingReport,
  type BillingRequest,
  type MonthlyUsage,
} from '@crawlfoundry/contracts/billing-report'
import { Fault } from './access.ts'

// The stored decimal price and exchange rate each have up to 18 places.
// Apply markup before rounding the entire month to euro cents once.
export function billMonth(usage: MonthlyUsage, { month, markupBps }: BillingRequest) {
  let total = 0n
  for (const { costEur } of usage.lines) {
    if (costEur === null) continue
    const [whole, fraction = ''] = costEur.split('.')
    total += BigInt(whole + fraction.padEnd(36, '0'))
  }
  const divisor = 10n ** 38n
  const cents = (bps: number) => Number((total * BigInt(10000 + bps) + divisor - 1n) / divisor)
  const report = BillingReport.safeParse({
    ...usage,
    month,
    markupBps,
    baseCents: cents(0),
    totalCents: cents(markupBps),
  })
  if (!report.success) throw new Fault('limit_reached')
  return report.data
}
