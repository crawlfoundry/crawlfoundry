import type { Funds } from '@crawlfoundry/contracts/funds'

// The limits of the organization, told apart from those of a website or a client.
export type Limit = Funds['limits'][number]
export function limits({ limits, customerLimits = [] }: Funds) {
  const money = (period: Limit['period']) =>
    limits.find(
      (limit) =>
        !('customer' in limit) && !limit.domain && limit.unit === 'cents' && limit.period === period,
    )
  const [monthly, daily] = [money('monthly'), money('daily')]
  const parallel = limits.filter((limit) => limit.period === 'parallel')
  const others: (Limit & { customer?: string; name?: string })[] = [
    ...limits.filter((limit) => limit !== monthly && limit !== daily && !parallel.includes(limit)),
    ...customerLimits.map((limit) => ({ ...limit, domain: null })),
  ]
  return { monthly, daily, parallel, others }
}
