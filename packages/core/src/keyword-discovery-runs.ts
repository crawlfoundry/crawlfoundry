import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  CreateRun,
  DiscoverySource,
  ExtendRun,
  RunList,
  RunListQuery,
  type RunListItem,
  RunNumber,
  RunSummary,
  runLimits,
  type SourceIssue,
} from '@crawlfoundry/contracts/keyword-discovery'
import {
  keywordDiscovery as store,
  settings,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { marketServiceState } from './market-service.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import {
  defaultGroups,
  fold,
  merge,
  questionOf,
  seedMatcher,
  type Found,
} from './keyword-discovery-text.ts'
import { matchesQuery, searchProvenance, titlePhrases } from './keyword-discovery-sources.ts'
import { enrich, metricInput } from './keyword-discovery-enrich.ts'
import type { DiscoveryDeps } from './keyword-discovery.ts'

type Run = store.RunRow
const reuseAge = 30 * 86_400_000

export async function findRun(tx: Tx, s: Scope, number: number) {
  const run = await store.runByNumber(tx, s.site, RunNumber.parse(number))
  if (!run) throw new Fault('not_found')
  return run
}

const StoredProgress = z.object({
  state: z.string(),
  found: z.int().default(0),
  done: z.int().default(0),
  total: z.int().default(0),
  issue: z.string().nullable().default(null),
})
function progress([source, value]: [string, unknown]) {
  const parsed = StoredProgress.safeParse(value)
  return parsed.success && DiscoverySource.safeParse(source).success ? [{ source, ...parsed.data }] : []
}
function summary(s: Scope, run: Run, busy: boolean): RunSummary {
  return RunSummary.parse({
    id: run.id,
    number: run.number,
    workspaceId: s.site,
    seeds: run.seeds,
    market: run.market,
    language: run.language,
    groups: run.groups,
    state: busy ? 'collecting' : 'ready',
    candidates: run.candidates ?? 0,
    measured: run.measured ?? 0,
    withVolume: run.with_volume ?? 0,
    sources: Object.entries(run.sources).flatMap(progress),
    createdAt: run.created_at,
    updatedAt: run.updated_at,
  })
}

const done = (found: number) => ({ state: 'done', found, done: 1, total: 1, issue: null })
const unavailable = (issue: SourceIssue) => ({
  state: 'unavailable',
  found: 0,
  done: 0,
  total: 0,
  issue,
})

// Local collection and its provenance. Only saved results for matching
// keywords contribute related searches. Fresh metrics remain reusable
// across all candidates, including those from other sources.
async function localSources(tx: Tx, s: Scope, run: Run, seeds: string[]) {
  const { language, market } = run
  const match = seedMatcher(seeds, language)
  const lang = language === 'de' || language === 'en' ? language : null
  const saved = lang ? await store.savedKeywords(tx, s.site, market, lang) : []
  const savedFound: Found[] = []
  const seedOf = new Map<string, string>()
  for (const { id, phrase } of saved) {
    const seed = match(phrase)
    if (!seed) continue
    seedOf.set(id, seed)
    savedFound.push({ phrase, provenance: { source: 'saved', seed } })
  }
  const reuse = saved.flatMap((k) =>
    k.observed_at && k.observed_at > Date.now() - reuseAge
      ? (metricInput(fold(k.phrase), k.phrase, k.metrics, k.observed_at) ?? [])
      : [],
  )
  if (reuse.length) await store.upsertMetrics(tx, s.site, market, language, reuse)
  const search = await store.searchQueries(tx, s.site)
  const queries = (search?.rows ?? []).flatMap((row) => {
    const seed = seeds.find((x) => matchesQuery(row.name, x, language))
    return seed ? [{ phrase: row.name, provenance: searchProvenance(row, seed) }] : []
  })
  const titles = titlePhrases(await store.auditTitles(tx, s.site)).flatMap((phrase) => {
    const seed = match(phrase)
    return seed ? [{ phrase, provenance: { source: 'audit', seed } }] : []
  })
  const pages = await store.serpPhrases(tx, s.site, [...seedOf.keys()].slice(0, 2000))
  const related = pages.flatMap((page) => {
    const seed = seedOf.get(page.keyword_id) ?? ''
    return [...page.questions, ...page.related].map((phrase) => ({
      phrase,
      provenance: { source: 'serp_related', seed },
    }))
  })
  return {
    found: [...savedFound, ...queries, ...titles, ...related],
    sources: {
      saved: done(savedFound.length),
      search_console:
        search === null
          ? unavailable('module_off')
          : !search.rows.length
            ? unavailable('not_stored')
            : done(queries.length),
      audit: done(titles.length),
      serp_related: related.length ? done(related.length) : unavailable('not_stored'),
    },
    gatewaySupported: lang !== null,
  }
}

export function discoveryRuns(db: Database, deps: Pick<DiscoveryDeps, 'autocomplete'>) {
  // Free local sources run inside the request. Google suggestions follow in
  // the worker, delivered in the same transaction.
  async function collect(tx: Tx, s: Scope, queue: Database['queue'], run: Run, seeds: string[]) {
    const { found, sources, gatewaySupported } = await localSources(tx, s, run, seeds)
    const config = deps.autocomplete()
    const supported = !!config && ('direct' in config || gatewaySupported)
    // Without a running service nobody would look the suggestions up. The run is then
    // complete with the sources of this installation.
    const service = supported ? await marketServiceState(db, tx) : undefined
    const usable = supported && (service === undefined || service === 'ready')
    const pending = usable
      ? { state: 'queued', found: 0, done: 0, total: 0, issue: null }
      : unavailable(supported ? 'busy' : 'not_configured')
    const { rows } = merge(seeds, found)
    await store.upsertCandidates(
      tx,
      s.site,
      run.id,
      rows.map((r) => ({
        key: r.key,
        phrase: r.phrase,
        words: r.words,
        question: questionOf(r.phrase, run.language),
        sources: [...new Set(r.provenance.map((p) => p.source))],
        provenance: r.provenance,
      })),
      Date.now(),
      runLimits.candidates,
    )
    const progress = { ...sources, autocomplete: pending, questions: pending }
    await store.updateRun(tx, s.site, run.id, { sources: progress }, Date.now())
    if (usable) {
      const id = randomUUID()
      const plan = { seeds, groups: run.groups }
      await store.insertTask(
        tx,
        s,
        {
          id,
          run: run.id,
          kind: 'collect',
          plan,
          maximumCents: 0,
          expiresAt: null,
        },
        Date.now(),
      )
      await store.enqueue(tx, queue, { id, workspaceId: s.site, organizationId: s.org })
    }
    // Enrichment uses the run's market, language and complete seed list.
    // Read candidate and measurement totals only after storing it.
    await enrich(tx, s, run, Date.now())
    const fresh = await store.runById(tx, s.site, run.id)
    return summary(s, fresh!, await store.busy(tx, s.site, run.id))
  }

  const cleanSeeds = (seeds: string[]) => merge(seeds, []).rows.map((r) => r.phrase)
  function create(actor: Principal, site: WorkspaceId, raw: unknown) {
    const input = CreateRun.parse(raw)
    return moduleCommand('keywords', db, actor, site, async (tx, s, queue) => {
      const seeds = cleanSeeds(input.seeds)
      const groups = input.groups?.length ? [...new Set(input.groups)] : defaultGroups
      const run = await store.createRun(
        tx,
        s,
        { seeds, market: input.market, language: input.language, groups, sources: {} },
        Date.now(),
      )
      return collect(tx, s, queue, run, seeds)
    })
  }

  function extend(actor: Principal, site: WorkspaceId, number: number, raw: unknown) {
    const input = ExtendRun.parse(raw)
    return moduleCommand('keywords', db, actor, site, async (tx, s, queue) => {
      const run = await findRun(tx, s, number)
      const known = new Set(run.seeds.map(fold))
      const added = cleanSeeds(input.seeds).filter((p) => !known.has(fold(p)))
      if (!added.length) return summary(s, run, await store.busy(tx, s.site, run.id))
      if (run.seeds.length + added.length > runLimits.seeds * 5) throw new Fault('limit_reached')
      const seeds = [...run.seeds, ...added]
      await store.updateRun(tx, s.site, run.id, { seeds }, Date.now())
      return collect(tx, s, queue, { ...run, seeds }, added)
    })
  }

  // Runs newest first. Without a query: the first 100.
  function list(actor: Principal, site: WorkspaceId, query: RunListQuery = { pageSize: 100 }) {
    const { page, pageSize } = RunListQuery.parse(query)
    return moduleQuery('keywords', db, actor, site, RunList, async (tx, s) => {
      const listed = await store.listRuns(tx, s.site, page, pageSize)
      const ids = listed.runs.map((r) => r.id)
      const busy = new Set(ids.length ? await store.busyRuns(tx, s.site, ids) : [])
      return {
        workspaceId: s.site,
        page,
        pageSize,
        total: listed.total,
        runs: listed.runs.map((run) => ({
          ...summary(s, run, busy.has(run.id)),
          spentCents: run.spent_cents,
          purchases: run.purchases.filter((k) =>
            ['metrics', 'related', 'competitor', 'fanout'].includes(k),
          ) as RunListItem['purchases'],
          sources: run.found.flatMap((x) => {
            const source = DiscoverySource.safeParse(x.source).data
            return source && x.found > 0 ? [{ source, found: x.found }] : []
          }),
        })),
      }
    })
  }

  function get(actor: Principal, site: WorkspaceId, number: number) {
    return moduleQuery('keywords', db, actor, site, RunSummary, async (tx, s) => {
      const run = await findRun(tx, s, number)
      return summary(s, run, await store.busy(tx, s.site, run.id))
    })
  }

  // Deletes a run with its candidates, orders and topics. A run with open
  // work or an open hold stays (conflict).
  function remove(actor: Principal, site: WorkspaceId, number: number) {
    return moduleCommand('keywords', db, actor, site, async (tx, s) => {
      if (!(await settings.preferences(tx, s)).canManage) throw new Fault('forbidden')
      const outcome = await store.deleteRun(tx, s, RunNumber.parse(number))
      if (outcome === 'not_found') throw new Fault('not_found')
      if (outcome === 'busy') throw new Fault('conflict')
      return { deleted: true as const }
    })
  }

  return { create, extend, list, get, remove }
}
