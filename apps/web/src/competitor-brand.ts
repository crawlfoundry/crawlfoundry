import type { Competitor } from '@crawlfoundry/contracts/documents'

// What the name field shows: the own entry, even an emptied one, then the saved
// name of this very domain, then the name the product knows.
export function brandField(
  typed: string | undefined,
  saved: Pick<Competitor, 'domain' | 'brand'> | undefined,
  domain: string | undefined,
  known: string | null | undefined,
) {
  if (typed !== undefined) return typed
  return (saved && saved.domain === domain ? saved.brand : undefined) ?? known ?? ''
}

export function competitorBody(
  domain: string,
  brand: string,
  market: Competitor['market'],
  note: string,
  // Other spellings stay as they are while the name does.
  before?: Pick<Competitor, 'domain' | 'brand' | 'names'>,
): Competitor {
  const name = brand.trim()
  return {
    kind: 'competitor',
    domain,
    ...(name ? { brand: name } : {}),
    ...(before?.names && before.domain === domain && before.brand === name && { names: before.names }),
    market,
    note: note.trim() || null,
  }
}
