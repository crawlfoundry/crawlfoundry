import type { MissingReason } from '@crawlfoundry/contracts/agent/common'
import {
  ScorePart,
  scoreWeights as weights,
  type PageScore,
  type ScoreBreakdown,
  type ScorePoint,
  type Unscored,
} from '@crawlfoundry/contracts/agent/content'
import { legalPath, linkable, minimumWords, words } from '@crawlfoundry/contracts/content-signals'
import type { ReadPage } from '@crawlfoundry/contracts/content-signals'
import { stem } from './content-facts.ts'
import { topical } from './content-terms.ts'

// The score of a page from 0 to 100. It is computed on every read from what the audits
// measured and what the reader may see of the search data. Nothing of it is stored.

export const scoreVersion = 1
// Usual readability index of texts for everybody. German words are longer.
const readable = { de: 50, en: 40 } as const
const freshDays = 180
const staleDays = 365
// A query below this says nothing about a page.
const queryImpressions = 10
const clamp = (value: number) => Math.round(Math.max(0, Math.min(100, value)))
const ratio = (value: number, target: number) => clamp((100 * value) / target)
export const days = 86_400_000

// Contact, cart and account pages do a job that has nothing to do with their text.
const servicePath =
  /\/(?:kontakt|contact(?:-us)?|warenkorb|einkaufswagen|cart|basket|kasse|checkout|(?:mein|my)-?(?:konto|account)|account|login|logout|anmelden|abmelden|register|registrieren|suche|search|merkliste|wunschliste|wishlist|danke|thank-you|sitemap)(?:\.\w+)?\/?$/i
export function unscored(page: ReadPage): Unscored | null {
  // Not read, so nothing is known about it.
  if (!page.facts) return null
  if (!linkable(page)) return 'not_indexable'
  if (legalPath.test(page.path)) return 'legal'
  if (servicePath.test(page.path) || page.facts?.structured?.types.includes('ContactPage'))
    return 'service'
  return tooShort(page.facts?.content?.words)
}
const tooShort = (count: number | null | undefined) =>
  count != null && count < minimumWords ? ('short' as const) : null

type Query = { name: string; impressions: number }
type Evidence = NonNullable<ScoreBreakdown['evidence']>
type Area = ScoreBreakdown['location']['area']
type Step = PageScore['steps'][number]
export type ScoreInput = {
  at: number
  unscored?: Unscored | null
  home?: boolean
  title: string | null
  queries: readonly Query[]
  searchReason?: MissingReason | undefined
  types: readonly string[]
  incoming: number | null
  // The last change an audit saw, and since when the text has been as it is.
  changedAt: number | null
  since: number | null
  headings: number
  // Null: this audit counted no words.
  words: number | null
  subheadings: number
  // Null for an audit that did not read the text.
  text: {
    language: 'de' | 'en' | null
    lix: number | null
    claims: number
    cited: number
    // Frequent words of the page, separated by spaces.
    terms: string
  } | null
  // The places in the text, only while the profile is kept.
  places?: { hardest: number | null; firstUncited: number | null } | null | undefined
}

function intentOf(query: string) {
  if (/\b(?:kostet|kosten|preise?|costs?|prices?)\b/iu.test(query)) return null
  if (/\b(?:kaufen|bestellen|shop|buy|order)\b/iu.test(query)) return 'offer'
  if (/\b(?:wie|was|warum|wann|anleitung|ratgeber|tipps|how|what|why|when|guide|tips)\b/iu.test(query))
    return 'guide'
  return null
}
// "rosen" stands in "Rosenpflege", and "rosenpflege" is covered by "Rosen" and "pflegen".
const covers = (known: readonly string[], word: string) =>
  known.some(
    (other) =>
      other.startsWith(word) ||
      other.endsWith(word) ||
      (other.length >= 4 &&
        word.startsWith(other) &&
        known.some((end) => end.length >= 4 && end !== other && word.endsWith(end))),
  )

// Scripts without spaces have no single words to compare.
const separated = (word: string) =>
  !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u.test(
    word,
  )

type Finding = { lost: number; action: Step['action']; evidence: Evidence; number?: number | null }
// The findings of a part name every point it loses.
type Measured = { value: number; evidence: Evidence; number?: number | null; findings: Finding[] }
const proof = (
  observed: number,
  target: number,
  query: string | null = null,
  terms: string[] = [],
): Evidence => ({ observed, target, query, terms })
const single = (
  value: number,
  action: Step['action'],
  evidence: Evidence,
  number: number | null = null,
): Measured => ({ value, evidence, number, findings: [{ lost: 100 - value, action, evidence, number }] })

function queryTerms(queries: readonly Query[]) {
  const terms = new Map<string, string>()
  for (const { name } of queries)
    for (const word of words(name))
      if (/^\p{L}{4,60}$/u.test(word) && topical(word) && separated(word)) terms.set(stem(word), word)
  return terms
}
const knownWords = (title: string | null, terms: string) => [
  ...new Set(words((title ?? '') + ' ' + terms).map(stem)),
]
const missingWords = (known: string[], terms: Map<string, string>) =>
  [...terms].flatMap(([key, word]) => (covers(known, key) ? [] : [word]))

export function queryCoverage(
  title: string | null,
  text: ScoreInput['text'],
  queries: readonly Query[],
): PageScore['coverage'] {
  if (!text) return {}
  const known = knownWords(title, text.terms)
  return Object.fromEntries(
    queries.flatMap((query) => {
      const terms = queryTerms([query])
      return terms.size ? [[query.name, missingWords(known, terms)] as const] : []
    }),
  )
}

// Words of the most important queries in the title and among the frequent words of the page.
function topics({ title, text }: ScoreInput, queries: readonly Query[]) {
  const terms = queryTerms(queries)
  if (!text || !terms.size) return null
  const missing = missingWords(knownWords(title, text.terms), terms)
  const covered = terms.size - missing.length
  const example = queries.find(({ name }) => words(name).some((word) => missing.includes(word)))
  const evidence = proof(covered, terms.size, (example ?? queries[0])?.name, missing.slice(0, 20))
  return single(ratio(covered, terms.size), 'cover_terms', evidence)
}

// The share of impressions whose query asks for this kind of page.
function intent({ types }: ScoreInput, queries: readonly Query[]) {
  const offer = types.some((type) => ['Product', 'ProductGroup', 'Service'].includes(type))
  // Questions with answers stand on offers as often as on guides.
  const guide = types.some((type) => ['Article', 'BlogPosting', 'NewsArticle', 'HowTo'].includes(type))
  if (offer === guide) return null
  const kind = offer ? 'offer' : 'guide'
  const asked = queries.filter(({ name }) => intentOf(name))
  const impressions = (rows: readonly Query[]) => rows.reduce((sum, row) => sum + row.impressions, 0)
  const total = impressions(asked)
  // A few clear queries say nothing about a page that is mostly found by others.
  if (!total || total * 2 < impressions(queries)) return null
  const fitting = impressions(asked.filter(({ name }) => intentOf(name) === kind))
  const other = asked.find(({ name }) => intentOf(name) !== kind)
  const evidence = proof(fitting, total, (other ?? asked[0])?.name, [...types])
  return single(ratio(fitting, total), 'match_intent', evidence)
}

// Half for exactly one main heading, half for a subheading per 300 words.
function structure({ headings, words: count, subheadings }: ScoreInput): Measured | null {
  if (count === null) return null
  const wanted = Math.floor(count / 300)
  const half = Math.round((wanted ? ratio(subheadings, wanted) : 100) / 2)
  const main = headings === 1 ? 50 : 0
  const first = {
    lost: 50 - main,
    action: 'fix_headings',
    evidence: proof(headings, 1),
    number: 1,
  } as const
  const below = {
    lost: 50 - half,
    action: 'add_subheadings',
    evidence: proof(subheadings, wanted),
  } as const
  const { evidence, number } = { number: null, ...(main ? below : first) }
  return { value: main + half, evidence, number, findings: [first, below] }
}

function readability({ text, places }: ScoreInput) {
  const target = text?.language && readable[text.language]
  if (!target || text.lix === null) return null
  const value = clamp(100 - (text.lix - target) * 3)
  return single(value, 'simplify', proof(text.lix, target), places?.hardest)
}

// Without a seen change the text is at least as old as its first audit. That says something
// only once it is old enough.
function freshness({ at, changedAt, since }: ScoreInput) {
  const from = changedAt ?? since
  if (from === null || from > at) return null
  const age = Math.floor((at - from) / days)
  if (changedAt === null && age < freshDays) return null
  return single(clamp(100 - ((age - freshDays) * 100) / staleDays), 'update', {
    ...proof(age, freshDays),
    ...(changedAt === null && { atLeast: true as const }),
  })
}
// Every page links to the home page through its logo.
const links = ({ incoming, home }: ScoreInput) =>
  incoming === null || home ? null : single(ratio(incoming, 3), 'link_page', proof(incoming, 3))
const sources = ({ text, places }: ScoreInput) =>
  text?.claims
    ? single(
        ratio(text.cited, text.claims),
        'cite',
        proof(text.cited, text.claims),
        places?.firstUncited,
      )
    : null

const areas = {
  topics: 'page',
  intent: 'page',
  structure: 'outline',
  readability: 'paragraph',
  freshness: 'page',
  links: 'links',
  sources: 'paragraph',
} as const satisfies Record<ScorePart, Area>

export function scoreContent(input: ScoreInput) {
  const excluded = input.unscored ?? tooShort(input.words)
  const queries = input.queries.filter(({ impressions }) => impressions >= queryImpressions)
  const search = input.searchReason ?? 'not_measured'
  const found: Record<ScorePart, [Measured | null, MissingReason]> = {
    topics: [topics(input, queries), search],
    intent: [intent(input, queries), search],
    structure: [structure(input), 'not_measured'],
    readability: [readability(input), 'not_measured'],
    freshness: [freshness(input), 'no_comparison'],
    links: [links(input), input.home ? 'left_out' : 'not_measured'],
    sources: [sources(input), input.text ? 'nothing_found' : 'not_measured'],
  }
  const steps: Step[] = []
  const parts = Object.entries(found).map(([name, [known, unknown]]): ScoreBreakdown => {
    const part = name as ScorePart
    const area = areas[part]
    const result = excluded ? null : known
    for (const { lost, action, evidence, number = null } of result?.findings ?? [])
      if (lost > 0) steps.push({ part, action, evidence, location: { area, number }, gain: lost })
    return {
      part,
      weight: weights[part],
      value: result?.value ?? null,
      location: { area, number: result?.number ?? null },
      evidence: result?.evidence ?? null,
      reason: result ? null : excluded ? 'left_out' : unknown,
    }
  })
  const measured = parts.reduce((sum, p) => sum + (p.value === null ? 0 : p.weight), 0)
  const earned = parts.reduce((sum, p) => sum + (p.value ?? 0) * p.weight, 0)
  const score = measured ? Math.round(earned / measured) : null
  const ranked = steps
    .map((step) => ({
      ...step,
      gain: Math.round((step.gain * weights[step.part] * 100) / measured) / 100,
    }))
    .sort((a, b) => b.gain - a.gain)
  return {
    version: scoreVersion,
    score,
    measured,
    provisional: measured < 60,
    unscored: excluded,
    next: ranked[0]?.action ?? null,
    reason: score !== null ? null : excluded ? ('left_out' as const) : ('not_measured' as const),
    parts,
    steps: ranked,
  }
}

export function scoreChange(current: ScorePoint, previous?: ScorePoint) {
  if (
    !previous ||
    previous.score === null ||
    current.score === null ||
    current.version !== previous.version ||
    ScorePart.options.some(
      (part) => (current.values[part] === null) !== (previous.values[part] === null),
    )
  )
    return { change: null, comparisonReason: 'no_comparison' as const }
  return { change: current.score - previous.score, comparisonReason: null }
}
