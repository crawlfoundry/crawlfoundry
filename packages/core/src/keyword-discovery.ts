import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  Candidate,
  CandidateDetail,
  CandidatePage,
  CompetitorSuggestions,
  ConfirmDiscovery,
  CreateRun,
  DiscoveryBudget,
  DiscoveryOrder,
  DiscoveryOrderId,
  DiscoveryOrders,
  DiscoveryReceipt,
  DiscoverySource,
  ExtendRun,
  FanoutMatrix,
  FanoutModels,
  LiveSuggest,
  type LiveSuggestions,
  RunList,
  RunListQuery,
  type RunListItem,
  RunSummary,
  SaveCandidates,
  SavedCandidates,
  SearchConsoleStarts,
  Topics,
  runLimits,
  type SourceProgress,
} from '@crawlfoundry/contracts/keyword-discovery'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { ImportKeywords, Intent, Phrase, importLimit } from '@crawlfoundry/contracts/keywords'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import {
  keywordDiscovery as store,
  keywords,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { checkQuietPurchase } from './account.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { importKeywords } from './keywords.ts'
import type { AutocompleteConfig } from './providers/autocomplete.ts'
import type { InstallationProfile, ProviderScope } from './provider-settings.ts'
import type { Transport } from './providers/provider-http.ts'
import type { VisibilityMeter } from './providers/visibility-providers.ts'
import { fanoutModels, queryOrigin } from './keyword-discovery-fanout.ts'
import { candidateDetail, receiptOf } from './keyword-discovery-detail.ts'
import {
  defaultGroups,
  fold,
  matchesSeed,
  merge,
  opportunity,
  questionOf,
  type Found,
} from './keyword-discovery-text.ts'
import {
  cacheDays,
  cacheKey,
  localMatches,
  lookupSuggestions,
  matchesQuery,
  searchProvenance,
  titlePhrases,
} from './keyword-discovery-sources.ts'
import {
  candidateFilter,
  csv,
  enrich,
  metricInput,
  purchasedReading,
  refreshEnrichment,
  stale,
  toCandidate,
} from './keyword-discovery-enrich.ts'
import { applyRows, budgetOf, discoveryQuotes } from './keyword-discovery-quote.ts'
import { logEvent } from './log.ts'

export { metricInput, purchasedReading, csv } from './keyword-discovery-enrich.ts'
export { discoveryPrice } from './keyword-discovery-quote.ts'

const day = 86400000
// Platforms are no competitors: social networks, video and image sites,
// marketplaces, directories and encyclopedias. Subdomains count as well.
const platformHosts = [
  'facebook.com',
  'instagram.com',
  'youtube.com',
  'tiktok.com',
  'pinterest.com',
  'pinterest.de',
  'linkedin.com',
  'x.com',
  'twitter.com',
  'reddit.com',
  'wikipedia.org',
  'amazon.de',
  'amazon.com',
  'ebay.de',
  'ebay.com',
  'pexels.com',
  'unsplash.com',
  'shutterstock.com',
  'istockphoto.com',
  'gettyimages.com',
  'gettyimages.de',
  'adobe.com',
  'google.com',
  'google.de',
  'yelp.com',
  'yelp.de',
  'gelbeseiten.de',
  'dasoertliche.de',
  'flickr.com',
  'behance.net',
  'vimeo.com',
  'quora.com',
]
// Live suggestions per person and minute, and the longest wait for the
// installation-wide Google pace before a live request gives up.
const livePerMinute = 30
const livePatience = 2000
// One Google suggestion request per 250 ms for the whole installation.
export const suggestionGap = 250

export type DiscoveryDeps = {
  profile: () => InstallationProfile
  autocomplete: () => AutocompleteConfig | undefined
  meter: VisibilityMeter
  // Sales channel of the workspace. Without Connect it is self-hosted.
  channel?: (scope: ProviderScope) => RateCard['channel']
  // Recorded transports for tests. Production uses the real HTTPS clients.
  send?: { dataforseo?: Transport; autocomplete?: Transport; ai?: Transport } | undefined
}

type Run = store.RunRow
const RunNumber = z.int().min(1).max(2147483647)

async function findRun(tx: Tx, s: Scope, number: number) {
  const run = await store.runByNumber(tx, s.site, RunNumber.parse(number))
  if (!run) throw new Fault('not_found')
  return run
}

function progress(source: string, value: unknown): SourceProgress | null {
  const parsed = z
    .object({
      state: z.string(),
      found: z.int().optional(),
      done: z.int().optional(),
      total: z.int().optional(),
      issue: z.string().nullable().optional(),
    })
    .safeParse(value)
  if (!parsed.success || !DiscoverySource.safeParse(source).success) return null
  return {
    source: source as SourceProgress['source'],
    state: parsed.data.state as SourceProgress['state'],
    found: parsed.data.found ?? 0,
    done: parsed.data.done ?? 0,
    total: parsed.data.total ?? 0,
    issue: (parsed.data.issue ?? null) as SourceProgress['issue'],
  }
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
    sources: Object.entries(run.sources).flatMap(([k, v]) => progress(k, v) ?? []),
    createdAt: run.created_at,
    updatedAt: run.updated_at,
  })
}
function order(run: Run, t: store.TaskRow): DiscoveryOrder {
  return DiscoveryOrder.parse({
    id: t.id as DiscoveryOrder['id'],
    run: run.number,
    kind: t.kind as DiscoveryOrder['kind'],
    state: t.state,
    maximumCents: t.maximum_cents,
    chargedCents: t.charged_cents,
    heldCents: t.held_cents,
    heldUntil: t.held_cents > 0 ? t.held_until : null,
    found: t.found,
    createdAt: t.created_at,
    acceptedAt: t.accepted_at,
    finishedAt: t.finished_at,
    issue: t.issue,
    canCancel: t.can_cancel,
  })
}

export function keywordDiscoveryService(db: Database, deps: DiscoveryDeps) {
  const now = () => Date.now()
  const quotes = discoveryQuotes(db, deps)

  // Free local sources run inside the request. Google suggestions follow in
  // the worker, delivered in the same transaction.
  async function collect(
    tx: Tx,
    s: Scope,
    queue: Database['queue'],
    run: Run,
    seeds: string[],
    groups: string[],
  ) {
    const language = run.language
    const found: Found[] = []
    const sources: Record<string, unknown> = {}
    const lang = language === 'de' || language === 'en' ? language : null
    const saved = lang ? await store.savedKeywords(tx, s.site, run.market, lang) : []
    const savedFound = localMatches(
      seeds,
      language,
      saved.map((k) => k.phrase),
      'saved',
    )
    found.push(...savedFound)
    sources.saved = { state: 'done', found: savedFound.length, done: 1, total: 1, issue: null }
    // Fresh saved readings become reusable discovery metrics at no cost.
    const reuse = saved.flatMap((k) =>
      k.observed_at && k.observed_at > now() - 30 * day
        ? (metricInput(fold(k.phrase), k.phrase, k.metrics, k.observed_at) ?? [])
        : [],
    )
    if (reuse.length) await store.upsertMetrics(tx, s.site, run.market, run.language, reuse)
    // Search Console queries that match a seed, with their clicks,
    // impressions, average position and best page.
    const search = await store.searchQueries(tx, s.site)
    const gscFound = (search?.rows ?? []).flatMap((row) => {
      const seed = seeds.find((x) => matchesQuery(row.name, x, language))
      return seed ? [{ phrase: row.name, provenance: searchProvenance(row, seed) }] : []
    })
    found.push(...gscFound)
    sources.search_console =
      search === null
        ? { state: 'unavailable', found: 0, done: 0, total: 0, issue: 'module_off' }
        : !search.rows.length
          ? { state: 'unavailable', found: 0, done: 0, total: 0, issue: 'not_stored' }
          : { state: 'done', found: gscFound.length, done: 1, total: 1, issue: null }
    const titles = titlePhrases(await store.auditTitles(tx, s.site))
    const auditFound = localMatches(seeds, language, titles, 'audit')
    found.push(...auditFound)
    sources.audit = { state: 'done', found: auditFound.length, done: 1, total: 1, issue: null }
    // "People also ask" and related searches of stored result pages of saved
    // keywords that match a seed. Pages fetched before 2026-12 carry neither.
    const matched = saved.flatMap((k) => {
      const seed = seeds.find((x) => matchesSeed(k.phrase, x, language))
      return seed ? [{ id: k.id, seed }] : []
    })
    const pages = await store.serpPhrases(
      tx,
      s.site,
      matched.slice(0, 2000).map((m) => m.id),
    )
    const seedOf = new Map(matched.map((m) => [m.id, m.seed]))
    const serpFound: Found[] = pages.flatMap((page) => {
      const seed = seedOf.get(page.keyword_id) ?? ''
      return [...page.questions, ...page.related].map((phrase) => ({
        phrase,
        provenance: { source: 'serp_related', seed },
      }))
    })
    found.push(...serpFound)
    sources.serp_related = pages.some((p) => p.questions.length || p.related.length)
      ? { state: 'done', found: serpFound.length, done: 1, total: 1, issue: null }
      : { state: 'unavailable', found: 0, done: 0, total: 0, issue: 'not_stored' }
    const config = deps.autocomplete()
    const usable = !!config && ('direct' in config || lang !== null)
    for (const source of ['autocomplete', 'questions'])
      sources[source] = usable
        ? { state: 'queued', found: 0, done: 0, total: 0, issue: null }
        : { state: 'unavailable', found: 0, done: 0, total: 0, issue: 'not_configured' }
    const { rows } = merge(seeds, found)
    await store.upsertCandidates(
      tx,
      s.site,
      run.id,
      rows.map((r) => ({
        key: r.key,
        phrase: r.phrase,
        words: r.words,
        question: questionOf(r.phrase, language),
        sources: [...new Set(r.provenance.map((p) => p.source))],
        provenance: r.provenance,
      })),
      now(),
      runLimits.candidates,
    )
    await store.updateRun(tx, s.site, run.id, { sources }, now())
    if (usable) {
      const id = randomUUID()
      await store.insertTask(
        tx,
        s,
        { id, run: run.id, kind: 'collect', plan: { seeds, groups }, maximumCents: 0, expiresAt: null },
        now(),
      )
      await store.enqueue(tx, queue, { id, workspaceId: s.site, organizationId: s.org })
    }
    const fresh = (await store.runById(tx, s.site, run.id))!
    await enrich(tx, s, fresh, now())
  }

  function create(actor: Principal, site: WorkspaceId, raw: unknown) {
    const input = CreateRun.parse(raw)
    return moduleCommand('keywords', db, actor, site, async (tx, s, queue) => {
      const seeds = merge(input.seeds, []).rows.map((r) => r.phrase)
      const groups = input.groups?.length ? [...new Set(input.groups)] : defaultGroups
      const run = await store.createRun(
        tx,
        s,
        { seeds, market: input.market, language: input.language, groups, sources: {} },
        now(),
      )
      await collect(tx, s, queue, run, seeds, groups)
      const fresh = await store.runById(tx, s.site, run.id)
      return summary(s, fresh!, await store.busy(tx, s.site, run.id))
    })
  }

  function extend(actor: Principal, site: WorkspaceId, number: number, raw: unknown) {
    const input = ExtendRun.parse(raw)
    return moduleCommand('keywords', db, actor, site, async (tx, s, queue) => {
      const run = await findRun(tx, s, number)
      const known = new Set(run.seeds.map(fold))
      const added = merge(input.seeds, [])
        .rows.map((r) => r.phrase)
        .filter((p) => !known.has(fold(p)))
      if (!added.length) return summary(s, run, await store.busy(tx, s.site, run.id))
      if (run.seeds.length + added.length > runLimits.seeds * 5) throw new Fault('limit_reached')
      await store.updateRun(tx, s.site, run.id, { seeds: [...run.seeds, ...added] }, now())
      await collect(tx, s, queue, { ...run, seeds: [...run.seeds, ...added] }, added, run.groups)
      return summary(s, (await store.runById(tx, s.site, run.id))!, await store.busy(tx, s.site, run.id))
    })
  }

  // Runs newest first. Without a query: the first 100.
  function list(actor: Principal, site: WorkspaceId, query: RunListQuery = { pageSize: 100 }) {
    const { page, pageSize } = RunListQuery.parse(query)
    return moduleQuery('keywords', db, actor, site, RunList, async (tx, s) => {
      const listed = await store.listRuns(tx, s.site, page, pageSize)
      const busy = new Set(
        listed.runs.length
          ? await store.busyRuns(
              tx,
              s.site,
              listed.runs.map((r) => r.id),
            )
          : [],
      )
      return {
        workspaceId: s.site,
        page,
        pageSize,
        total: listed.total,
        runs: listed.runs.map((run) => {
          const { sources, ...rest } = summary(s, run, busy.has(run.id))
          void sources
          return {
            ...rest,
            spentCents: run.spent_cents,
            purchases: run.purchases.filter((k) =>
              ['metrics', 'related', 'competitor', 'fanout'].includes(k),
            ) as RunListItem['purchases'],
            sources: run.found.flatMap((x) => {
              const source = DiscoverySource.safeParse(x.source).data
              return source && x.found > 0 ? [{ source, found: x.found }] : []
            }),
          }
        }),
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
      const outcome = await store.deleteRun(tx, s, RunNumber.parse(number))
      if (outcome === 'not_found') throw new Fault('not_found')
      if (outcome === 'busy') throw new Fault('conflict')
      return { deleted: true as const }
    })
  }

  // Reads a run after its stored enrichment is current. A change since the
  // last refresh (new candidates, saved keywords, six hours) refreshes once.
  async function current<S extends z.ZodType>(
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
      z.object({ id: z.uuid(), stale: z.boolean() }),
      async (tx, s) => {
        const run = await findRun(tx, s, number)
        return { id: run.id, stale: stale(run, now()) }
      },
    )
    if (state.stale) await refreshEnrichment(db, actor, site, state.id, now())
    return moduleQuery('keywords', db, actor, site, schema, async (tx, s) =>
      load(tx, s, await findRun(tx, s, number)),
    )
  }

  function candidates(actor: Principal, site: WorkspaceId, number: number, raw: unknown) {
    const query = candidateFilter(raw)
    return current(actor, site, number, CandidatePage, async (tx, s, run) => {
      const page = await store.candidatePage(tx, s.site, run, query)
      const sources = Object.fromEntries(
        DiscoverySource.options.map((k) => [k, page.sources[k] ?? 0]),
      ) as Record<string, number>
      // Purchases that delivered candidates, newest first.
      const purchases = (await store.tasks(tx, s.site, run.id))
        .filter((t) => t.kind === 'related' || t.kind === 'competitor' || t.kind === 'fanout')
        .sort((a, b) => b.created_at - a.created_at)
      const delivered = new Map(page.orders.map((o) => [o.id, o.count]))
      const orders = purchases.flatMap((t) =>
        delivered.has(t.id)
          ? [{ id: t.id as DiscoveryOrderId, kind: t.kind as 'related', count: delivered.get(t.id)! }]
          : [],
      )
      return {
        run: run.number,
        total: page.total,
        page: query.page,
        pageSize: query.pageSize,
        rows: page.rows.map(toCandidate),
        counts: {
          tabs: page.tabs,
          sources,
          intents: Object.fromEntries(Intent.options.map((k) => [k, page.intents[k] ?? 0])) as Record<
            Intent,
            number
          >,
          orders,
        },
        terms: page.terms,
        questions: page.questions,
      }
    })
  }

  function detail(actor: Principal, site: WorkspaceId, number: number, raw: unknown) {
    return current(actor, site, number, CandidateDetail, (tx, s, run) =>
      candidateDetail(tx, s, run, raw),
    )
  }

  function receipt(actor: Principal, site: WorkspaceId, number: number, id: string) {
    const orderId = DiscoveryOrderId.parse(id)
    return moduleQuery('keywords', db, actor, site, DiscoveryReceipt, async (tx, s) => {
      const run = await findRun(tx, s, number)
      const t = await store.task(tx, s.site, orderId)
      if (!t || t.run_id !== run.id || t.kind === 'collect') throw new Fault('not_found')
      return receiptOf(run, t)
    })
  }

  function topics(actor: Principal, site: WorkspaceId, number: number) {
    return current(actor, site, number, Topics, async (tx, s, run) => {
      const stored = await store.topics(tx, s.site, run)
      return {
        run: run.number,
        unassigned: stored.unassigned,
        topics: stored.topics.map((t) => ({
          id: t.id,
          name: t.name.slice(0, 120),
          count: t.members,
          volume: t.measured ? t.volume : null,
          difficulty: t.difficulty,
          measured: t.measured,
          opportunity: opportunity({
            volume: t.measured ? t.volume : null,
            difficulty: t.difficulty,
            position: t.best,
          }),
          examples: t.examples,
        })),
      }
    })
  }

  function fanout(actor: Principal, site: WorkspaceId, number: number) {
    return moduleQuery('keywords', db, actor, site, FanoutMatrix, async (tx, s) => {
      const run = await findRun(tx, s, number)
      const cells = await store.fanoutCells(tx, s.site, run.id)
      const models: { provider: string; model: string }[] = []
      const prompts: { id: number; text: string; seed: string }[] = []
      const modelIndex = (p: string, m: string) => {
        let i = models.findIndex((x) => x.provider === p && x.model === m)
        if (i < 0) i = models.push({ provider: p, model: m }) - 1
        return i
      }
      const promptIndex = (text: string, seed: string) => {
        let i = prompts.findIndex((x) => x.text === text)
        if (i < 0) i = prompts.push({ id: prompts.length, text, seed }) - 1
        return i
      }
      const queries = new Map<
        string,
        {
          key: string
          origin: 'observed' | 'stated'
          query: string
          seen: { prompt: number; model: number }[]
        }
      >()
      const out = cells.map((c) => {
        const prompt = promptIndex(c.prompt, c.seed)
        const model = modelIndex(c.provider, c.model)
        // Observed and stated queries stay apart, also for the same phrase.
        const origin = c.state === 'stated' ? 'stated' : 'observed'
        for (const q of c.queries) {
          const key = fold(q)
          if (!key) continue
          const entry = queries.get(origin + ' ' + key) ?? { key, origin, query: q, seen: [] }
          if (!entry.seen.some((x) => x.prompt === prompt && x.model === model))
            entry.seen.push({ prompt, model })
          queries.set(origin + ' ' + key, entry)
        }
        return { prompt, model, state: c.state, queries: c.queries.length }
      })
      const volumes = await store.volumes(tx, s.site, run, [
        ...new Set([...queries.values()].map((q) => q.key)),
      ])
      return {
        run: run.number,
        models,
        prompts,
        cells: out,
        queries: [...queries.values()].flatMap((q) => {
          const phrase = Candidate.shape.phrase.safeParse(q.query)
          if (!phrase.success) return []
          const volume = volumes.get(q.key) ?? null
          return [{ ...q, query: phrase.data, hasVolume: volume !== null && volume > 0, volume }]
        }),
      }
    })
  }

  function orders(actor: Principal, site: WorkspaceId, number: number) {
    return moduleQuery('keywords', db, actor, site, DiscoveryOrders, async (tx, s) => {
      const run = await findRun(tx, s, number)
      return {
        run: run.number,
        orders: (await store.tasks(tx, s.site, run.id))
          .filter((t) => t.kind !== 'collect')
          .map((t) => order(run, t)),
      }
    })
  }

  function confirm(
    actor: Principal,
    site: WorkspaceId,
    number: number,
    key: string,
    raw: unknown,
    quietCents?: number,
  ) {
    if (actor.kind !== 'session') throw new Fault('forbidden')
    const consent = ConfirmDiscovery.parse(raw)
    const idem = z.uuid().parse(key)
    return moduleCommand('keywords', db, actor, site, async (tx, s, queue) => {
      const run = await findRun(tx, s, number)
      const t = await store.task(tx, s.site, consent.id)
      if (!t || t.run_id !== run.id || t.kind === 'collect') throw new Fault('not_found')
      if (t.state === 'quoted' && quietCents !== undefined) {
        if (quietCents !== t.maximum_cents) throw new Fault('conflict')
        await checkQuietPurchase(tx, quietCents, t.maximum_cents)
      }
      // A changed tariff since the quote never buys at the old price.
      const tariff = quotes.tariff(t.plan.meter === 'dataforseo' ? 'dataforseo' : 'ai')
      if (t.state === 'quoted' && (!tariff || tariff.priceVersion !== t.plan.priceVersion))
        throw new Fault('conflict')
      const decision = await store.admit(tx, s, t.id, idem, consent.maximumCents, consent.priceVersion)
      if (decision === 'not_found') throw new Fault('not_found')
      if (decision === 'limit') throw new Fault('limit_reached')
      if (decision === 'channel') throw new Fault('unavailable')
      if (decision === 'conflict' || decision === 'expired') throw new Fault('conflict')
      if (decision === 'ok')
        await store.enqueue(tx, queue, { id: t.id, workspaceId: s.site, organizationId: s.org })
      return order(run, (await store.task(tx, s.site, t.id))!)
    })
  }

  // Selectable fanout models. Members see names and maximums, never keys.
  function models(actor: Principal, site: WorkspaceId) {
    return moduleQuery('keywords', db, actor, site, FanoutModels, () =>
      Promise.resolve({
        models: fanoutModels(deps.profile()).map((m) => ({
          label: m.label,
          provider: m.provider,
          model: m.model,
          maximumCents: m.maximumCents,
          exposesQueries: queryOrigin(m.provider, m.model).startsWith('observed'),
          queryOrigin: queryOrigin(m.provider, m.model),
        })),
      }),
    )
  }
  // Free starting points without a seed: the Search Console queries with the
  // most clicks and those on positions 8 to 20.
  function starts(actor: Principal, site: WorkspaceId) {
    return moduleQuery('keywords', db, actor, site, SearchConsoleStarts, async (tx, s) => {
      const search = await store.searchQueries(tx, s.site)
      const rows = (search?.rows ?? []).flatMap((r) => {
        const phrase = Phrase.safeParse(r.name.replace(/["“”]/gu, '').trim()).data
        return phrase
          ? [
              {
                phrase,
                clicks: Math.max(0, Math.round(r.clicks)),
                impressions: Math.max(0, Math.round(r.impressions)),
                position:
                  r.position !== null && r.position >= 1
                    ? Math.min(1000, Math.round(r.position * 10) / 10)
                    : null,
                page: r.page ? r.page.slice(0, 1100) : null,
              },
            ]
          : []
      })
      const top = [...rows]
        .sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions)
        .filter((r) => r.clicks > 0 || r.impressions > 0)
        .slice(0, 25)
      const near = rows
        .filter((r) => r.position !== null && r.position >= 8 && r.position <= 20)
        .sort((a, b) => b.impressions - a.impressions || b.clicks - a.clicks)
        .slice(0, 25)
      return {
        source: rows.length ? ('search_console' as const) : ('none' as const),
        fetchedAt: rows.length ? (search?.fetchedAt ?? null) : null,
        period: rows.length ? (search?.period ?? null) : null,
        queries: rows.length,
        top,
        near,
      }
    })
  }

  // Known competitors of the website from data already stored. Free.
  function competitors(actor: Principal, site: WorkspaceId) {
    return moduleQuery('keywords', db, actor, site, CompetitorSuggestions, async (tx, s) => ({
      domain: s.domain,
      competitors: (await store.competitorSuggestions(tx, s.site, s.domain, platformHosts, 50)).flatMap(
        (r) => {
          const domain = WebsiteDomain.safeParse(r.domain).data
          if (!domain) return []
          return [
            {
              domain,
              label: r.label,
              origins: r.origins as CompetitorSuggestions['competitors'][number]['origins'],
              keywords: r.keywords,
              shared: r.shared,
              best: r.best,
              analyzedAt: r.analyzed && /^\d{4}-\d{2}-\d{2}$/.test(r.analyzed) ? r.analyzed : null,
            },
          ]
        },
      ),
    }))
  }

  function budget(actor: Principal, site: WorkspaceId) {
    return moduleQuery('keywords', db, actor, site, DiscoveryBudget, (tx, s) => budgetOf(tx, s))
  }

  // Live suggestions while typing: base autocomplete only, cached for 7 days
  // installation-wide, 30 lookups per person and minute and one shared pace
  // for the whole installation.
  async function live(actor: Principal, site: WorkspaceId, raw: unknown): Promise<LiveSuggestions> {
    const input = LiveSuggest.parse(raw)
    const config = deps.autocomplete()
    if (!config) throw new Fault('unavailable')
    const key = cacheKey(config, input.phrase, input.language, input.market)
    const hit = await moduleCommand('keywords', db, actor, site, async (tx, s) => {
      const found = await store.cached(tx, key, now() - cacheDays * day)
      if (found) return { found }
      if (!(await store.takeUsage(tx, s, livePerMinute, 'live')))
        throw new Fault('rate_limited', { retryAfter: 60 })
      const wait = await store.takeSlot(tx, suggestionGap, livePatience)
      if (wait === null) throw new Fault('rate_limited', { retryAfter: 1 })
      return { wait }
    })
    if ('found' in hit) return { suggestions: hit.found.slice(0, 20), cached: true }
    if (hit.wait > 0) await new Promise((resolve) => setTimeout(resolve, hit.wait))
    let suggestions: string[]
    try {
      suggestions = await lookupSuggestions(
        config,
        input.phrase,
        input.language,
        input.market,
        deps.send?.autocomplete,
      )
    } catch {
      // The lookup error can carry the address of a gateway. Only the event is logged.
      logEvent('warn', 'discovery.live_lookup_failed')
      throw new Fault('unavailable')
    }
    await db.entry((tx) => store.cache(tx, key, suggestions, now()))
    return { suggestions: suggestions.slice(0, 20), cached: false }
  }

  // Saves candidates through the existing keyword import, 200 at a time.
  async function save(actor: Principal, site: WorkspaceId, number: number, raw: unknown) {
    const input = SaveCandidates.parse(raw)
    const { run, rows } = await moduleQuery(
      'keywords',
      db,
      actor,
      site,
      z.object({ run: z.custom<Run>(), rows: z.array(z.custom<store.CandidateRow>()) }),
      async (tx, s) => {
        const run = await findRun(tx, s, number)
        return { run, rows: await store.candidatesByKey(tx, s.site, run, [...new Set(input.keys)]) }
      },
    )
    if (rows.length !== new Set(input.keys).size) throw new Fault('not_found')
    if (run.language !== 'de' && run.language !== 'en')
      return SavedCandidates.parse({
        added: 0,
        existing: 0,
        skipped: rows.length,
        reason: 'language_unsupported',
        measured: 0,
      })
    let added = 0
    let existing = 0
    let measured = 0
    const origin = (sources: string[]) =>
      sources.includes('search_console')
        ? 'search_console'
        : sources.includes('audit')
          ? 'audit'
          : sources.includes('competitor')
            ? 'domains'
            : sources.includes('autocomplete') || sources.includes('questions')
              ? 'autocomplete'
              : 'manual'
    const groups = new Map<string, store.CandidateRow[]>()
    for (const row of rows) {
      const o = origin(row.sources)
      groups.set(o, [...(groups.get(o) ?? []), row])
    }
    for (const [source, members] of groups)
      for (let i = 0; i < members.length; i += importLimit) {
        const batch = members.slice(i, i + importLimit)
        const request = (withMetrics: boolean) =>
          ImportKeywords.parse({
            market: run.market,
            language: run.language,
            device: 'desktop',
            location: null,
            engine: 'google',
            source,
            list: input.list,
            tracked: input.tracked,
            maximumCents: 0,
            entries: batch.map((r) => {
              const metrics = withMetrics ? purchasedReading(r) : null
              return metrics
                ? { phrase: r.phrase, topic: null, metrics }
                : { phrase: r.phrase, topic: null }
            }),
          })
        const withMetrics = batch.filter((r) => purchasedReading(r)).length
        // A keyword with a newer or conflicting reading keeps its timeline:
        // the batch is saved again without readings.
        const result = await importKeywords(db, actor, site, request(true)).catch(
          async (error: unknown) => {
            if (!withMetrics || !(error instanceof Fault) || error.code !== 'conflict') throw error
            return { ...(await importKeywords(db, actor, site, request(false))), unmeasured: true }
          },
        )
        if (!('unmeasured' in result)) measured += withMetrics
        added += result.changed
        existing += batch.length - result.changed
      }
    // The saved state of the run changed. Its enrichment refreshes on the next read.
    await moduleCommand('keywords', db, actor, site, (tx, s) =>
      store.updateRun(tx, s.site, run.id, {}, now()),
    )
    return SavedCandidates.parse({ added, existing, skipped: 0, reason: null, measured })
  }

  async function exportCsv(actor: Principal, site: WorkspaceId, number: number, raw: unknown) {
    const query = candidateFilter({ ...(raw as object), page: 1, pageSize: runLimits.pageSize })
    const rows = await current(
      actor,
      site,
      number,
      z.array(z.custom<store.CandidateRow>()),
      async (tx, s, run) => {
        const selected = await store.candidateList(tx, s.site, run, query)
        const allowed = await keywords.discoveryExportKeys(
          tx,
          s,
          run.id,
          selected.map((row) => row.key),
        )
        return selected.filter((row) => allowed.has(row.key))
      },
    )
    return csv(rows.map(toCandidate))
  }

  return {
    create,
    extend,
    list,
    get,
    remove,
    candidates,
    detail,
    topics,
    fanout,
    orders,
    quote: quotes.quote,
    preview: quotes.preview,
    price: quotes.price,
    receipt,
    confirm,
    budget,
    models,
    starts,
    competitors,
    live,
    save,
    exportCsv,
    applyRows,
  }
}
export type KeywordDiscovery = ReturnType<typeof keywordDiscoveryService>
