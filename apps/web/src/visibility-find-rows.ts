import type { CandidatePage, RunSummary } from '@crawlfoundry/contracts/keyword-discovery'
import { isQuestion, questionKey } from '@crawlfoundry/contracts/question-text'
import { trendChange } from '@crawlfoundry/contracts/research'
import type { Search } from './context.ts'

// Pure helpers of the questions a research found: what the list shows and in which order.
export type Question = CandidatePage['rows'][number]
export type Similar = NonNullable<Question['variants']>[number]
export type Groups = NonNullable<CandidatePage['groups']>
export type Group = keyof Groups
export type FindSort = NonNullable<Search['kfBy']>
// The order of the server. The first group with questions is the list, the others stand closed below.
export const groupOrder = ['demand', 'unknown', 'low', 'unrelated'] as const satisfies readonly Group[]
// More questions than this wait behind a click.
export const groupStep = 50

export type Line =
  | {
      kind: 'question'
      id: string
      row: Similar
      group: Group
      // Similar wordings below this question. Their figures are never added up.
      similar: number
      // Set on a similar question: the one it stands below.
      under?: string
    }
  | { kind: 'group'; id: string; group: Group; count: number; open: boolean }
  | { kind: 'more'; id: string; group: Group; left: number }

// Demand is the list. Without any figure yet the questions without numbers are.
export const mainGroup = (groups: Groups): Group | undefined =>
  groups.demand ? 'demand' : groups.unknown ? 'unknown' : undefined

// Both parts of the list that a purchase may still move. They are always complete, so their order
// and the price of the numbers are too.
export const leadingGroups: Group[] = ['demand', 'unknown']
// What to load beside the first page of the leading groups: their other pages, and every open group
// on its own.
export function morePages(groups: Groups, open: ReadonlySet<Group>, size: number) {
  const others = groupOrder.filter((group) => open.has(group) && !leadingGroups.includes(group))
  return [leadingGroups, ...others.map((group) => [group])].flatMap((questionGroups) => {
    const count = questionGroups.reduce((sum, group) => sum + groups[group], 0)
    const pages = Array.from({ length: Math.ceil(count / size) }, (_, i) => ({
      ...{ questionGroups, page: i + 1 },
    }))
    return questionGroups === leadingGroups ? pages.slice(1) : pages
  })
}

// Searches at Google, requests to ChatGPT and citations show demand on their own. They are never
// added up, and only a checked question without any of them has none.
export function demandOf(row: Pick<Similar, 'metrics' | 'aiRequests' | 'citations'>) {
  const volume = row.metrics?.volume ?? null
  if (volume) return 'searched'
  if (row.aiRequests?.estimate) return 'asked'
  if (row.citations?.length) return 'cited'
  return volume === null ? 'unknown' : 'low'
}

const figures = {
  volume: (row: Similar) => row.metrics?.volume ?? null,
  trend: (row: Similar) => trendChange(row.metrics?.trend ?? []),
  ai: (row: Similar) => row.aiRequests?.estimate ?? null,
}
// Unknown values come last in either direction.
export function sortQuestions(rows: readonly Question[], by: FindSort | undefined, locale: string) {
  if (!by) return [...rows]
  const down = by.startsWith('-') ? -1 : 1
  const field = by.replace('-', '')
  const figure = field === 'volume' || field === 'trend' || field === 'ai' ? figures[field] : undefined
  const words = new Intl.Collator(locale)
  return rows.toSorted((a, b) => {
    if (!figure) return down * words.compare(a.phrase, b.phrase)
    const [x, y] = [figure(a), figure(b)]
    if (x === null || y === null) return Number(x === null) - Number(y === null)
    return down * (x - y)
  })
}

export function linesOf({
  rows,
  groups,
  by,
  only,
  open,
  unfolded,
  shown,
  locale,
}: {
  rows: readonly Question[]
  groups: Groups
  by: FindSort | undefined
  // Leaves the groups at the end out.
  only: boolean
  open: ReadonlySet<Group>
  unfolded: ReadonlySet<string>
  // Questions of a group on show, if more than the first ones.
  shown: Partial<Record<Group, number>>
  locale: string
}): Line[] {
  const main = mainGroup(groups)
  return groupOrder.flatMap((group): Line[] => {
    const count = groups[group]
    if (!count || (only && group !== 'demand')) return []
    const visible = group === main || open.has(group)
    const head: Line[] =
      group === main ? [] : [{ kind: 'group', id: 'group:' + group, group, count, open: visible }]
    if (!visible) return head
    const all = sortQuestions(
      rows.filter((row) => row.group === group),
      by,
      locale,
    )
    const some = all.slice(0, shown[group] ?? groupStep)
    const left = count - some.length
    return [
      ...head,
      ...some.flatMap((row): Line[] => {
        const similar = row.variants ?? []
        const line = { kind: 'question', id: row.key, row, group, similar: similar.length } as const
        if (!unfolded.has(row.key)) return [line]
        return [
          line,
          ...similar.map((one): Line => ({
            ...{ kind: 'question', id: one.key, row: one, group, similar: 0 },
            under: row.key,
          })),
        ]
      }),
      ...(left > 0 && all.length > some.length
        ? [{ kind: 'more', id: 'more:' + group, group, left } as const]
        : []),
    ]
  })
}

// Every wording that was found, each with its own figures.
export const wordings = (rows: readonly Question[]): Similar[] =>
  rows.flatMap((row) => [row, ...(row.variants ?? [])])

// Questions nobody asked the supplier about yet, the leading ones first. What does not fit the topic
// is never paid for.
export function withoutNumbers(rows: readonly Question[]) {
  const wanted = rows.filter((row) => row.group === 'demand' || row.group === 'unknown')
  return [...wanted, ...wanted.flatMap((row) => row.variants ?? [])]
    .filter((row) => !row.metrics)
    .map((row) => row.key)
}

// The same question in the same market, whatever its spelling. The server compares the same way.
export const sameQuestion = (place: { market: string; language: string }, text: string) =>
  JSON.stringify([place.market, place.language, questionKey(text)])

// The seed a question came from names its topic.
export function topicOf({ seeds }: Pick<RunSummary, 'seeds'>, phrase: string) {
  const words = questionKey(phrase)
  const seed = seeds.find((one) => words.includes(questionKey(one))) ?? (seeds.length === 1 && seeds[0])
  return seed ? seed.slice(0, 80).trim() || undefined : undefined
}

// One word instead of several finds more. A whole question has no such word.
export function broaderTerm({ seeds, language }: Pick<RunSummary, 'seeds' | 'language'>) {
  const [seed] = seeds
  if (!seed || isQuestion(seed, language)) return undefined
  const words = seed.split(/[ -]+/).filter(Boolean)
  // Short words are articles and the like, unless they are an abbreviation.
  const telling = words.find(
    (word) => word.length > 3 || (word.length > 1 && word === word.toUpperCase()),
  )
  return words.length > 1 ? (telling ?? words[0]) : undefined
}
