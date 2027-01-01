import type { z } from 'zod'
import type { DiscoveryLanguage, QuestionGroup } from '@crawlfoundry/contracts/keyword-discovery'
import { keywordDiscovery as store, type Tx } from '@crawlfoundry/database'
import { fold, questionOf, relatesToSeed, tokens } from './keyword-discovery-text.ts'
import { toCandidate, type Enriched } from './keyword-discovery-enrich.ts'

export function broaderSeed(subjects: unknown, run: Pick<store.RunRow, 'language' | 'seeds'>) {
  const subject =
    run.seeds.find((seed) => Array.isArray(subjects) && subjects[0] === seed) ?? run.seeds[0]
  if (!subject) return
  const words = subject.split(/[ -]+/).filter(Boolean)
  if (words.length < 2) return
  const significant = words.filter((word) => tokens(word, run.language).length)
  return significant.at(0) ?? words[0]
}

const articles = {
  de: /^(der|die|das|den|dem|des|ein|eine|einer|eines|einem|einen)$/,
  en: /^(a|an|the)$/,
  fr: /^(le|la|les|un|une|des|l)$/,
  es: /^(el|la|los|las|un|una|unos|unas)$/,
}

function signature(phrase: string, language: DiscoveryLanguage) {
  const key = fold(phrase)
  return (
    key
      .split(' ')
      .filter((word) => !articles[language].test(word) && !/^(19|20)\d{2}$/.test(word))
      .map((word) =>
        language === 'en' && word.length > 3 && !/(ss|us|is|does|has)$/.test(word)
          ? word.replace(/s$/, '')
          : word,
      )
      .join(' ') || key
  )
}

type Question = Enriched
const volume = (row: Question) => row.metrics?.volume ?? -1
const estimate = (row: Question) => row.aiRequests?.estimate ?? -1
const byKey = (a: Question, b: Question) => (a.key < b.key ? -1 : a.key === b.key ? 0 : 1)
const strongest = (a: Question, b: Question) =>
  volume(b) - volume(a) || estimate(b) - estimate(a) || byKey(a, b)

export function groupQuestions(rows: Question[], run: Pick<store.RunRow, 'language' | 'seeds'>) {
  const groups = { demand: 0, unknown: 0, low: 0, unrelated: 0 }
  const buckets = Map.groupBy(rows, (row) => signature(row.phrase, run.language))
  const entries = Array.from(buckets.values(), (members) => {
    members.sort(strongest)
    const head = members[0]!
    const searches = volume(head)
    const ai = Math.max(...members.map(estimate))
    const relevant = members.some(({ phrase }) =>
      run.seeds.some((seed) => relatesToSeed(phrase, seed, run.language)),
    )
    const demand = searches > 0 || ai > 0 || members.some((row) => row.citations?.length)
    const group: keyof typeof groups = !relevant
      ? 'unrelated'
      : demand
        ? 'demand'
        : searches < 0 && ai < 0
          ? 'unknown'
          : 'low'
    groups[group]++
    return { row: { ...head, group, variants: members.slice(1) }, searches, ai, rank: Infinity }
  })
  const order = { demand: 0, unknown: 1, low: 2, unrelated: 3 }
  for (const axis of ['searches', 'ai'] as const) {
    entries.sort((a, b) => b[axis] - a[axis] || byKey(a.row, b.row))
    entries.forEach((entry, i) => {
      if (entry[axis] > 0) entry.rank = Math.min(entry.rank, i)
    })
  }
  entries.sort(
    (a, b) => order[a.row.group] - order[b.row.group] || a.rank - b.rank || strongest(a.row, b.row),
  )
  return { groups, rows: entries.map(({ row }) => row) }
}

// Group the authorized matches of a single snapshot before taking either kind of page.
export async function discoveryPage(
  tx: Tx,
  site: string,
  run: store.RunRow,
  q: Parameters<typeof store.candidatePage>[3] & {
    questionGroups?: z.infer<typeof QuestionGroup>[] | undefined
  },
) {
  if (!q.groupedQuestions) {
    const page = await store.candidatePage(tx, site, run, q)
    return { ...page, rows: page.rows.map(toCandidate) }
  }
  const page = await store.candidatePage(tx, site, run, {
    ...q,
    pageSize: store.candidateLimit,
    offset: 0,
  })
  const found = groupQuestions(
    page.rows.map((row) => ({
      ...toCandidate(row),
      question: questionOf(row.phrase, run.language) ?? row.question,
    })),
    run,
  )
  const { questionGroups: wanted } = q
  const rows = wanted ? found.rows.filter((row) => wanted.includes(row.group)) : found.rows
  const offset = q.offset ?? (q.page - 1) * q.pageSize
  return {
    ...page,
    groups: found.groups,
    total: rows.length,
    rows: rows.slice(offset, offset + q.pageSize),
  }
}
