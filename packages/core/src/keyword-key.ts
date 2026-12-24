import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { QuoteRequest } from '@crawlfoundry/contracts/keyword-orders'
import { Market, type Keyword, normalize } from '@crawlfoundry/contracts/keywords'
import { locationCodes } from './providers/dataforseo-products.ts'
import { digest } from './digest.ts'

// The overview endpoint has no device option. Ranking and SERP jobs submit
// the same device-specific search, even after deleting and re-importing a row.
export function purchaseKey(
  site: WorkspaceId,
  kind: QuoteRequest['kind'],
  term: Pick<Keyword, 'engine' | 'market' | 'language' | 'device' | 'location' | 'phrase'>,
) {
  return digest(
    JSON.stringify([
      site,
      term.engine,
      term.market,
      term.language,
      kind === 'metrics' ? null : term.device,
      normalize(term.phrase),
      // Local searches are separate purchases. National keys stay unchanged.
      ...(kind !== 'metrics' && term.location !== null ? [term.location.toLowerCase()] : []),
    ]),
  )
}

// Supplier overviews can echo literal or escaped percent and plus signs.
export function metricKeys(
  site: WorkspaceId,
  data: { location_code?: number | undefined; language_code: string },
  keywords: string[],
) {
  const market = Object.entries(locationCodes).find(([, code]) => code === data.location_code)?.[0]
  const target = Market.parse({
    market,
    language: data.language_code,
    location: null,
    engine: 'google',
    device: 'desktop',
  })

  const keys = (phrases: string[]) =>
    phrases.map((phrase) => purchaseKey(site, 'metrics', { ...target, phrase }))
  if (!keywords.some((phrase) => /%2[B5]/.test(phrase))) return [keys(keywords)]
  return [
    keys(keywords),
    keys(keywords.map((phrase) => phrase.replaceAll('%2B', '+').replaceAll('%25', '%'))),
  ]
}
