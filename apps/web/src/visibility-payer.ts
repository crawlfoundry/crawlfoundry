import type { VisibilityOffer } from '@crawlfoundry/contracts/visibility'
import type { Label } from './messages.ts'

// Who pays when it is not the balance of the organization: the operator at the provider,
// the balance at Crawl Foundry, or both in one purchase.
export function directPayer(
  lines: readonly Pick<VisibilityOffer, 'provider' | 'via'>[],
  own: Label = 'visOperatorPays',
): Label {
  const paid = lines.filter((line) => line.provider !== 'local')
  const linked = paid.filter((line) => line.via === 'connect').length
  return !linked ? own : linked === paid.length ? 'cnFromFoundry' : 'cnFromBoth'
}
