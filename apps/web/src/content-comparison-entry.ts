import { comparisonLimits } from '@crawlfoundry/contracts/content-comparison'
import { comparisonWish, searchText, type Wish } from './content-comparison-data.ts'
import { usePage } from './context.ts'
import { useDraftKey } from './knowledge-source.ts'
import { areaOpen } from './site-areas.ts'

// The way into the comparison from a page, a question or a search. Nothing is bought on the way:
// the search stands in the field and its price below it. Undefined where nobody may start one.
export function useComparisonEntry() {
  const { site, openSite } = usePage()
  const key = useDraftKey()
  if (!site.canStart || !areaOpen(site, '/content') || !site.modules?.includes('keywords'))
    return undefined
  return (wish: Wish) => {
    // A watched question may be longer than a search.
    const phrase = searchText(wish.phrase).slice(0, comparisonLimits.phrase).trim()
    comparisonWish.put(key, { ...wish, phrase })
    openSite(site, '/content', { coView: 'comparisons' })
  }
}
