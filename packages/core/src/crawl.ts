import { CrawlData, runLinkLimit, type Edge, type PageRecord } from '@crawlfoundry/contracts/evidence'
import {
  depthLimit,
  withinCrawl,
  type CrawlScope,
  type FetchPage,
  type Fetched,
} from '@crawlfoundry/contracts/fetch'
import { applyPageRelations, type PageSignals, type Redirect } from './page-relations.ts'
import { analyze, check, PageBudgetExceeded, ruleVersion } from './rules.ts'

export { ruleVersion }
export const normalization = 1

type Link = ReturnType<typeof analyze>['links'][number] & { from: number }

// Each new page can contribute at most 1,000 observations. On overflow,
// let smaller pages keep their evidence and split the rest across larger ones.
function balanceLinks(rows: Link[][]) {
  const ordered = rows.toSorted((a, b) => a.length - b.length)
  let remaining = runLinkLimit
  for (const [index, row] of ordered.entries()) {
    const share = Math.floor(remaining / (ordered.length - index))
    if (row.length > share) {
      // Preserve a destination before a second placement and an identical link last.
      const targets = new Set<string>()
      const placements = new Set<string>()
      const primary: Link[] = [],
        other: Link[] = [],
        repeats: Link[] = []
      for (const link of row) {
        const key = link.placement + ':' + link.path
        if (!targets.has(link.path)) primary.push(link)
        else if (!placements.has(key)) other.push(link)
        else repeats.push(link)
        targets.add(link.path)
        placements.add(key)
      }
      row.splice(0, row.length, ...primary.concat(other, repeats).slice(0, share))
    }
    remaining -= row.length
  }
}

type Analysis = ReturnType<typeof analyze>
// One fetch outcome per requested path. Fetching yields facts, the crawl decides
// only from them. An analysis exists for an in-scope 200 page seen for the first
// time, 'oversize' when its markup exceeded the parser budget.
export type Observation =
  | { ok: false; reason: Extract<Fetched, { ok: false }>['reason'] }
  | {
      ok: true
      path: string
      status: number
      redirects: number
      analysis?: Analysis | 'oversize' | undefined
    }
type SitemapResult = { paths: ReadonlySet<string>; limited: boolean } | { denied: true }
// A journal entry is plain JSON. `checked` and `planned` describe the bounded
// queue when the entry was written and feed the progress display.
export type JournalEntry =
  | { v: number; path: string; observation: unknown; checked: number; planned: number }
  | { v: number; sitemap: { paths: string[]; limited: boolean } | { denied: true } }
export type Journal = {
  // Entries of an earlier attempt of the same effect, in fetch order. Checked on use.
  replay: readonly unknown[]
  // Persists one entry at its position. Idempotent per position.
  record: (seq: number, entry: JournalEntry) => Promise<boolean>
}

export type Discovery = {
  scope?: CrawlScope | undefined
  sitemap?: (() => Promise<SitemapResult>) | undefined
  // Receives a finished interim report of the pages measured so far. It never
  // changes the final observations and a failed save does not stop the run.
  progress?: ((details: CrawlData) => Promise<boolean>) | undefined
  // Lets a later attempt continue without fetching a recorded path again.
  journal?: Journal | undefined
  // After this time no new path is fetched and the run ends as partial.
  stopAt?: number | undefined
}
// Small runs save after the first page, every fifth page and at the page limit.
// A larger run saves only its first page. It continues from the journal after a
// lost process and ends with a partial report at its own time limit instead.
// Larger runs keep a per-page journal instead of repeated full checkpoints.
export const journalAbove = 25
export function checkpointDue(pages: number, saved: number, limit: number) {
  if (pages <= saved) return false
  if (limit > journalAbove) return pages === 1
  return pages === 1 || pages % 5 === 0 || pages >= limit
}

// Crawl trap guards beyond the clean path rules. Query strings, fragments,
// credentials and other origins never become paths (see localLink).
const repeatLimit = 2
// Without a chosen click depth, stop following links this far from the homepage.
// Paginated archives that link only their neighbours still fit a large run.
export const defaultClickDepth = 100
export function trapPath(path: string) {
  const segments = path.split('/').filter(Boolean)
  if (segments.length > depthLimit) return true
  const counts = new Map<string, number>()
  for (const segment of segments) {
    const count = (counts.get(segment) ?? 0) + 1
    if (count > repeatLimit) return true
    counts.set(segment, count)
  }
  return false
}
// Paths that differ only in two or more numbers, such as calendar days or nested
// paging, share one variant budget. Single numeric ids stay unbounded.
export function variantKey(path: string) {
  const numbers = path.match(/\d+/g)
  return numbers && numbers.length >= 2 ? path.replace(/\d+/g, '#') : undefined
}
export function variantBudget(limit: number) {
  return Math.max(50, Math.ceil(limit / 20))
}

const encodeSignals = (signals: PageSignals) => ({
  ...signals,
  alternates: signals.alternates ? [...signals.alternates] : null,
})
function encode(observation: Observation): unknown {
  if (!observation.ok || !observation.analysis || observation.analysis === 'oversize') return observation
  const { analysis } = observation
  return { ...observation, analysis: { ...analysis, signals: encodeSignals(analysis.signals) } }
}
// Entries come from the bound worker's own table. Shape checks keep a damaged
// row from entering the run. CrawlData.parse validates the final report again.
function decode(value: unknown): Observation | undefined {
  if (!value || typeof value !== 'object' || !('ok' in value) || !('path' in value)) return undefined
  if (value.ok === false)
    return 'reason' in value && typeof value.reason === 'string' ? (value as Observation) : undefined
  if (
    value.ok !== true ||
    typeof value.path !== 'string' ||
    !('status' in value) ||
    !Number.isInteger(value.status) ||
    !('redirects' in value) ||
    !Number.isInteger(value.redirects)
  )
    return undefined
  const entry = value as Observation & { ok: true }
  const analysis: unknown = 'analysis' in value ? value.analysis : undefined
  if (analysis === undefined || analysis === 'oversize') return entry
  if (
    !analysis ||
    typeof analysis !== 'object' ||
    !('links' in analysis && Array.isArray(analysis.links)) ||
    !('issues' in analysis && Array.isArray(analysis.issues)) ||
    !('facts' in analysis && typeof analysis.facts === 'object') ||
    !('signals' in analysis && typeof analysis.signals === 'object' && analysis.signals)
  )
    return undefined
  const signals = analysis.signals
  const alternates: unknown = 'alternates' in signals ? signals.alternates : null
  if (alternates !== null && !Array.isArray(alternates)) return undefined
  return {
    ...entry,
    analysis: {
      ...(analysis as Analysis),
      signals: {
        ...(signals as PageSignals),
        alternates: alternates ? new Map(alternates as [string, string][]) : null,
      },
    },
  }
}

// A stored entry with an unknown shape ends the replay like a rule change.
function journalEntry(value: unknown): JournalEntry | undefined {
  if (!value || typeof value !== 'object' || !('v' in value) || typeof value.v !== 'number')
    return undefined
  if ('sitemap' in value)
    return value.sitemap && typeof value.sitemap === 'object' ? (value as JournalEntry) : undefined
  return 'path' in value &&
    typeof value.path === 'string' &&
    'checked' in value &&
    Number.isInteger(value.checked) &&
    'planned' in value &&
    Number.isInteger(value.planned) &&
    'observation' in value
    ? (value as JournalEntry)
    : undefined
}

function finalize(
  pages: PageRecord[],
  edges: readonly Link[][],
  visited: ReadonlyMap<string, number>,
  signals: ReadonlyMap<string, PageSignals>,
  redirects: ReadonlyMap<string, readonly Redirect[]>,
  resolve: (path: string) => string,
) {
  const unique = new Map<string, Edge>()
  for (const edge of edges.flat()) {
    const to = visited.get(resolve(edge.path))
    if (to === undefined) continue
    const key = edge.from + '/' + to + '/' + edge.placement
    const current: Edge = unique.get(key) ?? {
      from: edge.from,
      to,
      placement: edge.placement,
      occurrences: [],
    }
    const requested = pages[to]?.path === edge.path ? null : edge.path
    current.occurrences.push({
      flags: edge.flags,
      anchor: edge.anchor,
      requested,
      ...(edge.emptyAnchor ? { emptyAnchor: true } : {}),
    })
    unique.set(key, current)
  }
  for (const item of unique.values())
    item.occurrences.sort((left, right) => {
      const x = JSON.stringify(left),
        y = JSON.stringify(right)
      return x === y ? 0 : x < y ? -1 : 1
    })
  applyPageRelations(pages, signals, visited, resolve, redirects)
  // Relations exist only after every page was measured. The worker repeats this check.
  for (const page of pages) if (page.facts) page.issues = check(page.facts)
  return CrawlData.parse({ pages, links: [...unique.values()], ruleVersion, normalization })
}
export async function collect(
  origin: string,
  run: string,
  limit: number,
  fetch: FetchPage,
  signal: AbortSignal,
  included: Iterable<string> | Discovery = [],
  resolve: (path: string) => string = (path) => path,
) {
  // A sitemap entry is one step from the homepage. Redirects do not add a click.
  // The page limit also caps the queue. Explicit export seeds stay as given.
  const paths = new Map<string, number>([['/', 0]])
  const { scope, sitemap, progress, journal, stopAt }: Discovery =
    Symbol.iterator in included ? {} : included
  if (Symbol.iterator in included) for (const entry of included) paths.set(entry, 0)
  const maxDepth = scope?.maxDepth ?? defaultClickDepth
  const variants = new Map<string, number>()
  const budget = variantBudget(limit)
  const listed = new Set<string>()
  const visited = new Map<string, number>()
  const pages: PageRecord[] = []
  const signals = new Map<string, PageSignals>()
  const redirects = new Map<string, Redirect[]>()
  const edges: Link[][] = []
  let captured = 0
  let limited = !!scope
  let count = 0
  let saved = 0
  let checked = 0
  // Replay continues an earlier attempt of the same effect in identical order.
  // The first mismatch ends replay. Later positions are fetched and recorded.
  let seq = 0
  let replaying = !!journal?.replay.length
  let replayedPages = 0
  const stopReplay = () => {
    if (replaying) replayedPages = pages.length
    replaying = false
  }
  const replayed = () => {
    const entry = replaying ? journalEntry(journal?.replay[seq]) : undefined
    if (!entry || entry.v !== ruleVersion) stopReplay()
    return replaying ? entry : undefined
  }
  const record = async (entry: JournalEntry) => {
    const position = seq++
    if (journal && !replaying) await journal.record(position, entry)
  }
  const admit = (next: string, depth: number) => {
    if (paths.size >= limit) {
      limited = true
      return false
    }
    if (trapPath(next)) {
      limited = true
      return false
    }
    const key = variantKey(next)
    if (key !== undefined) {
      const used = variants.get(key) ?? 0
      if (used >= budget) {
        limited = true
        return false
      }
      variants.set(key, used + 1)
    }
    paths.set(next, depth)
    return true
  }
  for (const [path, depth] of paths) {
    signal.throwIfAborted()
    // A small continued run saves its replayed state once, then follows the usual rule.
    const resumed = limit <= 25 && !replaying && replayedPages > 0 && saved < replayedPages
    if (progress && (resumed || checkpointDue(pages.length, saved, limit))) {
      saved = pages.length
      if (!replaying) {
        // Derive relations and issues on shallow copies. The measured pages stay untouched.
        const copies = pages.map((page) => (page.facts ? { ...page, facts: { ...page.facts } } : page))
        await progress(finalize(copies, edges, visited, signals, redirects, resolve))
        signal.throwIfAborted()
      }
    }
    if (visited.has(path)) continue
    if (count++ >= limit) {
      limited = true
      break
    }
    const prior = replayed()
    if (!prior && stopAt !== undefined && Date.now() >= stopAt && pages.length > 0) {
      limited = true
      break
    }
    let observed =
      prior && 'path' in prior && prior.path === path ? decode(prior.observation) : undefined
    if (!observed) stopReplay()
    if (!observed) {
      const reply = await fetch({ origin, run, path }, signal)
      signal.throwIfAborted()
      if (!reply.ok) observed = { ok: false, reason: reply.reason }
      else {
        let analysis: Analysis | 'oversize' | undefined
        if (reply.status === 200 && withinCrawl(scope, reply.path) && !visited.has(reply.path)) {
          try {
            analysis = analyze(reply.html, origin, reply.path, reply.robots, scope)
          } catch (error) {
            if (!(error instanceof PageBudgetExceeded)) throw error
            analysis = 'oversize'
          }
        }
        const { path: final, status, redirects: hops } = reply
        observed = { ok: true, path: final, status, redirects: hops, ...(analysis && { analysis }) }
      }
    }
    checked++
    await record({
      v: ruleVersion,
      path,
      observation: encode(observed),
      checked,
      planned: Math.min(paths.size, limit),
    })
    signal.throwIfAborted()
    const reply = observed
    if (!reply.ok) {
      // Keep verified pages if a later document is unavailable. A failed
      // start, cancellation or loss of permission still stops publication.
      if (path !== '/' && (reply.reason === 'unreachable' || reply.reason === 'busy')) {
        limited = true
        break
      }
      if (
        path !== '/' &&
        (reply.reason === 'robots' || reply.reason === 'unsupported' || reply.reason === 'oversize')
      ) {
        limited = true
        continue
      }
      return { ok: false, reason: reply.reason } as const
    }
    if (!withinCrawl(scope, reply.path)) return { ok: false, reason: 'denied' } as const
    if (reply.redirects && reply.path !== path) {
      const list = redirects.get(reply.path) ?? []
      list.push({ path, hops: reply.redirects })
      redirects.set(reply.path, list)
    }
    const known = visited.get(reply.path)
    if (known !== undefined) {
      visited.set(path, known)
      continue
    }
    const from = pages.length
    visited.set(path, from)
    visited.set(reply.path, from)
    if (reply.status !== 200) {
      pages.push({
        path: reply.path,
        status: reply.status,
        facts: null,
        outgoing: 0,
        issues: [{ rule: 'http_error', severity: 'error' }],
      })
      continue
    }
    const data = reply.analysis
    if (!data || data === 'oversize') {
      if (path === '/') return { ok: false, reason: 'oversize' } as const
      visited.delete(path)
      visited.delete(reply.path)
      limited = true
      continue
    }
    signals.set(reply.path, data.signals)
    const { facts, issues, links, limited: trimmed } = data
    if (listed.has(path)) facts.fromSitemap = true
    limited ||= trimmed
    pages.push({ path: reply.path, status: 200, facts, issues, outgoing: links.length })
    for (const link of links) {
      // Bound the frontier separately from evidence. Repeated links must never
      // consume all discovery slots.
      const next = resolve(link.path)
      if (!paths.has(next) && !visited.has(next)) {
        if (depth >= maxDepth) {
          if (scope?.maxDepth === undefined) limited = true
          continue
        }
        admit(next, depth + 1)
      }
    }
    edges.push(links.map((link) => ({ from, ...link })))
    captured += links.length
    if (captured > runLinkLimit) {
      limited = true
      balanceLinks(edges)
      captured = runLinkLimit
    }
    // Direct homepage links take precedence. Discovery can fill the unused
    // budget but never allocates a page slot or an edge of its own.
    if (path === '/' && sitemap && paths.size < limit) {
      const prior = replayed()
      let extra: SitemapResult
      if (prior && 'sitemap' in prior) {
        extra =
          'denied' in prior.sitemap
            ? prior.sitemap
            : { ...prior.sitemap, paths: new Set(prior.sitemap.paths) }
        seq++
      } else {
        stopReplay()
        extra = await sitemap()
        signal.throwIfAborted()
        await record({
          v: ruleVersion,
          sitemap: 'denied' in extra ? extra : { paths: [...extra.paths], limited: extra.limited },
        })
      }
      if ('denied' in extra) return { ok: false, reason: 'denied' } as const
      for (const candidate of extra.paths) {
        if (visited.has(candidate) || paths.has(candidate) || !withinCrawl(scope, candidate)) continue
        if (!admit(candidate, 1)) break
        listed.add(candidate)
      }
      limited ||= extra.limited
      facts.sitemap = !extra.paths.size
        ? 'unavailable'
        : extra.limited
          ? 'limited'
          : listed.size
            ? 'added'
            : 'unchanged'
    }
  }
  const details = finalize(pages, edges, visited, signals, redirects, resolve)
  // Without a further candidate the loop ends before its next checkpoint.
  // Save the finished report once if the rule is due. A copy keeps the result intact.
  if (progress && checkpointDue(pages.length, saved, limit)) {
    signal.throwIfAborted()
    await progress(structuredClone(details))
    signal.throwIfAborted()
  }
  return { ok: true, details, coverage: limited ? 'partial' : 'complete' } as const
}
export function summarize(details: CrawlData, coverage: 'complete' | 'partial') {
  const issues = details.pages.flatMap((p) => p.issues)
  return {
    pagesChecked: details.pages.length,
    coverage,
    findingCount: issues.length,
    warningCount: issues.filter((i) => i.severity === 'warning').length,
  }
}
