import { importLimit } from '@crawlfoundry/contracts/keywords'

// Rule-based topic groups for research results. Runs in the browser without a model or purchase.
// Membership depends only on the phrases, never on their order, so the same input yields the same groups.

const stopwords = new Set(
  // German
  (
    'aber als am an auch auf aus bei beim bin bis bzw da damit dann das dass dem den der des die dies diese ' +
    'dieser dieses du durch ein eine einem einen einer eines er es für gegen hat haben ich ihr im in ins ist ' +
    'ja kann kein keine mit nach nicht noch nur ob oder ohne sich sie sind so über um und uns unter vom von ' +
    'vor was wann warum wer wie wieso wo zu zum zur zwischen ' +
    // English
    'a about an and are as at be by can do does for from how i if in into is it its me my near no not of on ' +
    'or our the to vs what when where which who why will with without you your'
  ).split(' '),
)
const suffixes = ['ungen', 'ung', 'ing', 'en', 'er', 'es', 'ed', 'e', 'n', 's']
// Imports accept at most this many entries at once.
export const groupLimit = importLimit

export type Group<T> = { name: string | null; rows: T[]; volume: number | null }

export function stem(word: string) {
  for (const suffix of suffixes)
    if (word.endsWith(suffix) && word.length - suffix.length >= 3) return word.slice(0, -suffix.length)
  return word
}

export function words(phrase: string) {
  return phrase
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 1 && !stopwords.has(word))
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

export function topicGroups<T extends { phrase: string; volume?: number | null }>(
  rows: T[],
): Group<T>[] {
  const terms = rows.map((row) => {
    const forms = new Map<string, string>()
    for (const word of words(row.phrase)) if (!forms.has(stem(word))) forms.set(stem(word), word)
    return forms
  })
  const counts = new Map<string, number>()
  for (const forms of terms) for (const key of forms.keys()) counts.set(key, (counts.get(key) ?? 0) + 1)
  // A stem in more than half of the rows is the shared head term and does not separate topics.
  const keys = [...counts]
    .filter(([, count]) => count >= 2 && (rows.length < 3 || count * 2 <= rows.length))
    .sort(([a, x], [b, y]) => y - x || compare(a, b))
    .map(([key]) => key)
  const taken = new Set<number>()
  const groups: Group<T>[] = []
  for (const key of keys) {
    const members = terms.flatMap((forms, index) => (!taken.has(index) && forms.has(key) ? [index] : []))
    if (members.length < 2) continue
    for (const index of members) taken.add(index)
    groups.push(group(name(members.map((index) => terms[index]!.get(key)!)), members, rows))
  }
  groups.sort((a, b) => b.rows.length - a.rows.length || compare(a.name ?? '', b.name ?? ''))
  const rest = rows.flatMap((_, index) => (taken.has(index) ? [] : [index]))
  if (rest.length) groups.push(group(null, rest, rows))
  return groups
}

function name(forms: string[]) {
  const counts = new Map<string, number>()
  for (const form of forms) counts.set(form, (counts.get(form) ?? 0) + 1)
  return [...counts].sort(([a, x], [b, y]) => y - x || compare(a, b))[0]![0]
}

function group<T extends { volume?: number | null }>(
  name: string | null,
  members: number[],
  rows: T[],
): Group<T> {
  const items = members.map((index) => rows[index]!)
  const known = items.flatMap((row) => (typeof row.volume === 'number' ? [row.volume] : []))
  return {
    name,
    rows: items,
    volume: known.length ? known.reduce((sum, value) => sum + value, 0) : null,
  }
}
