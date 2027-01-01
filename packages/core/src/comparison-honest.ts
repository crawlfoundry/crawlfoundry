import {
  comparisonLimits as limits,
  placeStateOf,
  type ComparisonView,
  type GooglePage,
  type Own,
  type Result,
} from '@crawlfoundry/contracts/content-comparison'
import { readablePath } from '@crawlfoundry/contracts/content-signals'
import { share, topicCounts, touches } from './comparison-fit.ts'
import { partly } from './passages.ts'

// Comparisons made before the results page was kept with its gaps. Which places are missing shows in
// the stored sources, and why in the part that bought them.
function googleOf({ sources }: Result, parts: ComparisonView['parts']): GooglePage {
  const { state, reason } = parts.find((part) => part.kind === 'serp') ?? {}
  if (reason === 'no_results') return { state: 'empty', unknown: [] }
  const known = new Set(sources.map(({ place }) => place))
  const unknown = Array.from({ length: limits.results }, (_, i) => i + 1).filter((n) => !known.has(n))
  if (state === 'waiting' || state === 'unknown') return { state: 'open', unknown }
  const ready = state === 'ready' || state === 'stored'
  return { state: ready ? 'ready' : 'failed', unknown }
}

// Their questions came from any heading, also of the own page, and one shared word chose that page.
function checked(result: Result, phrase: string): Result {
  const topics = result.topics.filter((topic) => {
    const { hosts, assistants } = topicCounts(topic, result.sources)
    return hosts > 0 && (hosts + assistants >= 2 || touches(topic.question, phrase))
  })
  const ids = new Set(topics.map(({ id }) => id))
  const drafts = result.drafts.filter(({ topic }) => ids.has(topic))
  const { own } = result
  if (!('url' in own) || own.how !== 'words') return { ...result, topics, drafts }
  const text = [own.title, readablePath(new URL(own.url).pathname)].join(' ')
  if (share(phrase, text) >= partly) return { ...result, topics, drafts }
  const nearest = [{ url: own.url, has: [], lacks: [] }]
  return { ...result, topics, drafts: [], own: { reason: 'no_match', nearest } }
}

// Says next to every missing place whether it is known to be outside the first ten.
export function honest(view: ComparisonView): ComparisonView {
  if (!view.result) return view
  const google = view.result.google ?? googleOf(view.result, view.parts)
  const result = view.result.google ? view.result : checked(view.result, view.phrase)
  const placed = <T extends { place: number | null }>(row: T) => ({
    ...row,
    placeState: placeStateOf(row.place, google),
  })
  const shown = (own: Own): Own => ('url' in own ? placed(own) : own)
  const same = JSON.stringify(view.own) === JSON.stringify(view.result.own)
  return {
    ...view,
    // A newly chosen page differs from the one of the last result.
    own: view.own && shown(same ? result.own : view.own),
    result: {
      ...result,
      google,
      own: shown(result.own),
      sources: result.sources.map((source) => (source.role === 'answer' ? source : placed(source))),
    },
  }
}
