import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  Candidate,
  CandidatePage,
  CandidateQuery,
  ConfirmDiscovery,
  CreateRun,
  DiscoveryBudget,
  DiscoveryOrder,
  DiscoveryOrders,
  DiscoveryQuote,
  DiscoverySource,
  ExtendRun,
  FanoutMatrix,
  FanoutModels,
  LiveSuggest,
  type LiveSuggestions,
  QuoteDiscovery,
  RunList,
  RunSummary,
  SaveCandidates,
  SavedCandidates,
  SetDiscoveryBudget,
  Topics,
  runLimits,
  type CandidateMetrics,
  type DiscoveryLanguage,
  type SourceProgress,
} from '@crawlfoundry/contracts/keyword-discovery'
import { DomainKeyword } from '@crawlfoundry/contracts/market-snapshots'
import { ImportKeywords, importLimit } from '@crawlfoundry/contracts/keywords'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import {
  keywordDiscovery as store,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { importKeywords } from './keywords.ts'
import { ceilingCents, purchaseCost } from './pricing.ts'
import { decimal } from './amount.ts'
import { products } from './providers/dataforseo-products.ts'
import { maximumUsd, type DiscoveryRequest } from './providers/dataforseo-discovery.ts'
import type { AutocompleteConfig } from './providers/autocomplete.ts'
import type { InstallationProfile } from './provider-settings.ts'
import type { Transport } from './providers/provider-http.ts'
import type { VisibilityMeter } from './providers/visibility-providers.ts'
import { exposing, fanoutModels } from './keyword-discovery-fanout.ts'
import {
  cluster,
  defaultGroups,
  fanoutPrompts,
  fold,
  frequentTerms,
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
  mainToken,
  readingMetrics,
  titleSegments,
} from './keyword-discovery-sources.ts'

const day = 86400000
const quoteMinutes = 10
export type DiscoveryDeps = {
  profile: () => InstallationProfile
  autocomplete: () => AutocompleteConfig | undefined
  meter: VisibilityMeter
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
    sources: Object.entries(run.sources).flatMap(([k, v]) => progress(k, v) ?? []),
    createdAt: run.created_at,
    updatedAt: run.updated_at,
  })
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
    measuredAt: row.measured_at,
  }
}
export function metricInput(key: string, phrase: string, stats: unknown, measuredAt: number) {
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
    trend: value.trend,
    measuredAt,
  } satisfies store.MetricInput
}

// Saved keywords and Search Console of the workspace, keyed by folded phrase.
async function context(tx: Tx, s: Scope, run: Run) {
  const language = run.language === 'de' || run.language === 'en' ? run.language : null
  const saved = language ? await store.savedKeywords(tx, s.site, run.market, language) : []
  const byKey = new Map(saved.map((k) => [fold(k.phrase), k]))
  const positions = new Map<
    string,
    { position: number; url: string | null; source: 'search_console' | 'ranking' }
  >()
  const gsc = await store.searchQueries(tx, s.site, null)
  for (const row of gsc ?? [])
    if (row.position !== null)
      positions.set(fold(row.name), {
        position: Math.round(row.position * 10) / 10,
        url: null,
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
    if (key)
      positions.set(key, {
        position: r.position,
        url: r.landing ? r.landing.slice(0, 1100) : null,
        source: 'ranking',
      })
  }
  return { saved: byKey, positions }
}

type Enriched = Candidate & { opportunity: number | null }
async function enriched(tx: Tx, s: Scope, run: Run) {
  const rows = await store.candidates(tx, s.site, run)
  const { saved, positions } = await context(tx, s, run)
  const base = rows.map((row) => {
    const metrics = toMetrics(row)
    const position = positions.get(row.key) ?? null
    return {
      key: row.key,
      phrase: row.phrase,
      words: row.words,
      question: row.question,
      sources: row.sources,
      provenance: row.provenance,
      saved: saved.has(row.key),
      metrics,
      position,
      topic: null as string | null,
      createdAt: row.created_at,
      opportunity: opportunity({
        volume: metrics?.volume ?? null,
        difficulty: metrics?.difficulty ?? null,
        position: position?.position ?? null,
      }).score,
    }
  })
  const topics = cluster(
    base.map((r) => ({
      key: r.key,
      phrase: r.phrase,
      volume: r.metrics?.volume ?? null,
      difficulty: r.metrics?.difficulty ?? null,
      position: r.position?.position ?? null,
    })),
    run.language,
  )
  const topicOf = new Map<string, string>()
  for (const t of topics) for (const k of t.keys) topicOf.set(k, t.id)
  for (const r of base) r.topic = topicOf.get(r.key) ?? null
  return { rows: base as Enriched[], topics }
}

const sorters: Record<string, (r: Enriched) => number | string | null> = {
  volume: (r) => r.metrics?.volume ?? null,
  difficulty: (r) => r.metrics?.difficulty ?? null,
  cpc: (r) => r.metrics?.cpc?.minor ?? null,
  phrase: (r) => r.phrase.toLowerCase(),
  words: (r) => r.words,
  opportunity: (r) => r.opportunity,
  position: (r) => r.position?.position ?? null,
  created: (r) => r.createdAt,
}
// Deterministic filters, sorting and paging of one run.
export function selectCandidates(
  rows: readonly Enriched[],
  raw: CandidateQuery,
  language: DiscoveryLanguage,
) {
  const q = CandidateQuery.parse(raw)
  const within = (
    v: number | null | undefined,
    r?: { min?: number | undefined; max?: number | undefined },
  ) => !r || (v != null && (r.min === undefined || v >= r.min) && (r.max === undefined || v <= r.max))
  const include = (q.include ?? []).map(fold)
  const exclude = (q.exclude ?? []).map(fold)
  const filtered = rows.filter((r) => {
    const key = ' ' + r.key + ' '
    return (
      within(r.metrics?.volume, q.volume) &&
      within(r.metrics?.difficulty, q.difficulty) &&
      within(r.metrics?.cpc?.minor, q.cpc) &&
      within(r.words, q.words) &&
      (!q.intent?.length || (r.metrics?.intent != null && q.intent.includes(r.metrics.intent))) &&
      include.every((t) => key.includes(' ' + t + ' ') || r.key.includes(t)) &&
      !exclude.some((t) => key.includes(' ' + t + ' ') || r.key.includes(t)) &&
      (!q.sources?.length || r.sources.some((x) => q.sources!.includes(x))) &&
      (!q.onlyNew || !r.saved) &&
      (!q.onlyQuestions || r.question !== null) &&
      (!q.topic || r.topic === q.topic)
    )
  })
  const tabs = {
    all: filtered.length,
    questions: filtered.filter((r) => r.question !== null).length,
    fanout: filtered.filter((r) => r.sources.includes('fanout')).length,
    new: filtered.filter((r) => !r.saved).length,
  }
  const inTab = filtered.filter((r) =>
    q.tab === 'questions'
      ? r.question !== null
      : q.tab === 'fanout'
        ? r.sources.includes('fanout')
        : q.tab === 'new'
          ? !r.saved
          : true,
  )
  const pick = sorters[q.sort]!
  // Rows without a value always come last. Ties fall back to the phrase.
  inTab.sort((a, b) => {
    const x = pick(a)
    const y = pick(b)
    if (x === null && y === null) return a.key.localeCompare(b.key)
    if (x === null) return 1
    if (y === null) return -1
    const order = x < y ? -1 : x > y ? 1 : 0
    return (q.desc ? -order : order) || a.key.localeCompare(b.key)
  })
  const sources = Object.fromEntries(DiscoverySource.options.map((k) => [k, 0])) as Record<
    string,
    number
  >
  for (const r of filtered) for (const x of r.sources) sources[x] = (sources[x] ?? 0) + 1
  const questions = new Map<string, number>()
  for (const r of filtered)
    if (r.question) questions.set(r.question, (questions.get(r.question) ?? 0) + 1)
  return {
    total: inTab.length,
    page: q.page,
    pageSize: q.pageSize,
    rows: inTab.slice((q.page - 1) * q.pageSize, q.page * q.pageSize),
    counts: { tabs, sources },
    terms: frequentTerms(
      filtered.map((r) => r.phrase),
      language,
    ),
    questions: [...questions.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 40)
      .map(([word, count]) => ({ word, count })),
    all: inTab,
  }
}

export function keywordDiscoveryService(db: Database, deps: DiscoveryDeps) {
  const now = () => Date.now()

  // Free local sources run inside the request. Autocomplete waits for the runner.
  async function collect(tx: Tx, s: Scope, run: Run, seeds: string[], groups: string[]) {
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
    let gscFound = 0
    let gscOff = false
    for (const seed of seeds) {
      const rows = await store.searchQueries(tx, s.site, mainToken(seed, language))
      if (rows === null) {
        gscOff = true
        break
      }
      const matches = localMatches(
        [seed],
        language,
        rows.map((r) => r.name),
        'search_console',
      )
      gscFound += matches.length
      found.push(...matches)
    }
    sources.search_console = gscOff
      ? { state: 'unavailable', found: 0, done: 0, total: 0, issue: 'module_off' }
      : { state: 'done', found: gscFound, done: 1, total: 1, issue: null }
    const titles = titleSegments(await store.auditTitles(tx, s.site))
    const auditFound = localMatches(seeds, language, titles, 'audit')
    found.push(...auditFound)
    sources.audit = { state: 'done', found: auditFound.length, done: 1, total: 1, issue: null }
    // Stored search results keep positions and features, not "people also ask".
    sources.serp_related = { state: 'unavailable', found: 0, done: 0, total: 0, issue: 'not_stored' }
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
    if (usable)
      await store.insertTask(
        tx,
        s,
        {
          id: randomUUID(),
          run: run.id,
          kind: 'collect',
          plan: { seeds, groups },
          maximumCents: 0,
          expiresAt: null,
        },
        now(),
      )
  }

  async function busy(tx: Tx, s: Scope, run: Run) {
    return (await store.tasks(tx, s.site, run.id)).some(
      (t) => t.state === 'queued' || t.state === 'running',
    )
  }

  function create(actor: Principal, site: WorkspaceId, raw: unknown) {
    const input = CreateRun.parse(raw)
    return moduleCommand('keywords', db, actor, site, async (tx, s) => {
      const seeds = merge(input.seeds, []).rows.map((r) => r.phrase)
      const groups = input.groups?.length ? [...new Set(input.groups)] : defaultGroups
      const run = await store.createRun(
        tx,
        s,
        { seeds, market: input.market, language: input.language, groups, sources: {} },
        now(),
      )
      await collect(tx, s, run, seeds, groups)
      const fresh = await store.runById(tx, s.site, run.id)
      return summary(s, fresh!, true)
    })
  }

  function extend(actor: Principal, site: WorkspaceId, number: number, raw: unknown) {
    const input = ExtendRun.parse(raw)
    return moduleCommand('keywords', db, actor, site, async (tx, s) => {
      const run = await findRun(tx, s, number)
      const known = new Set(run.seeds.map(fold))
      const added = merge(input.seeds, [])
        .rows.map((r) => r.phrase)
        .filter((p) => !known.has(fold(p)))
      if (!added.length) return summary(s, run, await busy(tx, s, run))
      if (run.seeds.length + added.length > runLimits.seeds * 5) throw new Fault('limit_reached')
      await store.updateRun(tx, s.site, run.id, { seeds: [...run.seeds, ...added] }, now())
      await collect(tx, s, { ...run, seeds: [...run.seeds, ...added] }, added, run.groups)
      return summary(s, (await store.runById(tx, s.site, run.id))!, true)
    })
  }

  function list(actor: Principal, site: WorkspaceId) {
    return moduleQuery('keywords', db, actor, site, RunList, async (tx, s) => ({
      workspaceId: s.site,
      runs: (await store.listRuns(tx, s.site)).map((run) => {
        const { sources, ...rest } = summary(s, run, false)
        void sources
        return rest
      }),
    }))
  }

  function get(actor: Principal, site: WorkspaceId, number: number) {
    return moduleQuery('keywords', db, actor, site, RunSummary, async (tx, s) => {
      const run = await findRun(tx, s, number)
      return summary(s, run, await busy(tx, s, run))
    })
  }

  function candidates(actor: Principal, site: WorkspaceId, number: number, raw: unknown) {
    const query = CandidateQuery.parse(raw)
    return moduleQuery('keywords', db, actor, site, CandidatePage, async (tx, s) => {
      const run = await findRun(tx, s, number)
      const { rows } = await enriched(tx, s, run)
      const { all, ...page } = selectCandidates(rows, query, run.language)
      void all
      return { run: run.number, ...page }
    })
  }

  function topics(actor: Principal, site: WorkspaceId, number: number) {
    return moduleQuery('keywords', db, actor, site, Topics, async (tx, s) => {
      const run = await findRun(tx, s, number)
      const { rows, topics } = await enriched(tx, s, run)
      const byKey = new Map(rows.map((r) => [r.key, r]))
      const assigned = new Set(topics.flatMap((t) => t.keys))
      return {
        run: run.number,
        unassigned: rows.filter((r) => !assigned.has(r.key)).length,
        topics: topics.slice(0, 500).map((t) => {
          const members = t.keys.flatMap((k) => byKey.get(k) ?? [])
          const measured = members.filter((m) => m.metrics?.volume != null)
          const volume = measured.length
            ? measured.reduce((n, m) => n + (m.metrics!.volume ?? 0), 0)
            : null
          const hard = members.flatMap((m) =>
            m.metrics?.difficulty == null ? [] : [m.metrics.difficulty],
          )
          const difficulty = hard.length
            ? Math.round(hard.reduce((a, b) => a + b, 0) / hard.length)
            : null
          const ranks = members.flatMap((m) => (m.position ? [m.position.position] : []))
          return {
            id: t.id,
            name: t.name.slice(0, 120),
            count: members.length,
            volume,
            difficulty,
            measured: measured.length,
            opportunity: opportunity({
              volume,
              difficulty,
              position: ranks.length ? Math.min(...ranks) : null,
            }),
            examples: [...members]
              .sort(
                (a, b) =>
                  (b.metrics?.volume ?? -1) - (a.metrics?.volume ?? -1) || a.key.localeCompare(b.key),
              )
              .slice(0, 5)
              .map((m) => m.phrase),
          }
        }),
      }
    })
  }

  function fanout(actor: Principal, site: WorkspaceId, number: number) {
    return moduleQuery('keywords', db, actor, site, FanoutMatrix, async (tx, s) => {
      const run = await findRun(tx, s, number)
      const cells = await store.fanoutCells(tx, s.site, run.id)
      const rows = await store.candidates(tx, s.site, run)
      const metrics = new Map(rows.map((r) => [r.key, r]))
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
        { key: string; query: string; seen: { prompt: number; model: number }[] }
      >()
      const out = cells.map((c) => {
        const prompt = promptIndex(c.prompt, c.seed)
        const model = modelIndex(c.provider, c.model)
        for (const q of c.queries) {
          const key = fold(q)
          if (!key) continue
          const entry = queries.get(key) ?? { key, query: q, seen: [] }
          if (!entry.seen.some((x) => x.prompt === prompt && x.model === model))
            entry.seen.push({ prompt, model })
          queries.set(key, entry)
        }
        return { prompt, model, state: c.state, queries: c.queries.length }
      })
      return {
        run: run.number,
        models,
        prompts,
        cells: out,
        queries: [...queries.values()].flatMap((q) => {
          const phrase = Candidate.shape.phrase.safeParse(q.query)
          if (!phrase.success) return []
          const volume = metrics.get(q.key)?.volume ?? null
          return [{ ...q, query: phrase.data, hasVolume: volume !== null && volume > 0, volume }]
        }),
      }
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
      found: t.found,
      createdAt: t.created_at,
      acceptedAt: t.accepted_at,
      finishedAt: t.finished_at,
      issue: t.issue,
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

  // Current tariff of a purchase kind. A changed account, rate or model list
  // starts a new version and invalidates older quotes.
  function tariff(kind: 'dataforseo' | 'ai') {
    const profile = deps.profile()
    if (kind === 'dataforseo') {
      const account = profile.dataforseo
      if (!account || account.validUntil <= now() || !account.settings.keywords) return null
      return { priceVersion: account.priceVersion, eurPerUsd: account.settings.eurPerUsd }
    }
    const versions = Object.values(profile.ai).map((entry) => entry.version)
    return versions.length ? { priceVersion: Math.max(...versions), eurPerUsd: null } : null
  }

  function usdLines(requests: DiscoveryRequest[]) {
    const lines = new Map<string, { quantity: number; unitPrice: string }>()
    for (const r of requests) {
      const { baseUsd, rowUsd } = products[r.product]
      const name = r.product
      const req = lines.get(name + ':request') ?? { quantity: 0, unitPrice: baseUsd }
      req.quantity += 1
      lines.set(name + ':request', req)
      const rows = r.product === 'metrics' ? r.keywords.length : r.limit
      if (rowUsd && rows) {
        const row = lines.get(name + ':row') ?? { quantity: 0, unitPrice: rowUsd }
        row.quantity += rows
        lines.set(name + ':row', row)
      }
    }
    return [...lines.entries()].map(([id, l]) => ({ id, ...l }))
  }

  function quote(actor: Principal, site: WorkspaceId, number: number, raw: unknown) {
    const request = QuoteDiscovery.parse(raw)
    return moduleCommand('keywords', db, actor, site, async (tx, s): Promise<DiscoveryQuote> => {
      const run = await findRun(tx, s, number)
      const at = now()
      const budget = await store.budget(tx, s)
      const id = randomUUID()
      const empty = { lines: [] as DiscoveryQuote['lines'], externalUsd: null, eurPerUsd: null }
      const result = (fields: {
        reused: number
        purchased: number
        lines: DiscoveryQuote['lines']
        maximumCents: number
        externalUsd: string | null
        eurPerUsd: string | null
        priceVersion: number
      }): DiscoveryQuote =>
        DiscoveryQuote.parse({
          id,
          run: run.number,
          kind: request.kind,
          ...fields,
          payer: 'operator',
          walletCents: 0,
          createdAt: at,
          expiresAt: at + quoteMinutes * 60000,
          budget,
          blocked: fields.maximumCents > budget.remainingCents ? 'budget' : null,
        })
      // Supplier purchases: exact USD lines converted once with the stored rate.
      const dataforseo = async (requests: DiscoveryRequest[], plan: object, reused: number) => {
        const t = tariff('dataforseo')
        if (!t?.eurPerUsd) throw new Fault('unavailable')
        const lines = usdLines(requests)
        // Self-hosted installations pay the supplier price without a markup.
        const price = purchaseCost({
          currency: 'USD',
          eurPerUnit: t.eurPerUsd,
          lines: lines.map((l) => ({ id: l.id, quantity: l.quantity, unitPrice: l.unitPrice })),
        })
        const maximumCents = ceilingCents(price.totalEur)
        await store.insertTask(
          tx,
          s,
          {
            id,
            run: run.id,
            kind: request.kind,
            plan: {
              ...plan,
              meter: 'dataforseo',
              priceVersion: t.priceVersion,
              eurPerUsd: t.eurPerUsd,
              requests,
              maximumUsd: requests.map(maximumUsd),
            },
            maximumCents,
            expiresAt: at + quoteMinutes * 60000,
          },
          at,
        )
        return result({
          reused,
          purchased: requests.reduce(
            (n, r) => n + (r.product === 'metrics' ? r.keywords.length : r.limit),
            0,
          ),
          lines: lines.map((l) => ({ ...l, currency: 'USD' as const })),
          maximumCents,
          externalUsd: price.total,
          eurPerUsd: t.eurPerUsd,
          priceVersion: t.priceVersion,
        })
      }

      switch (request.kind) {
        case 'metrics': {
          const rows = await store.candidates(tx, s.site, run)
          const wanted = request.keys ? new Set(request.keys) : null
          const selected = rows.filter((r) => !wanted || wanted.has(r.key))
          if (wanted && selected.length !== wanted.size) throw new Fault('not_found')
          // Reuse fresh saved readings first, then skip fresh discovery readings.
          const fresh = request.fresh
            ? new Set<string>()
            : await store.measuredSince(
                tx,
                s.site,
                run.market,
                run.language,
                selected.map((r) => r.key),
                at - 30 * day,
              )
          const buy = selected.filter((r) => !fresh.has(r.key)).slice(0, runLimits.metricsPerOrder)
          if (!buy.length)
            return result({
              reused: selected.length,
              purchased: 0,
              ...empty,
              maximumCents: 0,
              priceVersion: 1,
            })
          return dataforseo(
            [{ product: 'metrics', keywords: buy.map((r) => r.phrase) }],
            { keys: buy.map((r) => r.key), market: run.market, language: run.language },
            selected.length - buy.length,
          )
        }
        case 'related': {
          const seeds = request.seeds ?? run.seeds
          if (seeds.some((seed) => !run.seeds.some((x) => fold(x) === fold(seed))))
            throw new Fault('invalid_request')
          const requests: DiscoveryRequest[] = []
          for (const mode of request.modes) {
            if (mode === 'ideas') {
              for (let i = 0; i < seeds.length; i += 20)
                requests.push({
                  product: 'keywordIdeas',
                  keywords: seeds.slice(i, i + 20),
                  limit: request.limit,
                })
            } else
              for (const seed of seeds)
                requests.push({
                  product: mode === 'related' ? 'relatedKeywords' : 'keywordSuggestions',
                  keyword: seed,
                  limit: request.limit,
                })
          }
          return dataforseo(requests, { market: run.market, language: run.language }, 0)
        }
        case 'competitor': {
          // The address is a domain name for the supplier. It is never fetched here.
          const domain = WebsiteDomain.parse(request.domain)
          if (domain === s.domain && request.gapOnly) throw new Fault('invalid_request')
          const language = run.language === 'de' || run.language === 'en' ? run.language : null
          const since = new Date(at - 30 * day).toISOString().slice(0, 10)
          const stored = language
            ? await store.storedSnapshot(tx, s.site, domain, run.market, language, since)
            : null
          const own =
            language && request.gapOnly
              ? await store.storedSnapshot(tx, s.site, s.domain, run.market, language, since)
              : null
          if (stored && (!request.gapOnly || own)) {
            // The domain analysis already bought these rows. Reuse them at no cost.
            const ownKeys = new Set(
              (own ?? []).flatMap((r) => DomainKeyword.safeParse(r).data?.phrase ?? []).map(fold),
            )
            const rows = stored
              .flatMap((r) => DomainKeyword.safeParse(r).data ?? [])
              .filter((r) => !ownKeys.has(fold(r.phrase)))
              .slice(0, request.limit)
            await applyRows(
              tx,
              s,
              run,
              rows.map((r) => ({ phrase: r.phrase, stats: r.stats ?? null })),
              {
                source: 'competitor',
                domain,
              },
              at,
            )
            return result({
              reused: rows.length,
              purchased: 0,
              ...empty,
              maximumCents: 0,
              priceVersion: 1,
            })
          }
          return dataforseo(
            [
              request.gapOnly
                ? { product: 'gap', domain, own: s.domain, limit: request.limit }
                : { product: 'domainSnapshot', domain, limit: request.limit },
            ],
            { market: run.market, language: run.language, domain },
            0,
          )
        }
        case 'fanout': {
          const t = tariff('ai')
          if (!t) throw new Fault('unavailable')
          const available = fanoutModels(deps.profile())
          const models = request.models.map((m) => {
            const found = available.find((x) => x.provider === m.provider && x.model === m.model)
            if (!found) throw new Fault('invalid_request')
            return found
          })
          if (new Set(models.map((m) => m.provider + '\n' + m.model)).size !== models.length)
            throw new Fault('invalid_request')
          const questions = request.prompts
            ? request.prompts.map((text) => ({ text, seed: run.seeds[0]! }))
            : fanoutPrompts(run.seeds, run.language, request.scope)
          const prompts = questions.slice(0, 60)
          const lines = models.map((m) => ({
            id: m.provider + ':' + m.model,
            quantity: prompts.length,
            unitPrice: decimal(BigInt(m.maximumCents), 100n),
            currency: 'EUR' as const,
          }))
          const maximumCents = models.reduce((n, m) => n + m.maximumCents * prompts.length, 0)
          if (maximumCents > 100000000) throw new Fault('limit_reached')
          await store.insertTask(
            tx,
            s,
            {
              id,
              run: run.id,
              kind: 'fanout',
              plan: {
                meter: 'ai',
                priceVersion: t.priceVersion,
                models,
                prompts,
                market: run.market,
                language: run.language,
              },
              maximumCents,
              expiresAt: at + quoteMinutes * 60000,
            },
            at,
          )
          return result({
            reused: 0,
            purchased: prompts.length * models.length,
            lines,
            maximumCents,
            externalUsd: null,
            eurPerUsd: null,
            priceVersion: t.priceVersion,
          })
        }
      }
    })
  }

  function confirm(actor: Principal, site: WorkspaceId, number: number, key: string, raw: unknown) {
    if (actor.kind !== 'session') throw new Fault('forbidden')
    const consent = ConfirmDiscovery.parse(raw)
    const idem = z.uuid().parse(key)
    return moduleCommand('keywords', db, actor, site, async (tx, s) => {
      const run = await findRun(tx, s, number)
      const t = await store.task(tx, s.site, consent.id)
      if (!t || t.run_id !== run.id || t.kind === 'collect') throw new Fault('not_found')
      // A changed tariff since the quote never buys at the old price.
      const current = tariff(t.plan.meter === 'dataforseo' ? 'dataforseo' : 'ai')
      if (t.state === 'quoted' && (!current || current.priceVersion !== t.plan.priceVersion))
        throw new Fault('conflict')
      const decision = await store.admit(tx, s, t.id, idem, consent.maximumCents, consent.priceVersion)
      if (decision === 'not_found') throw new Fault('not_found')
      if (decision === 'budget' || decision === 'limit') throw new Fault('limit_reached')
      if (decision === 'conflict' || decision === 'expired') throw new Fault('conflict')
      return order(run, (await store.task(tx, s.site, t.id))!)
    })
  }

  // Selectable fanout models. Members see names and maximums, never keys.
  function models(actor: Principal, site: WorkspaceId) {
    return moduleQuery('keywords', db, actor, site, FanoutModels, () =>
      Promise.resolve({
        models: fanoutModels(deps.profile()).map((m) => ({
          provider: m.provider,
          model: m.model,
          maximumCents: m.maximumCents,
          exposesQueries: exposing.has(m.provider),
        })),
      }),
    )
  }
  function budget(actor: Principal, site: WorkspaceId) {
    return moduleQuery('keywords', db, actor, site, DiscoveryBudget, (tx, s) => store.budget(tx, s))
  }
  function setBudget(actor: Principal, site: WorkspaceId, raw: unknown) {
    const input = SetDiscoveryBudget.parse(raw)
    return moduleCommand('keywords', db, actor, site, async (tx, s) => {
      const outcome = await store.setBudget(tx, s, input.monthlyCents, input.version)
      if (outcome !== 'ok') throw new Fault(outcome === 'conflict' ? 'conflict' : 'invalid_request')
      return store.budget(tx, s)
    })
  }

  // Live suggestions while typing: base autocomplete only, cached for 7 days
  // installation-wide, at most 30 lookups per person and minute.
  async function live(actor: Principal, site: WorkspaceId, raw: unknown): Promise<LiveSuggestions> {
    const input = LiveSuggest.parse(raw)
    const config = deps.autocomplete()
    if (!config) throw new Fault('unavailable')
    const key = cacheKey(config, input.phrase, input.language, input.market)
    const hit = await moduleCommand('keywords', db, actor, site, async (tx, s) => {
      const found = await store.cached(tx, key, now() - cacheDays * day)
      if (found) return found
      if (!(await store.takeUsage(tx, s, 30))) throw new Fault('limit_reached')
      return null
    })
    if (hit) return { suggestions: hit.slice(0, 20), cached: true }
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
      throw new Fault('unavailable')
    }
    await db.entry((tx) => store.cache(tx, key, suggestions, now()))
    return { suggestions: suggestions.slice(0, 20), cached: false }
  }
  // Applies supplier or reused rows: candidates with provenance and metrics.
  async function applyRows(
    tx: Tx,
    s: Pick<Scope, 'site'>,
    run: Run,
    rows: { phrase: string; stats: unknown }[],
    provenance: Record<string, unknown> & { source: string },
    at: number,
  ) {
    const { rows: merged } = merge(
      [],
      rows.map((r) => ({ phrase: r.phrase, provenance })),
    )
    const keep = new Set(merged.map((r) => r.key))
    await store.upsertCandidates(
      tx,
      s.site,
      run.id,
      merged.map((r) => ({
        key: r.key,
        phrase: r.phrase,
        words: r.words,
        question: questionOf(r.phrase, run.language),
        sources: [provenance.source],
        provenance: r.provenance,
      })),
      at,
      runLimits.candidates,
    )
    const metrics = rows.flatMap((r) => {
      const key = fold(r.phrase)
      return keep.has(key) ? (metricInput(key, r.phrase, r.stats, at) ?? []) : []
    })
    await store.upsertMetrics(tx, s.site, run.market, run.language, metrics)
    return merged.length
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
        const wanted = new Set(input.keys)
        return { run, rows: (await store.candidates(tx, s.site, run)).filter((r) => wanted.has(r.key)) }
      },
    )
    if (rows.length !== new Set(input.keys).size) throw new Fault('not_found')
    if (run.language !== 'de' && run.language !== 'en') throw new Fault('invalid_request')
    let added = 0
    let existing = 0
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
        const result = await importKeywords(
          db,
          actor,
          site,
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
            entries: batch.map((r) => ({ phrase: r.phrase, topic: null })),
          }),
        )
        added += result.changed
        existing += batch.length - result.changed
      }
    return SavedCandidates.parse({ added, existing, skipped: 0 })
  }

  async function exportCsv(actor: Principal, site: WorkspaceId, number: number, raw: unknown) {
    const query = CandidateQuery.parse({ ...(raw as object), page: 1, pageSize: runLimits.pageSize })
    const rows = await moduleQuery(
      'keywords',
      db,
      actor,
      site,
      z.array(z.custom<Enriched>()),
      async (tx, s) => {
        const run = await findRun(tx, s, number)
        const { rows } = await enriched(tx, s, run)
        return selectCandidates(rows, query, run.language).all
      },
    )
    return csv(rows)
  }

  return {
    create,
    extend,
    list,
    get,
    candidates,
    topics,
    fanout,
    orders,
    quote,
    confirm,
    budget,
    setBudget,
    models,
    live,
    save,
    exportCsv,
    applyRows,
  }
}

// Spreadsheet formulas never execute from an exported phrase.
function cell(value: string | number | null) {
  if (value === null) return ''
  const text = String(value)
  const safe = /^[=+\-@\t\r]/.test(text) ? "'" + text : text
  return /[",\n]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe
}
export function csv(rows: readonly Enriched[]) {
  const head = [
    'keyword',
    'volume',
    'difficulty',
    'cpc_minor',
    'cpc_currency',
    'intent',
    'position',
    'opportunity',
    'sources',
  ]
  return (
    head.join(',') +
    '\n' +
    rows
      .map((r) =>
        [
          r.phrase,
          r.metrics?.volume ?? null,
          r.metrics?.difficulty ?? null,
          r.metrics?.cpc?.minor ?? null,
          r.metrics?.cpc?.currency ?? null,
          r.metrics?.intent ?? null,
          r.position?.position ?? null,
          r.opportunity,
          r.sources.join(' '),
        ]
          .map(cell)
          .join(','),
      )
      .join('\n') +
    '\n'
  )
}
export type KeywordDiscovery = ReturnType<typeof keywordDiscoveryService>
