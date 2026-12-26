import { z } from 'zod'
import { WorkspaceId } from './access.ts'
import { Market, normalize, Phrase } from './keywords.ts'
import { MarketDomain } from './market-domain.ts'

// Keywords the website already ranks for, from its saved domain profile. Reading them buys nothing.
export const suggestionLimit = 200
export const SuggestionQuery = z.strictObject({
  // Device and place variants of one country and language. A keyword counts as
  // observed when all of them are.
  markets: z.array(Market).min(1).max(4),
  limit: z.int().min(1).max(suggestionLimit).default(suggestionLimit),
})
export type SuggestionQuery = z.infer<typeof SuggestionQuery>
export const Suggestion = z.strictObject({
  key: Phrase,
  phrase: Phrase,
  position: z.int().min(1).max(100),
  traffic: z.number().min(0).nullable(),
  tracked: z.boolean(),
})
export type Suggestion = z.infer<typeof Suggestion>
export const RankingSuggestions = z.strictObject({
  workspaceId: WorkspaceId,
  domain: MarketDomain,
  // The newest day a source saw one of them. Null without a saved list.
  asOf: z.iso.date().nullable(),
  // Not yet observed ones first, then the most traffic.
  items: z.array(Suggestion).max(suggestionLimit),
})
export type RankingSuggestions = z.infer<typeof RankingSuggestions>

const Row = Suggestion.pick({ phrase: true, position: true }).extend({
  traffic: Suggestion.shape.traffic.optional(),
  url: z.string(),
})
// Several sources can report one keyword. The entry with the most traffic counts.
export function suggestionsOf(rows: { value: unknown }[]): Omit<Suggestion, 'tracked'>[] {
  const best = new Map<string, Omit<Suggestion, 'tracked'>>()
  for (const { value } of rows) {
    const row = Row.safeParse(value).data
    if (!row) continue
    const { phrase, position, traffic = null } = row
    const key = normalize(phrase)
    const known = best.get(key)
    if (known && (known.traffic ?? -1) >= (traffic ?? -1)) continue
    best.set(key, { key, phrase, position, traffic })
  }
  return [...best.values()].sort((a, b) => (b.traffic ?? -1) - (a.traffic ?? -1))
}
