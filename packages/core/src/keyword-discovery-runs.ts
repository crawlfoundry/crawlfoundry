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
  metricAge,
  runLimits,
  UpdateRun,
  type SourceIssue,
} from '@crawlfoundry/contracts/keyword-discovery'
import {
  installation,
  keywordDiscovery as store,
  settings,
  suggestions,
  trash,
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
import { enrichFor, metricInput, refreshEnrichment, staleFor } from './keyword-discovery-enrich.ts'
import type { DiscoveryDeps } from './keyword-discovery.ts'

type Run = store.RunRow
export const reuseAge = metricAge

export async function findRun(tx: Tx, s: Scope, number: number, totals = true) {
  const run = await store.runByNumber(tx, s.site, RunNumber.parse(number), totals)
  if (!run) throw new Fault('not_found')
  return run
}

// Reads a run after its stored enrichment is current. A change since the last
// refresh (new candidates, saved keywords, six hours) refreshes once.
export async function currentRun<S extends z.ZodType>(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  number: number,
  schema: S,
  load: (tx: Tx, s: Scope, run: Run) => Promise<z.input<S>>,
) {
  const state = await moduleQuery(
    'keywords',
    db,
    actor,
    site,
    z.union([z.strictObject({ refresh: z.uuid() }), z.tuple([schema])]),
    async (tx, s) => {
      const run = await findRun(tx, s, number, false)
      if (staleFor(actor, run, Date.now())) return { refresh: run.id }
      const value = await load(tx, s, run)
      return value === undefined ? undefined : ([value] satisfies [z.input<S>])
    },
  )
  if (!('refresh' in state)) return state[0]
  await refreshEnrichment(db, actor, site, state.refresh, Date.now())
  return moduleQuery('keywords', db, actor, site, schema, async (tx, s) =>
    load(tx, s, await findRun(tx, s, number, false)),
  )
}

const StoredProgress = z.object({
  state: z.string(),
  found: z.int().default(0),
  omitted: z.int().nonnegative().optional(),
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
    name: run.name,
    pinned: run.pinned,
    note: run.note,
    workspaceId: s.site,
    seeds: run.seeds,
    market: run.market,
    language: run.language,
    groups: run.groups,
    state: busy ? 'collecting' : 'ready',
    candidates: run.candidates ?? 0,
    hidden: run.hidden ?? 0,
    measured: run.measured ?? 0,
    withVolume: run.with_volume ?? 0,
    ...(run.sources.rejected !== undefined && { rejected: run.sources.rejected }),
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

async function answerSearches(tx: Tx, site: string, run: Run, match: ReturnType<typeof seedMatcher>) {
  const answers = await store.savedSearches(tx, site, run.market, run.language)
  const fanout: Found[] = []
  const related: Found[] = []
  for (const { answer, question, provider, model, searches } of answers) {
    const seed = match(question)
    if (!seed) continue
    const google = provider === 'google_ai_overview' || provider === 'google_ai_mode'
    const source = google ? 'serp_related' : 'fanout'
    const prompt = question.replace(/\s+/gu, ' ').trim().slice(0, 400).toWellFormed()
    for (const phrase of searches)
      (google ? related : fanout).push({
        phrase,
        provenance: { source, seed, provider, model, prompt, answer },
      })
  }
  return { fanout, related }
}

// Local collection and its provenance. Only saved results for matching
// keywords contribute related searches. Fresh metrics remain reusable
// across all candidates, including those from other sources.
async function localSources(tx: Tx, s: Scope, actor: Principal, run: Run, seeds: string[]) {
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
  const since = Date.now() - reuseAge
  const reuse = saved.flatMap((k) => {
    const fetched = k.fetched_at ?? k.observed_at
    if (!k.observed_at || !fetched || fetched <= since) return []
    return metricInput(fold(k.phrase), k.phrase, k.metrics, k.observed_at, fetched) ?? []
  })
  if (reuse.length)
    await store.upsertMetrics(tx, s.site, market, language, reuse, {
      onlyMissing: actor.kind !== 'session',
    })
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
  const related: Found[] = pages.flatMap((page) => {
    const seed = seedOf.get(page.keyword_id) ?? ''
    return [...page.questions, ...page.related].map((phrase) => ({
      phrase,
      provenance: { source: 'serp_related', seed },
    }))
  })
  const answers = await answerSearches(tx, s.site, run, match)
  related.push(...answers.related)
  const count = (items: Found[]) => merge([], items, language).rows.length
  return {
    found: [...savedFound, ...queries, ...titles, ...related, ...answers.fanout],
    sources: {
      saved: done(savedFound.length),
      ...(answers.fanout.length && { fanout: done(count(answers.fanout)) }),
      search_console:
        search === null
          ? unavailable('module_off')
          : !search.rows.length
            ? unavailable('not_stored')
            : done(queries.length),
      audit: done(titles.length),
      serp_related: related.length ? done(count(related)) : unavailable('not_stored'),
    },
    gatewaySupported: lang !== null,
  }
}

// A program that lost the answer asks again within minutes.
const repeatTime = 600000
export function discoveryRuns(db: Database, deps: Pick<DiscoveryDeps, 'autocomplete'>) {
  // Free local sources run inside the request. Google suggestions follow in
  // the worker, delivered in the same transaction.
  async function collect(
    tx: Tx,
    s: Scope,
    actor: Principal,
    queue: Database['queue'],
    run: Run,
    seeds: string[],
  ) {
    const { found, sources, gatewaySupported } = await localSources(tx, s, actor, run, seeds)
    const config = deps.autocomplete()
    const supported =
      !!config && ('direct' in config || gatewaySupported) && (await suggestions.state(tx)).enabled
    // Without a running service nobody would look the suggestions up. The run is then
    // complete with the sources of this installation.
    const service = supported ? await marketServiceState(db, tx) : undefined
    const usable =
      supported &&
      (service === undefined ||
        service === 'ready' ||
        (service === 'missing' &&
          'direct' in config &&
          !db.serviceMode?.startsWith('connect-') &&
          (await installation.freeResearchRunning(tx))))
    const pending = usable
      ? { state: 'queued', found: 0, done: 0, total: 0, issue: null }
      : unavailable(supported ? 'busy' : 'not_configured')
    const { rows, rejected } = merge(seeds, found, run.language)
    await store.countRejected(tx, s.site, run.id, rejected)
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
    const stored = (await store.runById(tx, s.site, run.id))!
    await enrichFor(actor, tx, s, stored, Date.now())
    const fresh = await store.runById(tx, s.site, run.id)
    return summary(s, fresh!, await store.busy(tx, s.site, run.id))
  }

  const cleanSeeds = (seeds: string[], language: Run['language']) => {
    const { rows, rejected } = merge(seeds, [], language)
    if (!rows.length) {
      const reason = Object.entries(rejected).find(([, count]) => count > 0)?.[0] ?? 'empty'
      throw new Fault('invalid_request', { fields: [{ path: 'seeds', issue: 'seed_' + reason }] })
    }
    return { phrases: rows.map((r) => r.phrase), rejected }
  }
  function create(actor: Principal, site: WorkspaceId, raw: unknown) {
    const input = CreateRun.parse(raw)
    return moduleCommand('keywords', db, actor, site, async (tx, s, queue) => {
      const { phrases: seeds, rejected } = cleanSeeds(input.seeds, input.language)
      const groups = input.groups?.length ? [...new Set(input.groups)] : defaultGroups
      const wanted = { seeds, market: input.market, language: input.language, groups }
      if (actor.kind !== 'session') {
        const known = await store.recentRun(tx, s.site, wanted, Date.now() - repeatTime)
        if (known !== null) {
          const run = await findRun(tx, s, known)
          return summary(s, run, await store.busy(tx, s.site, run.id))
        }
      }
      const run = await store.createRun(tx, s, { ...wanted, sources: {} }, Date.now())
      await store.countRejected(tx, s.site, run.id, rejected)
      return collect(tx, s, actor, queue, run, seeds)
    })
  }

  function extend(actor: Principal, site: WorkspaceId, number: number, raw: unknown) {
    const input = ExtendRun.parse(raw)
    return moduleCommand('keywords', db, actor, site, async (tx, s, queue) => {
      const run = await findRun(tx, s, number)
      const known = new Set(run.seeds.map(fold))
      const { phrases, rejected } = cleanSeeds(input.seeds, run.language)
      await store.countRejected(tx, s.site, run.id, rejected)
      const added = phrases.filter((p) => !known.has(fold(p)))
      if (!added.length)
        return summary(s, await findRun(tx, s, number), await store.busy(tx, s.site, run.id))
      if (run.seeds.length + added.length > runLimits.seeds * 5) throw new Fault('limit_reached')
      const seeds = [...run.seeds, ...added]
      await store.updateRun(tx, s.site, run.id, { seeds }, Date.now())
      return collect(tx, s, actor, queue, { ...run, seeds }, added)
    })
  }

  // Pinned runs first, then the newest. Without a query: the first 100.
  function list(actor: Principal, site: WorkspaceId, query: RunListQuery = { pageSize: 100 }) {
    const { page, pageSize, text } = RunListQuery.parse(query)
    return moduleQuery('keywords', db, actor, site, RunList, async (tx, s) => {
      const listed = await store.listRuns(tx, s.site, page, pageSize, text)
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

  // The ID behind the number of a research in the trash.
  function deletedRun(actor: Principal, site: WorkspaceId, number: number) {
    return moduleCommand('keywords', db, actor, site, async (tx) => {
      const id = await store.deletedRun(tx, RunNumber.parse(number))
      if (id === null) throw new Fault('not_found')
      return id
    })
  }

  function update(actor: Principal, site: WorkspaceId, number: number, raw: unknown) {
    const change = UpdateRun.parse(raw)
    return moduleCommand('keywords', db, actor, site, async (tx, s) => {
      const run = await findRun(tx, s, number)
      if (change.pinned && !run.pinned && (await store.pinnedRuns(tx, s.site)) >= runLimits.pinned)
        throw new Fault('limit_reached')
      await store.labelRun(tx, s.site, run.id, change)
      return summary(s, await findRun(tx, s, number), await store.busy(tx, s.site, run.id))
    })
  }

  // Puts a run with its candidates, orders and topics into the trash. A run with
  // open work or an open hold stays (conflict).
  function remove(actor: Principal, site: WorkspaceId, number: number) {
    return moduleCommand('keywords', db, actor, site, async (tx, s) => {
      if (!(await settings.preferences(tx, s)).canManage) throw new Fault('forbidden')
      const entry = await trash.put(tx, s, 'research.run', (await findRun(tx, s, number)).id)
      if ('error' in entry) throw new Fault(entry.error)
      return { deleted: true as const, trash: entry.id }
    })
  }

  return { create, extend, list, get, deletedRun, update, remove }
}
