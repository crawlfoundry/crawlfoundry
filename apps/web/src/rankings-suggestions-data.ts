import { normalize, Phrase } from '@crawlfoundry/contracts/keywords'
import type { ProfileEntity } from '@crawlfoundry/contracts/domain-profile'
import { keywordEntity } from './domain-view-data.ts'

export type Suggestion = {
  key: string
  phrase: string
  position: number
  traffic: number | null
  tracked: boolean
}
// Several sources can report one keyword. The entry with the most traffic counts.
export function suggestionsOf(entities: ProfileEntity[]): Omit<Suggestion, 'tracked'>[] {
  const best = new Map<string, Omit<Suggestion, 'tracked'>>()
  for (const entity of entities) {
    const row = keywordEntity(entity)
    const phrase = Phrase.safeParse(row?.phrase)
    if (!row || !phrase.success) continue
    const key = normalize(phrase.data)
    const traffic = row.traffic ?? null
    const known = best.get(key)
    if (known && (known.traffic ?? -1) >= (traffic ?? -1)) continue
    best.set(key, { key, phrase: phrase.data, position: row.position, traffic })
  }
  return [...best.values()].sort((a, b) => (b.traffic ?? -1) - (a.traffic ?? -1))
}
