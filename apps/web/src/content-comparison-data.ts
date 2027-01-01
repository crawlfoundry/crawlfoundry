import {
  Assistant,
  comparisonLimits,
  placeStateOf,
  type Answer,
  type Cell,
  type ComparisonPart,
  type ComparisonState,
  type ComparisonView,
  type Draft,
  type Entries,
  type GooglePage,
  type PlaceState,
  type Result,
  type Source,
  type Topic,
} from '@crawlfoundry/contracts/content-comparison'
import type { PageKind } from '@crawlfoundry/contracts/agent/serp-benchmarks'
import type { Dashboard } from '@crawlfoundry/contracts/audit'
import type { VisibilitySchedulePage } from '@crawlfoundry/contracts/visibility-schedule'

// What a comparison says, counted from its stored sources. Nothing here is estimated: a page that
// could not be read is no page without an answer.
export type Step = 1 | 2 | 3 | 4
export const steps = [1, 2, 3, 4] as const satisfies readonly Step[]
export const google: Assistant = 'google_ai_overview'

const moving: readonly ComparisonState[] = ['queued', 'asking', 'reading', 'matching']
export const working = (state: ComparisonState) => moving.includes(state)

export type PageSource = Exclude<Source, { role: 'answer' }>
export type Level = Cell['level']

export const bareHost = (host: string) => host.toLowerCase().replace(/^www\./, '')
export const isPage = (source: Source): source is PageSource => source.role !== 'answer'
const ofDomain = (host: string, domain: string) => {
  const [a, b] = [bareHost(host), bareHost(domain)]
  return a === b || a.endsWith('.' + b)
}

// The places of the first page in their order. One page may have a place and be the own one.
export const placed = ({ sources }: Result) =>
  sources
    .filter(isPage)
    .filter((source) => source.place !== null && source.place <= comparisonLimits.results)
    .sort((a, b) => (a.place ?? 0) - (b.place ?? 0))

export const levelOf = (topic: Topic, source: string): Level =>
  topic.cells.find((cell) => cell.source === source)?.level ?? 'unread'
export const quoteOf = (topic: Topic, source: string) => {
  const cell = topic.cells.find((entry) => entry.source === source)
  return cell && 'quote' in cell ? cell.quote : undefined
}

// How many of the sources that were read answer one question.
export function count(topic: Topic, sources: readonly Pick<Source, 'id'>[]) {
  const levels = sources.map(({ id }) => levelOf(topic, id)).filter((level) => level !== 'unread')
  return { read: levels.length, answered: levels.filter((level) => level === 'answered').length }
}
export const answerSources = ({ sources }: Result) => sources.filter((source) => !isPage(source))

// Pages an assistant links to without a place on Google. Further own pages answer for nobody else.
export const citedPages = ({ sources }: Result, domain: string) =>
  sources
    .filter(isPage)
    .filter(({ place, role, host }) => place === null && role !== 'own' && !ofDomain(host, domain))

export function ranked(result: Result, domain: string) {
  const google = placed(result)
  const cited = citedPages(result, domain)
  const answers = answerSources(result)
  return result.topics
    .map((topic) => ({
      topic,
      ...count(topic, [...google, ...cited, ...answers]),
      google: count(topic, google),
      cited: count(topic, cited),
      answers: count(topic, answers),
    }))
    .sort((a, b) => b.answered - a.answered)
}

// ---------- What arrived ----------
// Without a statement of the server nothing is claimed about the results page.
export const googleOf = ({ google }: Result): GooglePage => google ?? { state: 'open', unknown: [] }
const gone = ['failed', 'unknown'] as const satisfies readonly ComparisonPart['state'][]
// The overview comes and goes with the results page. Google without results is an answer.
export const lostParts = (parts: readonly ComparisonPart[]) =>
  parts.filter(
    ({ state, provider, reason }) =>
      gone.some((one) => one === state) && provider !== google && reason !== 'no_results',
  )
// Without the results page and with one assistant at most nothing was compared with anything.
export function thin(result: Result) {
  const { state } = googleOf(result)
  const heard = result.answers.filter((one) => one.provider !== google && delivered(one)).length
  return (state === 'failed' || state === 'open') && heard < 2
}
export const partOf = ({ parts }: Pick<ComparisonView, 'parts'>, provider: Assistant) =>
  provider === google
    ? parts.find(({ kind }) => kind === 'serp')
    : parts.find((part) => part.kind === 'answer' && part.provider === provider)

// ---------- The own page ----------
export function ownSource({ own, sources }: Result) {
  if (!('url' in own)) return undefined
  return sources.find((source): source is PageSource => source.role === 'own' && source.url === own.url)
}
export type Standing = {
  open: Topic[]
  mentioned: Topic[]
  answered: Topic[]
  unread: Topic[]
}
export function standing(result: Result): Standing {
  const own = ownSource(result)
  const at = (level: Level) =>
    result.topics.filter((topic) => (own ? levelOf(topic, own.id) : 'unread') === level)
  return {
    open: at('absent'),
    mentioned: at('mentioned'),
    answered: at('answered'),
    unread: at('unread'),
  }
}
// Every other page with at least one quote, the best place first.
export function rivals(result: Result, domain: string) {
  return result.sources
    .filter(isPage)
    .filter(
      (source) =>
        source.role !== 'own' &&
        !ofDomain(source.host, domain) &&
        result.topics.some((topic) => quoteOf(topic, source.id)),
    )
    .sort((a, b) => (a.place ?? 99) - (b.place ?? 99))
}

// ---------- The assistants ----------
// The name counts as named only where the stored answer shows it: its text, a link or the place the
// measurement found it at.
export function names({ text, sources, mentionedAt }: Answer, result: Result, domain: string) {
  const linked = result.sources.some(
    (source) => isPage(source) && sources.includes(source.id) && ofDomain(source.host, domain),
  )
  return linked || mentionedAt !== null || !!text?.toLowerCase().includes(bareHost(domain))
}
export const delivered = (answer: Answer) =>
  !answer.noOverview && answer.text !== null && ['ready', 'stored'].includes(answer.state)

export type SourceRow = {
  host: string
  url: string
  place: number | null
  placeState: PlaceState
  own: boolean
  by: Assistant[]
  answered: number
  read: boolean
}
// Who answers the questions: the results and what the assistants link to, one row per website.
export function sourceRows(result: Result, domain: string, most = 8): SourceRow[] {
  const rows = new Map<string, SourceRow>()
  for (const source of result.sources) {
    if (!isPage(source)) continue
    const by = result.answers.flatMap(({ sources, provider }) =>
      sources.includes(source.id) ? [provider] : [],
    )
    // Further own pages are candidates of this website, not somebody who answers.
    if (source.place === null && !by.length) continue
    const host = bareHost(source.host)
    const answered = result.topics.filter((topic) => levelOf(topic, source.id) === 'answered').length
    const read = ['ready', 'stored'].includes(source.state)
    const known = rows.get(host)
    if (!known) {
      const { url, place } = source
      const placeState = source.placeState ?? placeStateOf(place, googleOf(result))
      rows.set(host, { host, url, place, placeState, own: ofDomain(host, domain), by, answered, read })
      continue
    }
    const first = (source.place ?? 99) < (known.place ?? 99)
    rows.set(host, {
      ...known,
      ...(first && { place: source.place, placeState: 'ranked' as const, url: source.url }),
      by: [...new Set([...known.by, ...by])],
      answered: Math.max(known.answered, answered),
      read: known.read || read,
    })
  }
  const all = [...rows.values()].sort(
    (a, b) => b.answered - a.answered || b.by.length - a.by.length || (a.place ?? 99) - (b.place ?? 99),
  )
  // The own website stays in sight, also behind the others.
  const shown = all.slice(0, most)
  const own = all.find((row) => row.own)
  return own && !shown.includes(own) ? [...shown.slice(0, most - 1), own] : shown
}

// ---------- What kind of pages stand there ----------
export type Kinds = { kind: PageKind | 'unread'; count: number }[]
export function kindsOf(result: Result): Kinds {
  const pages = placed(result)
  const counts = new Map<PageKind | 'unread', number>()
  for (const { kind } of pages) counts.set(kind ?? 'unread', (counts.get(kind ?? 'unread') ?? 0) + 1)
  return [...counts]
    .map(([kind, number]) => ({ kind, count: number }))
    .sort((a, b) => Number(a.kind === 'unread') - Number(b.kind === 'unread') || b.count - a.count)
}
export const unreadPages = (result: Result) => placed(result).filter(({ kind }) => !kind).length

// ---------- The draft ----------
export const gapsOf = (draft: Draft, entries: Entries) =>
  draft.parts.flatMap((part) => ('gap' in part && !entries[part.gap]?.trim() ? [part] : []))
export const draftText = (draft: Draft, entries: Entries) =>
  draft.parts
    .map((part) =>
      'text' in part
        ? part.text
        : 'fact' in part
          ? part.value
          : entries[part.gap]?.trim() || '[' + part.label + ']',
    )
    .join('')
// A text made here from the questions alone: for a page that does not exist yet, for a passage that
// only mentions a topic and for somebody without AI. What is missing stays marked.
export const outline = (
  rows: { question: string; said?: string | undefined; entry?: string }[],
  answer: string,
) =>
  rows
    .map(({ question, said, entry }) =>
      [question, said, entry?.trim() || '[' + answer + ']'].filter(Boolean).join('\n\n'),
    )
    .join('\n\n')

// The address of an own page as somebody types it: whole, without https or only its path.
// Null: this is no page of the website.
export function ownAddress(text: string, domain: string) {
  const plain = text.trim()
  if (!plain) return undefined
  const whole = /^https?:\/\//i.test(plain)
    ? plain
    : plain.split('/')[0]?.includes('.')
      ? 'https://' + plain
      : 'https://' + domain + '/' + plain.replace(/^\/+/, '')
  const url = URL.parse(whole)
  return url && ofDomain(url.hostname, domain) ? url.href : null
}

// ---------- What is asked ----------
type Offers = VisibilitySchedulePage['offers']
// Google comes with the result page. Two more are chosen in advance as long as they are offered.
export function offeredAssistants(offers: Offers | undefined) {
  const known = (offers ?? []).flatMap(({ provider }) => Assistant.safeParse(provider).data ?? [])
  return [google, ...known.filter((name) => name !== google)]
}
const favorites: readonly Assistant[] = ['openai', 'gemini']
export function suggested(offered: Assistant[]) {
  const others = offered.filter((name) => name !== google)
  const first = others.sort((a, b) => rank(a) - rank(b))
  return [google, ...first].slice(0, comparisonLimits.webAssistants)
}
const rank = (name: Assistant) => (favorites.includes(name) ? favorites.indexOf(name) : 9)
export const searchText = (text: string) => text.replace(/\s+/g, ' ').trim()

// Somebody who turned AI off still compares, without a text an AI would write or judge.
export const aiWanted = (data: Dashboard) => data.aiHidden !== true

// What somebody came with from another page. It is taken once.
export type Wish = { phrase: string; own?: string | undefined; assistants?: Assistant[] }
const wishes = new Map<string, Wish>()
export const comparisonWish = {
  put: (key: string, wish: Wish) => wishes.set(key, wish),
  take: (key: string) => {
    const wish = wishes.get(key)
    wishes.delete(key)
    return wish
  },
}
const filled = (entries: Entries) =>
  Object.entries(entries)
    .map(([key, value]) => [key, value.trim()] as const)
    .filter(([, value]) => value)
    .sort(([a], [b]) => a.localeCompare(b))
export const filledEntries = (entries: Entries): Entries => Object.fromEntries(filled(entries))
export const sameEntries = (a: Entries, b: Entries) =>
  JSON.stringify(filled(a)) === JSON.stringify(filled(b))
