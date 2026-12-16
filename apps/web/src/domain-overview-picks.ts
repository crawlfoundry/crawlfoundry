import { importLimit, normalize } from '@crawlfoundry/contracts/keywords'

// One transfer carries at most this many distinct terms into the keyword dialog.
export const pickLimit = importLimit

// A selection belongs to one scope: workspace, access revision, saved data and market.
// Another scope starts empty, so terms never move into a different snapshot, market or site.
export type Picks = { scope: string; phrases: readonly string[] }

export function scopedPicks(picks: Picks, scope: string): readonly string[] {
  return picks.scope === scope ? picks.phrases : []
}

export function hasPick(phrases: readonly string[], phrase: string) {
  const key = normalize(phrase)
  return phrases.some((item) => normalize(item) === key)
}

// Terms that differ only in case or spacing count once. The limit never drops earlier choices.
export function togglePick(phrases: readonly string[], phrase: string, on: boolean): readonly string[] {
  const present = hasPick(phrases, phrase)
  if (on) return present || phrases.length >= pickLimit ? phrases : [...phrases, phrase]
  if (!present) return phrases
  const key = normalize(phrase)
  return phrases.filter((item) => normalize(item) !== key)
}

// Chosen terms that the current filter, search, group or page does not show.
export function hiddenPicks(phrases: readonly string[], visible: readonly string[]) {
  const shown = new Set(visible.map(normalize))
  return phrases.filter((item) => !shown.has(normalize(item))).length
}
