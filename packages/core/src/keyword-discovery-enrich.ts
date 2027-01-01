import {
  CandidateKey,
  CandidateQuery,
  type Candidate,
  type CandidateMetrics,
} from '@crawlfoundry/contracts/keyword-discovery'
import { Statistics } from '@crawlfoundry/contracts/keywords'
import {
  keywordDiscovery as store,
  modules,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { Fault, resolveScope } from './access.ts'
import { cluster, fold, tokens } from './keyword-discovery-text.ts'
import { readingMetrics } from './keyword-discovery-sources.ts'

// Stored enrichment of a run: saved state, own position, topic and terms per
// candidate. It depends on the run's candidates and on workspace data that
// changes rarely (saved keywords, Search Console, rankings). It is computed
// once after a change and stored, never per page request. Metrics and the
// opportunity score are read live in SQL.
// Positions from Search Console and rankings refresh at most every six hours.
export const enrichmentAge = 6 * 3600000

export function metricInput(
  key: string,
  phrase: string,
  stats: unknown,
  measuredAt: number,
  fetchedAt = measuredAt,
) {
  if (!CandidateKey.safeParse(key).success) return null
  const value = readingMetrics(stats)
  if (!value) return null
  return {
    key,
    phrase,
    volume: value.volume,
    difficulty: value.difficulty,
    competition: value.competition,
    cpc: value.cpc,
    intent: value.intent,
    ...(value.serpLinks && { serpLinks: value.serpLinks }),
    trend: value.trend,
    measuredAt,
    fetchedAt,
  } satisfies store.MetricInput
}

// Rows of one delivery with the most searched first, so that spelling names
// the candidate its key belongs to.
export function strongestFirst<T extends { stats: unknown }>(rows: readonly T[]) {
  const volume = (row: T) => readingMetrics(row.stats)?.volume ?? -1
  return [...rows].sort((a, b) => volume(b) - volume(a))
}

function toMetrics(row: store.CandidateRow): CandidateMetrics | null {
  if (row.measured_at === null) return null
  return {
    volume: row.volume,
    difficulty: row.difficulty,
    competition: row.competition,
    cpc:
      row.cpc_minor === null || row.cpc_currency === null
        ? null
        : { minor: row.cpc_minor, currency: row.cpc_currency as 'USD' },
    intent: (row.intent ?? null) as CandidateMetrics['intent'],
    trend: row.trend ?? [],
    ...(row.serp_links && { serpLinks: row.serp_links }),
    ...(row.additional_intents && { additionalIntents: row.additional_intents }),
    measuredAt: row.measured_at,
    ...(row.fetched_at && row.fetched_at !== row.measured_at && { fetchedAt: row.fetched_at }),
    ...(row.supplier && { supplier: row.supplier }),
  }
}
export type Enriched = Candidate & { opportunity: number | null }
export function toCandidate(row: store.CandidateRow): Enriched {
  return {
    key: row.key,
    phrase: row.phrase,
    words: row.words,
    question: row.question,
    sources: row.sources as Candidate['sources'],
    ...(row.origins?.length && { origins: row.origins }),
    ...(row.sharedSearch && { sharedSearch: row.sharedSearch }),
    provenance: row.provenance as Candidate['provenance'],
    saved: row.saved,
    ...(row.hidden && { hidden: true as const }),
    metrics: toMetrics(row),
    aiRequests: row.aiRequests ?? null,
    aiRequestsReason: row.aiRequestsReason ?? (row.aiRequests ? null : 'unknown'),
    citations: row.citations ?? [],
    position:
      row.position === null || row.position_source === null
        ? null
        : { position: row.position, url: row.position_url, source: row.position_source },
    topic: row.topic,
    ...(row.local && { local: row.local }),
    createdAt: row.created_at,
    opportunity: row.opportunity,
  }
}

// Purchased discovery metrics as an imported reading of the saved keyword.
// The charge belongs to the discovery order, so the reading itself is free.
// Figures of the second supplier stay under its name. A saved keyword reads them from there.
export function purchasedReading(row: store.CandidateRow) {
  if (!row.measured_at || row.supplier || row.from_answer) return null
  const value = Statistics.safeParse({
    volume: row.volume,
    difficulty: row.difficulty,
    competition: row.competition,
    cpc:
      row.cpc_minor !== null && row.cpc_currency
        ? { minor: row.cpc_minor, currency: row.cpc_currency }
        : null,
    intent: row.intent,
    ...(row.serp_links && { serpLinks: row.serp_links }),
    trend: row.trend ?? [],
  })
  if (!value.success) return null
  return {
    kind: 'metrics' as const,
    observedAt: row.measured_at,
    source: 'file' as const,
    costCents: 0 as const,
    value: value.data,
  }
}

function filterKey(value: string, path: string) {
  const key = fold(value)
  if (!key) throw new Fault('invalid_request', { fields: [{ path, issue: 'use_letters_or_numbers' }] })
  return key
}

// Exclusions keep punctuation, unlike candidate keys.
export function candidateFilter(raw: unknown) {
  const q = CandidateQuery.parse(raw)
  return {
    ...q,
    tab: q.groupedQuestions && q.tab === 'questions' ? ('all' as const) : q.tab,
    include: q.include?.map((term, i) => filterKey(term, 'filter.include.' + i)),
    starts: q.starts === undefined ? undefined : filterKey(q.starts, 'filter.starts'),
    exact: q.exact === undefined ? undefined : filterKey(q.exact, 'filter.exact'),
  }
}

// Saved keywords and own positions of the workspace, keyed by folded phrase.
async function context(tx: Tx, s: Scope, run: store.RunRow) {
  const language = run.language === 'de' || run.language === 'en' ? run.language : null
  const saved = language ? await store.savedKeywords(tx, s.site, run.market, language) : []
  const positions = new Map<
    string,
    { position: number; url: string | null; source: 'search_console' | 'ranking' }
  >()
  for (const row of (await store.searchQueries(tx, s.site))?.rows ?? [])
    if (row.position !== null && row.position >= 1)
      positions.set(fold(row.name), {
        position: Math.min(1000, Math.round(row.position * 10) / 10),
        url: row.page ? row.page.slice(0, 1100) : null,
        source: 'search_console',
      })
  const ranked = await store.savedPositions(
    tx,
    s.site,
    saved.map((k) => k.id),
  )
  const idKey = new Map(saved.map((k) => [k.id, fold(k.phrase)]))
  for (const r of ranked) {
    const key = idKey.get(r.keyword_id)
    if (!key) continue
    if (r.position === null) positions.delete(key)
    else
      positions.set(key, {
        position: r.position,
        url: r.landing ? r.landing.slice(0, 1100) : null,
        source: 'ranking',
      })
  }
  return { saved: new Set(saved.map((k) => fold(k.phrase))), positions }
}

export function stale(run: store.RunRow, now: number) {
  const at = run.enriched_at ?? null
  return at === null || at < run.updated_at || at < now - enrichmentAge
}
// A connected program may see less than a person, for example no Search Console. It only
// fills in what nobody has computed for the current keywords yet, dated so that the next
// person computes it again.
function isProgram(actor: Principal) {
  if (actor.kind === 'own_agent' || actor.kind === 'chat') throw new Fault('forbidden')
  return actor.kind !== 'session'
}
const programStamp = (run: store.RunRow) => run.updated_at - 1
export const staleFor = (actor: Principal, run: store.RunRow, now: number) =>
  isProgram(actor) ? (run.enriched_at ?? 0) < programStamp(run) : stale(run, now)
export const enrichFor = (actor: Principal, tx: Tx, s: Scope, run: store.RunRow, now: number) =>
  enrich(tx, s, run, isProgram(actor) ? programStamp(run) : now)

// Computes and stores the enrichment of one run with the reader's access.
// Readers may store it: it only derives data they already see.
export function refreshEnrichment(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  runId: string,
  now = Date.now(),
) {
  return db.write(actor, async (tx) => {
    const s = await resolveScope(tx, site, 'read')
    await modules.ensure(tx, s, 'keywords')
    const run = await store.runById(tx, s.site, runId)
    if (!run || !staleFor(actor, run, now)) return false
    return enrichFor(actor, tx, s, run, now)
  })
}
export async function enrich(tx: Tx, s: Scope, run: store.RunRow, now: number) {
  const rows = await store.candidateKeys(tx, s.site, run.id, true)
  const { saved, positions } = await context(tx, s, run)
  const topics = cluster(
    rows.map((r) => ({ key: r.key, phrase: r.phrase, volume: null, difficulty: null, position: null })),
    run.language,
    run.seeds,
  )
  const topicOf = new Map<string, string>()
  for (const t of topics) for (const k of t.keys) topicOf.set(k, t.id)
  return store.storeEnrichment(
    tx,
    s.site,
    run.id,
    now,
    rows.map((r) => {
      const position = positions.get(r.key) ?? null
      return {
        key: r.key,
        saved: saved.has(r.key),
        position: position?.position ?? null,
        url: position?.url ?? null,
        origin: position?.source ?? null,
        topic: topicOf.get(r.key) ?? null,
        terms: [...new Set(tokens(r.phrase, run.language).filter((term) => term.length <= 80))].slice(
          0,
          40,
        ),
      }
    }),
    topics.slice(0, 5000).map((t, rank) => ({ id: t.id, rank, name: t.name.slice(0, 120) })),
  )
}
